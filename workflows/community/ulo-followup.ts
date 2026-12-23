import { createHook, getWorkflowMetadata, sleep } from "workflow";
import { draftCommunityMessage } from "../../server/vercel/community-ai.mjs";
import {
  loadCommunityThreadContext,
  openCommunityDb,
  sendCommunityOneToOne,
} from "../../server/vercel/community-send.mjs";
import {
  buildApprovalCardPayload,
  createDraft,
  getLatestBrief,
  transitionDraft,
  updateTicketState,
} from "../../server/vercel/community-store.mjs";
import { deliverApprovedDraft } from "../../server/vercel/community-deliver.mjs";
import { normalizeDraftDecision } from "../../server/vercel/community-guards.mjs";
import { dispatchCommunityWebhook } from "../../server/vercel/community-webhook.mjs";

export interface UloFollowUpContext {
  licenseId: string;
  leaseId?: string | null;
  conversationId: string;
  lastOutboundMessageId?: string | null;
  ticketId?: string | null;
}

export interface ThreadHookEvent {
  type: "ulo_replied" | "close";
  messageId?: string;
}

export interface TicketHookEvent {
  action: "resolve" | "hand_back" | "close";
  summary?: string;
}

export interface FollowUpDraftDecision {
  action: "approve" | "edit" | "reject";
  body?: string;
  decisionSource?: string;
}

async function resolveTicketStep(
  tenantId: string,
  ticketId: string,
  event: TicketHookEvent,
) {
  "use step";
  console.log("[ulo-followup] resolveTicketStep", {
    tenantId,
    ticketId,
    action: event.action,
  });
  const db = await openCommunityDb();
  try {
    const nextState = event.action === "hand_back" ? "handed_back" : "resolved";
    await updateTicketState(db, tenantId, ticketId, {
      state: nextState,
      summary: event.summary ?? null,
    });
    return nextState;
  } finally {
    db.close?.();
  }
}

async function checkTelemetryAndDraftFollowUpStep(
  tenantId: string,
  threadContext: UloFollowUpContext,
  workflowRunId: string,
) {
  "use step";
  console.log("[ulo-followup] checkTelemetryAndDraftFollowUpStep", {
    tenantId,
    licenseId: threadContext.licenseId,
    conversationId: threadContext.conversationId,
  });

  const db = await openCommunityDb();
  try {
    const thread = await loadCommunityThreadContext({
      tenantId,
      licenseId: threadContext.licenseId,
      conversationId: threadContext.conversationId,
    });

    if (!thread.eligible) {
      return { action: "close_ineligible" as const };
    }

    // If the ULO already replied since our last outbound message, close silently.
    const latest = thread.messages.at(-1);
    if (latest && latest.direction === "inbound") {
      return { action: "close_replied" as const };
    }

    // If node uptime recovered (>= 85%), close silently without nagging.
    if (
      typeof thread.metrics?.uptime7d === "number" &&
      thread.metrics.uptime7d >= 0.85
    ) {
      return {
        action: "close_recovered" as const,
        uptime7d: thread.metrics.uptime7d,
      };
    }

    const brief = await getLatestBrief(db, tenantId);
    const drafted = await draftCommunityMessage({
      tenantId,
      kind: "useful_followup",
      recentMessages: thread.messages,
      licenseContext: {
        licenseId: thread.licenseId,
        licenseAlias: thread.licenseAlias,
        uptime7d: thread.metrics?.uptime7d ?? null,
      },
      brief,
      guidance:
        "Send a short, helpful check-in follow-up seeing if they still need a hand.",
      isFirstReply: false,
      isUptimeQuestion: false,
      isWithdrawal: false,
    });

    const draftId = `draft_${crypto.randomUUID()}`;
    const hookToken = `cm-draft:${draftId}`;
    const saved = await createDraft(db, {
      draftId,
      tenantId,
      workflowRunId,
      hookToken,
      kind: "useful_followup",
      licenseId: thread.licenseId,
      licenseAlias: thread.licenseAlias,
      conversationId: thread.conversationId,
      body: drafted.body,
      autoBody: drafted.body,
      state: "pending",
      flags: [...drafted.flags],
      context: { expectedHeadMessageId: thread.latestMessageId },
      modelId: drafted.modelId,
      generationId: drafted.generationId,
    });

    await dispatchCommunityWebhook({
      db,
      tenantId,
      event: "draft.pending",
      payload: buildApprovalCardPayload({
        event: "draft.pending",
        tenantId,
        draft: saved,
      }),
    });

    return {
      action: "draft_created" as const,
      draftId: saved.draftId,
      hookToken,
      body: saved.body,
      expectedHeadMessageId: thread.latestMessageId,
    };
  } finally {
    db.close?.();
  }
}

async function sendFollowUpDraftStep(
  tenantId: string,
  threadContext: UloFollowUpContext,
  draft: { draftId: string; body: string; expectedHeadMessageId: string | null },
  decision: FollowUpDraftDecision,
) {
  "use step";
  const finalBody =
    decision.action === "edit" && decision.body?.trim() ? decision.body.trim() : draft.body;
  const targetState = decision.action === "edit" ? "edited" : "approved";
  const decisionSource = decision.decisionSource ?? "grok_bot";

  const db = await openCommunityDb();
  try {
    const delivered = await deliverApprovedDraft({
      db,
      tenantId,
      draftId: draft.draftId,
      finalBody,
      targetState,
      decisionSource,
      send: () =>
        sendCommunityOneToOne({
          tenantId,
          licenseId: threadContext.licenseId,
          conversationId: threadContext.conversationId,
          body: finalBody,
          expectedHeadMessageId: draft.expectedHeadMessageId,
          draftId: draft.draftId,
        }),
    });
    if (delivered.status === "sent") {
      return { status: "sent", messageId: delivered.sent?.messageId ?? null };
    }
    return { status: delivered.status };
  } finally {
    db.close?.();
  }
}

async function rejectFollowUpDraftStep(
  tenantId: string,
  draftId: string,
  decisionSource: string,
) {
  "use step";
  const db = await openCommunityDb();
  try {
    await transitionDraft(db, tenantId, draftId, ["pending"], {
      state: "rejected",
      decisionSource,
    });
  } finally {
    db.close?.();
  }
}

/**
 * Durable per-thread follow-up workflow:
 * - Pauses on `cm-ticket:<ticketId>` if an escalated ticket is open.
 * - Races iterable `cm-thread:<tenantId>:<conversationId>` against `sleep("48h")`.
 * - Checks live telemetry before drafting follow-up; closes silently if recovered.
 */
export async function uloFollowUpWorkflow(
  tenantId: string,
  threadContext: UloFollowUpContext,
) {
  "use workflow";
  const { workflowRunId } = getWorkflowMetadata();
  console.log("[ulo-followup] workflow start", {
    tenantId,
    workflowRunId,
    conversationId: threadContext.conversationId,
    ticketId: threadContext.ticketId ?? null,
  });

  if (threadContext.ticketId) {
    using ticketHook = createHook<TicketHookEvent>({
      token: `cm-ticket:${threadContext.ticketId}`,
    });
    const ticketEvent = await ticketHook;
    await resolveTicketStep(tenantId, threadContext.ticketId, ticketEvent);
    if (ticketEvent.action === "close") {
      return { status: "closed_by_ticket" };
    }
  }

  const threadToken = `cm-thread:${tenantId}:${threadContext.conversationId}`;
  using threadHook = createHook<ThreadHookEvent>({ token: threadToken });
  const iterator = threadHook[Symbol.asyncIterator]();

  const raced = await Promise.race([
    iterator.next().then((res) => ({ kind: "event" as const, value: res.value })),
    sleep("48h").then(() => ({ kind: "timeout" as const })),
  ]);

  if (raced.kind === "event") {
    console.log("[ulo-followup] thread event received, closing", {
      tenantId,
      conversationId: threadContext.conversationId,
      event: raced.value,
    });
    return { status: "closed_on_thread_activity", event: raced.value ?? null };
  }

  const check = await checkTelemetryAndDraftFollowUpStep(
    tenantId,
    threadContext,
    workflowRunId,
  );
  if (check.action !== "draft_created") {
    console.log("[ulo-followup] closing silently", {
      tenantId,
      conversationId: threadContext.conversationId,
      reason: check.action,
    });
    return { status: check.action };
  }

  using draftHook = createHook<FollowUpDraftDecision>({ token: check.hookToken });
  const decisionRace = await Promise.race([
    draftHook.then((decision) => ({ kind: "decision" as const, decision })),
    sleep("72h").then(() => ({ kind: "timeout" as const })),
  ]);

  if (decisionRace.kind === "timeout") {
    await rejectFollowUpDraftStep(tenantId, check.draftId, "timeout_72h");
    return { status: "followup_expired", draftId: check.draftId };
  }

  // Only a known approve/edit action may ever lead to a send.
  const decision = normalizeDraftDecision(decisionRace.decision);
  if (!decision || decision.action === "superseded") {
    await rejectFollowUpDraftStep(tenantId, check.draftId, "invalid_decision");
    return { status: "invalid_decision", draftId: check.draftId };
  }

  if (decision.action === "reject") {
    await rejectFollowUpDraftStep(
      tenantId,
      check.draftId,
      decision.decisionSource ?? "grok_bot",
    );
    return { status: "followup_rejected", draftId: check.draftId };
  }

  return sendFollowUpDraftStep(tenantId, threadContext, check, decision);
}

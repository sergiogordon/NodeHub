import { createHook, getWorkflowMetadata, sleep } from "workflow";
import { start } from "workflow/api";
import {
  BRIEF_STALE_MS,
  draftCommunityMessage,
  extractScreenshotText,
  lintCommunityDraft,
  triageInboundMessage,
  type TriageResult,
} from "../../server/vercel/community-ai.mjs";
import {
  loadCommunityThreadContext,
  openCommunityDb,
  sendCommunityOneToOne,
  type CommunityThreadContext,
} from "../../server/vercel/community-send.mjs";
import {
  buildApprovalCardPayload,
  countTodayAutoSentDrafts,
  createDraft,
  createTicket,
  getAutonomySettings,
  getLatestBrief,
  transitionDraft,
  type BriefRecord,
  type CmAutonomySettings,
} from "../../server/vercel/community-store.mjs";
import { deliverApprovedDraft } from "../../server/vercel/community-deliver.mjs";
import { communityKillSwitchActive, normalizeDraftDecision } from "../../server/vercel/community-guards.mjs";
import { dispatchCommunityWebhook } from "../../server/vercel/community-webhook.mjs";
import { uloFollowUpWorkflow } from "./ulo-followup.ts";

export interface InboundAttachment {
  imageUrl?: string | null;
  imageBase64?: string | null;
  mimeType?: string;
}

export interface InboundReplyPayload {
  licenseId: string;
  conversationId?: string | null;
  inboundMessageId?: string | null;
  inboundText: string;
  attachments?: InboundAttachment[];
}

export interface InboundDraftDecision {
  action: "approve" | "edit" | "reject" | "superseded";
  body?: string;
  decisionSource?: string;
  newPayload?: InboundReplyPayload;
}

interface GatheredContext {
  thread: CommunityThreadContext;
  brief: BriefRecord | null;
  extractedScreenshots: string[];
  inboundText: string;
}

async function gatherContextStep(
  tenantId: string,
  payload: InboundReplyPayload,
): Promise<GatheredContext> {
  "use step";
  console.log("[inbound-reply] gatherContextStep start", {
    tenantId,
    licenseId: payload.licenseId,
    conversationId: payload.conversationId ?? null,
  });

  const db = await openCommunityDb();
  try {
    const [thread, brief] = await Promise.all([
      loadCommunityThreadContext({
        tenantId,
        licenseId: payload.licenseId,
        conversationId: payload.conversationId ?? null,
      }),
      getLatestBrief(db, tenantId),
    ]);

    const extractedScreenshots: string[] = [];
    for (const att of payload.attachments ?? []) {
      if (!att?.imageUrl && !att?.imageBase64) continue;
      const extracted = await extractScreenshotText({
        tenantId,
        imageUrl: att.imageUrl ?? null,
        imageBase64: att.imageBase64 ?? null,
        mimeType: att.mimeType ?? "image/png",
      });
      if (extracted.extractedText) {
        extractedScreenshots.push(extracted.extractedText);
      }
    }

    const enrichedInbound = extractedScreenshots.length
      ? `${payload.inboundText}\n\n[Screenshot text]\n${extractedScreenshots.join("\n---\n")}`
      : payload.inboundText;

    console.log("[inbound-reply] gatherContextStep complete", {
      tenantId,
      licenseId: payload.licenseId,
      messageCount: thread.messages.length,
      screenshotCount: extractedScreenshots.length,
    });

    return {
      thread,
      brief,
      extractedScreenshots,
      inboundText: enrichedInbound,
    };
  } finally {
    db.close?.();
  }
}

async function triageStep(
  tenantId: string,
  context: GatheredContext,
): Promise<TriageResult> {
  "use step";
  console.log("[inbound-reply] triageStep start", {
    tenantId,
    licenseId: context.thread.licenseId,
  });

  const triage = await triageInboundMessage({
    tenantId,
    inboundText: context.inboundText,
    recentMessages: context.thread.messages,
    licenseContext: {
      licenseId: context.thread.licenseId,
      licenseAlias: context.thread.licenseAlias,
      uptime7d: context.thread.metrics?.uptime7d ?? null,
    },
    brief: context.brief,
  });

  console.log("[inbound-reply] triageStep complete", {
    tenantId,
    intent: triage.intent,
    recommendedAction: triage.recommendedAction,
    sergsCall: triage.sergsCall,
  });
  return triage;
}

interface InboundAutonomyState {
  settings: CmAutonomySettings;
  autoSentToday: number;
}

async function checkInboundAutonomyStep(tenantId: string): Promise<InboundAutonomyState> {
  "use step";
  const db = await openCommunityDb();
  try {
    const [settings, autoSentToday] = await Promise.all([
      getAutonomySettings(db, tenantId),
      countTodayAutoSentDrafts(db, tenantId),
    ]);
    return { settings, autoSentToday };
  } finally {
    db.close?.();
  }
}

async function draftStep(
  tenantId: string,
  payload: InboundReplyPayload,
  context: GatheredContext,
  triage: TriageResult,
  workflowRunId: string,
  autonomy: InboundAutonomyState,
) {
  "use step";
  console.log("[inbound-reply] draftStep start", {
    tenantId,
    licenseId: context.thread.licenseId,
    workflowRunId,
  });

  const db = await openCommunityDb();
  try {
    const isFirstReply = !context.thread.messages.some((m) => m.direction === "outbound");
    const drafted = await draftCommunityMessage({
      tenantId,
      kind: "inbound_reply",
      inboundText: context.inboundText,
      recentMessages: context.thread.messages,
      licenseContext: {
        licenseId: context.thread.licenseId,
        licenseAlias: context.thread.licenseAlias,
        uptime7d: context.thread.metrics?.uptime7d ?? null,
      },
      brief: context.brief,
      guidance: triage.summary ? `Triage summary: ${triage.summary}` : "",
      isFirstReply,
      isUptimeQuestion: triage.isUptimeQuestion,
      isWithdrawal: triage.isWithdrawal,
    });

    const lint = lintCommunityDraft(drafted.body, {
      kind: "inbound_reply",
      inboundText: context.inboundText,
      recentMessages: context.thread.messages,
      isUptimeQuestion: triage.isUptimeQuestion,
      isWithdrawal: triage.isWithdrawal,
      briefPublishedAt: context.brief?.publishedAt ?? null,
    });

    const draftId = `draft_${crypto.randomUUID()}`;
    const hookToken = `cm-draft:${draftId}`;
    const expectedHeadMessageId = context.thread.latestMessageId;

    const savedDraft = await createDraft(db, {
      draftId,
      tenantId,
      workflowRunId,
      hookToken,
      kind: "inbound_reply",
      licenseId: context.thread.licenseId,
      licenseAlias: context.thread.licenseAlias,
      conversationId: context.thread.conversationId,
      inboundMessageId: payload.inboundMessageId ?? expectedHeadMessageId,
      inboundPreview: payload.inboundText.slice(0, 240),
      body: drafted.body,
      autoBody: drafted.body,
      state: "pending",
      flags: [...lint.flags],
      context: {
        triage,
        expectedHeadMessageId,
        extractedScreenshots: context.extractedScreenshots,
      },
      modelId: drafted.modelId,
      generationId: drafted.generationId,
    });

    const briefStale =
      !context.brief || Date.now() - context.brief.publishedAt > BRIEF_STALE_MS;
    const isLowRiskFaq =
      triage.recommendedAction === "draft_reply" &&
      !triage.sergsCall &&
      triage.intent !== "compensation_money";
    const autoSendEligible =
      !communityKillSwitchActive() &&
      autonomy.settings.repliesMode === "guardrailed" &&
      autonomy.autoSentToday < autonomy.settings.dailyAutoCap &&
      isLowRiskFaq &&
      lint.ok &&
      !lint.sergsCall &&
      !briefStale;

    if (!autoSendEligible) {
      await dispatchCommunityWebhook({
        db,
        tenantId,
        event: "draft.pending",
        payload: buildApprovalCardPayload({
          event: "draft.pending",
          tenantId,
          draft: savedDraft,
        }),
      });
    }

    let ticketId: string | null = null;
    if (triage.sergsCall || triage.recommendedAction === "hold_for_serg" || lint.sergsCall) {
      ticketId = `tkt_${crypto.randomUUID()}`;
      const savedTicket = await createTicket(db, {
        ticketId,
        tenantId,
        workflowRunId,
        hookToken: `cm-ticket:${ticketId}`,
        licenseId: context.thread.licenseId,
        conversationId: context.thread.conversationId,
        triggerCode: triage.intent || "sergs_call",
        summary: triage.summary || payload.inboundText.slice(0, 240),
        evidence: {
          draftId,
          inboundPreview: payload.inboundText.slice(0, 240),
          flags: lint.flags,
        },
        state: "open",
      });

      await dispatchCommunityWebhook({
        db,
        tenantId,
        event: "ticket.open",
        payload: buildApprovalCardPayload({
          event: "ticket.open",
          tenantId,
          ticket: savedTicket,
        }),
      });
    }

    console.log("[inbound-reply] draftStep complete", {
      tenantId,
      draftId,
      ticketId,
      autoSendEligible,
    });

    return {
      draftId: savedDraft.draftId,
      hookToken,
      body: savedDraft.body,
      expectedHeadMessageId,
      ticketId,
      autoSendEligible,
    };
  } finally {
    db.close?.();
  }
}

async function markDraftStateStep(
  tenantId: string,
  draftId: string,
  state: "rejected" | "superseded",
  decisionSource: string,
) {
  "use step";
  console.log("[inbound-reply] markDraftStateStep", {
    tenantId,
    draftId,
    state,
    decisionSource,
  });
  const db = await openCommunityDb();
  try {
    // Only a still-pending draft may be rejected/superseded; never overwrite sent/approved.
    await transitionDraft(db, tenantId, draftId, ["pending"], {
      state,
      decisionSource,
    });
  } finally {
    db.close?.();
  }
}

async function deliverStep(
  tenantId: string,
  draft: {
    draftId: string;
    body: string;
    expectedHeadMessageId: string | null;
    ticketId: string | null;
  },
  context: GatheredContext,
  triage: TriageResult,
  decision: InboundDraftDecision,
) {
  "use step";
  const finalBody =
    decision.action === "edit" && decision.body?.trim() ? decision.body.trim() : draft.body;
  const targetState = decision.action === "edit" ? "edited" : "approved";

  console.log("[inbound-reply] deliverStep start", {
    tenantId,
    draftId: draft.draftId,
    action: decision.action,
  });

  const db = await openCommunityDb();
  try {
    const decisionSource = decision.decisionSource ?? "grok_bot";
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
          licenseId: context.thread.licenseId,
          conversationId: context.thread.conversationId,
          body: finalBody,
          expectedHeadMessageId: draft.expectedHeadMessageId,
          draftId: draft.draftId,
        }),
    });

    if (delivered.status !== "sent" || !delivered.sent) {
      console.log("[inbound-reply] deliverStep not sent", {
        tenantId,
        draftId: draft.draftId,
        reason: delivered.status,
      });
      return { status: delivered.status, draftId: draft.draftId };
    }
    const sent = delivered.sent as { messageId?: string | null };

    let followUpRunId: string | null = null;
    if (context.thread.conversationId && triage.intent !== "ack_thanks") {
      const followUp = await start(uloFollowUpWorkflow, [
        tenantId,
        {
          licenseId: context.thread.licenseId,
          leaseId: context.thread.leaseId,
          conversationId: context.thread.conversationId,
          lastOutboundMessageId: sent.messageId ?? null,
          ticketId: draft.ticketId,
        },
      ]);
      followUpRunId = followUp.runId;
    }

    console.log("[inbound-reply] deliverStep complete", {
      tenantId,
      draftId: draft.draftId,
      messageId: sent.messageId ?? null,
      followUpRunId,
    });

    return {
      status: "sent",
      draftId: draft.draftId,
      messageId: sent.messageId ?? null,
      followUpRunId,
    };
  } finally {
    db.close?.();
  }
}

/**
 * Durable inbound ULO reply workflow with 72h+ context gathering, screenshot OCR,
 * triage, HITL approval/edit/reject/superseded loop, CAS delivery, and follow-up spawn.
 */
export async function inboundReplyWorkflow(
  tenantId: string,
  initialPayload: InboundReplyPayload,
) {
  "use workflow";
  const { workflowRunId } = getWorkflowMetadata();
  let currentPayload = initialPayload;

  for (let iteration = 0; iteration < 5; iteration += 1) {
    console.log("[inbound-reply] cycle start", {
      tenantId,
      workflowRunId,
      iteration,
      licenseId: currentPayload.licenseId,
    });

    const context = await gatherContextStep(tenantId, currentPayload);
    const triage = await triageStep(tenantId, context);

    if (triage.recommendedAction === "recommend_reject") {
      console.log("[inbound-reply] exiting early on pure ack", {
        tenantId,
        intent: triage.intent,
      });
      return { status: "skipped_ack", intent: triage.intent };
    }

    const autonomy = await checkInboundAutonomyStep(tenantId);
    const draft = await draftStep(
      tenantId,
      currentPayload,
      context,
      triage,
      workflowRunId,
      autonomy,
    );

    if (draft.autoSendEligible) {
      return deliverStep(tenantId, draft, context, triage, {
        action: "approve",
        decisionSource: "guardrailed_auto",
      });
    }

    using hook = createHook<InboundDraftDecision>({ token: draft.hookToken });
    const raced = await Promise.race([
      hook.then((decision) => ({ kind: "decision" as const, decision })),
      sleep("72h").then(() => ({ kind: "timeout" as const })),
    ]);

    if (raced.kind === "timeout") {
      await markDraftStateStep(tenantId, draft.draftId, "rejected", "timeout_72h");
      return { status: "expired", draftId: draft.draftId };
    }

    // Hook payloads come from routes/bots: only a known action may ever lead to a send.
    const decision = normalizeDraftDecision(raced.decision);
    if (!decision) {
      await markDraftStateStep(tenantId, draft.draftId, "rejected", "invalid_decision");
      return { status: "invalid_decision", draftId: draft.draftId };
    }

    if (decision.action === "superseded") {
      await markDraftStateStep(
        tenantId,
        draft.draftId,
        "superseded",
        decision.decisionSource ?? "inbound_superseded",
      );
      if (decision.newPayload) {
        currentPayload = decision.newPayload as InboundReplyPayload;
      }
      continue;
    }

    if (decision.action === "reject") {
      await markDraftStateStep(
        tenantId,
        draft.draftId,
        "rejected",
        decision.decisionSource ?? "grok_bot",
      );
      return { status: "rejected", draftId: draft.draftId };
    }

    return deliverStep(tenantId, draft, context, triage, decision);
  }

  return { status: "max_supersede_iterations_reached" };
}

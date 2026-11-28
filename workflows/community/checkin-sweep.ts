import { createHook, getWorkflowMetadata, sleep } from "workflow";
import { start } from "workflow/api";
import { BRIEF_STALE_MS, draftCommunityMessage } from "../../server/vercel/community-ai.mjs";
import {
  loadDueCheckinUlos,
  openCommunityDb,
  sendCommunityOneToOne,
  type DueCheckinUlo,
} from "../../server/vercel/community-send.mjs";
import {
  buildApprovalCardPayload,
  countTodayAutoSentDrafts,
  createDraft,
  getAutonomySettings,
  getLatestBrief,
  transitionDraft,
  type BriefRecord,
  type CmAutonomySettings,
} from "../../server/vercel/community-store.mjs";
import { deliverApprovedDraft } from "../../server/vercel/community-deliver.mjs";
import { communityKillSwitchActive, normalizeDraftDecision } from "../../server/vercel/community-guards.mjs";
import { dispatchCommunityWebhook } from "../../server/vercel/community-webhook.mjs";

const BATCH_SIZE = 20;

export interface CheckinDraftDecision {
  action: "approve" | "edit" | "reject";
  body?: string;
  decisionSource?: string;
}

interface PendingCheckinDraft {
  draftId: string;
  hookToken: string;
  licenseId: string;
  conversationId: string | null;
  body: string;
  autoSendEligible: boolean;
}

interface CheckinAutonomyState {
  settings: CmAutonomySettings;
  autoSentToday: number;
}

function chunkItems<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

async function loadDueCheckinsStep(tenantId: string, slotKey: string) {
  "use step";
  console.log("[checkin-sweep] loadDueCheckinsStep start", { tenantId, slotKey });
  const db = await openCommunityDb();
  try {
    const [dueUlos, brief] = await Promise.all([
      loadDueCheckinUlos({ tenantId, slotKey }),
      getLatestBrief(db, tenantId),
    ]);
    console.log("[checkin-sweep] loaded due ULOs", {
      tenantId,
      slotKey,
      dueCount: dueUlos.length,
      hasBrief: Boolean(brief),
    });
    return { dueUlos, brief };
  } finally {
    db.close?.();
  }
}

async function spawnCheckinBatchStep(
  tenantId: string,
  chunk: DueCheckinUlo[],
  slotKey: string,
  brief: BriefRecord | null,
) {
  "use step";
  console.log("[checkin-sweep] spawning batch run", {
    tenantId,
    slotKey,
    chunkSize: chunk.length,
  });
  const run = await start(checkinBatchWorkflow, [tenantId, chunk, slotKey, brief]);
  return { runId: run.runId, count: chunk.length };
}

async function loadCheckinAutonomyStep(tenantId: string): Promise<CheckinAutonomyState> {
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

async function draftAndPersistCheckinBatchStep(
  tenantId: string,
  chunk: DueCheckinUlo[],
  slotKey: string,
  brief: BriefRecord | null,
  workflowRunId: string,
  autonomy: CheckinAutonomyState,
): Promise<PendingCheckinDraft[]> {
  "use step";
  console.log("[checkin-batch] draftAndPersistCheckinBatchStep start", {
    tenantId,
    slotKey,
    workflowRunId,
    chunkSize: chunk.length,
  });

  const db = await openCommunityDb();
  const created: PendingCheckinDraft[] = [];

  try {
    const resolvedBrief = brief ?? (await getLatestBrief(db, tenantId));
    const briefStale =
      !resolvedBrief || Date.now() - resolvedBrief.publishedAt > BRIEF_STALE_MS;
    let remainingAutoCap = Math.max(
      0,
      autonomy.settings.dailyAutoCap - autonomy.autoSentToday,
    );

    for (const ulo of chunk) {
      const kind = ulo.lastContactAt === null ? "welcome" : "check_in";
      const drafted = await draftCommunityMessage({
        tenantId,
        kind,
        recentMessages: [],
        licenseContext: {
          licenseId: ulo.licenseId,
          licenseAlias: ulo.licenseAlias,
          uptime7d: ulo.metrics?.uptime7d ?? null,
        },
        brief: resolvedBrief,
        isFirstReply: ulo.lastContactAt === null,
        isUptimeQuestion: false,
        isWithdrawal: false,
      });

      const categoryMode =
        kind === "welcome" ? autonomy.settings.welcomesMode : autonomy.settings.checkinsMode;
      const autoSendEligible =
        !communityKillSwitchActive() &&
        categoryMode === "guardrailed" &&
        remainingAutoCap > 0 &&
        drafted.lint.ok &&
        !drafted.lint.sergsCall &&
        !briefStale;
      if (autoSendEligible) {
        remainingAutoCap -= 1;
      }

      const draftId = `draft_${crypto.randomUUID()}`;
      const hookToken = `cm-draft:${draftId}`;
      const saved = await createDraft(db, {
        draftId,
        tenantId,
        workflowRunId,
        hookToken,
        kind,
        licenseId: ulo.licenseId,
        licenseAlias: ulo.licenseAlias,
        conversationId: ulo.conversationId,
        body: drafted.body,
        autoBody: drafted.body,
        state: "pending",
        flags: [...drafted.flags],
        context: { slotKey, lastContactAt: ulo.lastContactAt },
        modelId: drafted.modelId,
        generationId: drafted.generationId,
      });

      if (!autoSendEligible) {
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
      }

      created.push({
        draftId: saved.draftId,
        hookToken,
        licenseId: ulo.licenseId,
        conversationId: ulo.conversationId,
        body: saved.body,
        autoSendEligible,
      });
    }

    console.log("[checkin-batch] drafted and dispatched", {
      tenantId,
      slotKey,
      createdCount: created.length,
    });
    return created;
  } finally {
    db.close?.();
  }
}

async function sendCheckinDraftStep(
  tenantId: string,
  draft: PendingCheckinDraft,
  decision: CheckinDraftDecision,
) {
  "use step";
  const finalBody =
    decision.action === "edit" && decision.body?.trim() ? decision.body.trim() : draft.body;
  const targetState = decision.action === "edit" ? "edited" : "approved";
  const decisionSource = decision.decisionSource ?? "grok_bot";

  console.log("[checkin-batch] sendCheckinDraftStep", {
    tenantId,
    draftId: draft.draftId,
    action: decision.action,
  });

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
          licenseId: draft.licenseId,
          conversationId: draft.conversationId,
          body: finalBody,
          draftId: draft.draftId,
        }),
    });
    if (delivered.status === "sent") {
      return { draftId: draft.draftId, state: "sent", messageId: delivered.sent?.messageId ?? null };
    }
    return { draftId: draft.draftId, state: delivered.status };
  } finally {
    db.close?.();
  }
}

async function closeCheckinDraftStep(
  tenantId: string,
  draftId: string,
  decisionSource: string,
) {
  "use step";
  console.log("[checkin-batch] closeCheckinDraftStep", {
    tenantId,
    draftId,
    decisionSource,
  });
  const db = await openCommunityDb();
  try {
    await transitionDraft(db, tenantId, draftId, ["pending"], {
      state: "rejected",
      decisionSource,
    });
    return { draftId, state: "rejected" };
  } finally {
    db.close?.();
  }
}

/**
 * Durable batch workflow: drafts check-ins for 20-25 ULOs, dispatches GrokBot
 * approval cards, and suspends each draft on its own HITL hook raced against 7d.
 */
export async function checkinBatchWorkflow(
  tenantId: string,
  chunk: DueCheckinUlo[],
  slotKey: string,
  brief: BriefRecord | null = null,
) {
  "use workflow";
  const { workflowRunId } = getWorkflowMetadata();
  console.log("[checkin-batch] workflow start", {
    tenantId,
    slotKey,
    workflowRunId,
    count: chunk.length,
  });

  const autonomy = await loadCheckinAutonomyStep(tenantId);
  const drafts = await draftAndPersistCheckinBatchStep(
    tenantId,
    chunk,
    slotKey,
    brief,
    workflowRunId,
    autonomy,
  );

  const outcomes = await Promise.all(
    drafts.map(async (draft) => {
      if (draft.autoSendEligible) {
        return sendCheckinDraftStep(tenantId, draft, {
          action: "approve",
          decisionSource: "guardrailed_auto",
        });
      }

      using hook = createHook<CheckinDraftDecision>({ token: draft.hookToken });
      const raced = await Promise.race([
        hook.then((decision) => ({ kind: "decision" as const, decision })),
        sleep("7d").then(() => ({ kind: "timeout" as const })),
      ]);

      if (raced.kind === "timeout") {
        return closeCheckinDraftStep(tenantId, draft.draftId, "timeout_7d");
      }

      // Only a known approve/edit action may ever lead to a send.
      const decision = normalizeDraftDecision(raced.decision);
      if (!decision || decision.action === "superseded") {
        return closeCheckinDraftStep(tenantId, draft.draftId, "invalid_decision");
      }

      if (decision.action === "reject") {
        return closeCheckinDraftStep(
          tenantId,
          draft.draftId,
          decision.decisionSource ?? "grok_bot",
        );
      }

      return sendCheckinDraftStep(tenantId, draft, decision);
    }),
  );

  console.log("[checkin-batch] workflow complete", {
    tenantId,
    slotKey,
    workflowRunId,
    processed: outcomes.length,
  });
  return { slotKey, outcomes };
}

/**
 * Scheduled check-in sweep workflow: loads due ULOs, chunks into batches of 20,
 * and spawns child `checkinBatchWorkflow` runs.
 */
export async function checkinSweepWorkflow(tenantId: string, slotKey: string) {
  "use workflow";
  console.log("[checkin-sweep] workflow start", { tenantId, slotKey });
  const { dueUlos, brief } = await loadDueCheckinsStep(tenantId, slotKey);
  if (dueUlos.length === 0) {
    console.log("[checkin-sweep] no due ULOs", { tenantId, slotKey });
    return { slotKey, batches: [] };
  }

  const chunks = chunkItems(dueUlos, BATCH_SIZE);
  const batches = [];
  for (const chunk of chunks) {
    const started = await spawnCheckinBatchStep(tenantId, chunk, slotKey, brief);
    batches.push(started);
  }

  console.log("[checkin-sweep] workflow complete", {
    tenantId,
    slotKey,
    batchCount: batches.length,
  });
  return { slotKey, batches };
}

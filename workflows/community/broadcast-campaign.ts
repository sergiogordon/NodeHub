import {
  FatalError,
  RetryableError,
  createHook,
  getWorkflowMetadata,
  getWritable,
  sleep,
} from "workflow";
import { draftCommunityMessage } from "../../server/vercel/community-ai.mjs";
import {
  openCommunityDb,
  sendBroadcastChunk,
  sendCommunityOneToOne,
} from "../../server/vercel/community-send.mjs";
import { communityKillSwitchActive } from "../../server/vercel/community-guards.mjs";
import {
  claimCampaignRecipients,
  getCampaign,
  getLatestBrief,
  listCampaignRecipients,
  releaseCampaignRecipients,
  updateCampaignRecipient,
  updateCampaignState,
  type CampaignRecipientRecord,
  type CampaignRecord,
} from "../../server/vercel/community-store.mjs";

const AI_ADAPT_BATCH = 15;
const REUSABLE_SEND_CHUNK = 50;
const ADAPTED_SEND_CHUNK = 20;

export interface BroadcastProgressEvent {
  campaignId: string;
  state: string;
  totalCount: number;
  sentCount: number;
  skippedCount: number;
  failedCount: number;
  timestamp: number;
}

export interface CampaignResumeSignal {
  action: "resume" | "cancel";
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

async function loadCampaignStep(
  tenantId: string,
  campaignId: string,
  workflowRunId: string,
): Promise<{ campaign: CampaignRecord; recipients: CampaignRecipientRecord[] }> {
  "use step";
  console.log("[broadcast-campaign] loadCampaignStep", {
    tenantId,
    campaignId,
    workflowRunId,
  });
  const db = await openCommunityDb();
  try {
    const campaign = await getCampaign(db, tenantId, campaignId);
    if (!campaign) {
      throw new FatalError(`CAMPAIGN_NOT_FOUND:${campaignId}`);
    }
    // Only a campaign an operator explicitly started may run. A completed/failed
    // campaign is never re-run, and a paused one stays paused.
    if (campaign.state !== "running" && campaign.state !== "paused_reconnect") {
      throw new FatalError(`CAMPAIGN_NOT_RUNNABLE:${campaign.state}`);
    }
    if (communityKillSwitchActive()) {
      throw new FatalError("COMMUNITY_KILL_SWITCH");
    }
    const updated = await updateCampaignState(db, tenantId, campaignId, {
      workflowRunId,
      state: "running",
    });
    const recipients = await listCampaignRecipients(db, tenantId, campaignId, {
      state: "pending",
      limit: 2000,
    });
    return { campaign: updated ?? campaign, recipients };
  } finally {
    db.close?.();
  }
}

async function adaptRecipientsBatchStep(
  tenantId: string,
  campaign: CampaignRecord,
  batch: CampaignRecipientRecord[],
): Promise<CampaignRecipientRecord[]> {
  "use step";
  console.log("[broadcast-campaign] adaptRecipientsBatchStep", {
    tenantId,
    campaignId: campaign.campaignId,
    batchSize: batch.length,
  });
  const db = await openCommunityDb();
  try {
    const brief = await getLatestBrief(db, tenantId);
    const adapted: CampaignRecipientRecord[] = [];

    for (const recipient of batch) {
      if (recipient.body?.trim()) {
        adapted.push(recipient);
        continue;
      }
      const drafted = await draftCommunityMessage({
        tenantId,
        kind: "broadcast_item",
        guidance: campaign.templateBody,
        licenseContext: {
          licenseAlias: recipient.licenseAlias,
        },
        brief,
        isFirstReply: false,
        isUptimeQuestion: false,
        isWithdrawal: false,
      });

      await updateCampaignRecipient(db, tenantId, campaign.campaignId, recipient.leaseId, {
        body: drafted.body,
      });
      adapted.push({ ...recipient, body: drafted.body });
    }
    return adapted;
  } finally {
    db.close?.();
  }
}

/** Fresh pause / kill-switch check before every chunk; the workflow must stop sending when it says "stop". */
async function campaignGateStep(tenantId: string, campaignId: string): Promise<"go" | "stop"> {
  "use step";
  if (communityKillSwitchActive()) return "stop";
  const db = await openCommunityDb();
  try {
    const campaign = await getCampaign(db, tenantId, campaignId);
    return campaign?.state === "running" ? "go" : "stop";
  } finally {
    db.close?.();
  }
}

async function emitProgressStep(event: BroadcastProgressEvent) {
  "use step";
  const stream = getWritable<BroadcastProgressEvent>({
    namespace: "broadcast:progress",
  });
  const writer = stream.getWriter();
  try {
    await writer.write(event);
  } finally {
    writer.releaseLock();
  }
}

async function sendReusableChunkStep(
  tenantId: string,
  campaign: CampaignRecord,
  chunk: CampaignRecipientRecord[],
) {
  "use step";
  console.log("[broadcast-campaign] sendReusableChunkStep", {
    tenantId,
    campaignId: campaign.campaignId,
    chunkSize: chunk.length,
  });
  const db = await openCommunityDb();
  let claimed: string[] = [];
  try {
    // Claim first (pending -> claimed). A retried step or concurrent worker only
    // ever sees recipients nobody has claimed, so no lease is messaged twice.
    claimed = await claimCampaignRecipients(
      db,
      tenantId,
      campaign.campaignId,
      chunk.map((r) => r.leaseId),
    );
    if (claimed.length === 0) {
      return { status: "ok" as const, sentDelta: 0, failedDelta: 0 };
    }

    const result = await sendBroadcastChunk({
      tenantId,
      leaseIds: claimed,
      body: campaign.templateBody,
    });

    if (result.killSwitch) {
      await releaseCampaignRecipients(db, tenantId, campaign.campaignId, claimed);
      return { status: "stopped" as const, sentDelta: 0, failedDelta: 0 };
    }

    if (result.rateLimited) {
      // Nothing was sent: safe to release and retry.
      await releaseCampaignRecipients(db, tenantId, campaign.campaignId, claimed);
      throw new RetryableError("PROVIDER_RATE_LIMITED", {
        retryAfter: result.retryAfterMs ?? 60_000,
      });
    }

    for (const leaseId of claimed) {
      await updateCampaignRecipient(db, tenantId, campaign.campaignId, leaseId, {
        state: "sent",
        error: null,
      });
    }
    return { status: "ok" as const, sentDelta: claimed.length, failedDelta: 0 };
  } catch (error) {
    if (error instanceof RetryableError) throw error;
    const code = (error as { code?: string })?.code ?? "SEND_FAILED";
    if (code === "PROVIDER_SESSION_RECONNECT_REQUIRED") {
      await releaseCampaignRecipients(db, tenantId, campaign.campaignId, claimed);
      await updateCampaignState(db, tenantId, campaign.campaignId, {
        state: "paused_reconnect",
      });
      return { status: "reconnect_required" as const, sentDelta: 0, failedDelta: 0 };
    }
    // The POST outcome is uncertain: keep recipients out of `pending` (never blind
    // re-send) and surface them as failed for operator review.
    for (const leaseId of claimed) {
      await updateCampaignRecipient(db, tenantId, campaign.campaignId, leaseId, {
        state: "failed",
        error: code,
      });
    }
    return { status: "ok" as const, sentDelta: 0, failedDelta: claimed.length };
  } finally {
    db.close?.();
  }
}

async function sendAdaptedChunkStep(
  tenantId: string,
  campaignId: string,
  chunk: CampaignRecipientRecord[],
) {
  "use step";
  console.log("[broadcast-campaign] sendAdaptedChunkStep", {
    tenantId,
    campaignId,
    chunkSize: chunk.length,
  });
  const db = await openCommunityDb();
  let sentDelta = 0;
  let failedDelta = 0;

  try {
    for (const recipient of chunk) {
      const body = recipient.body?.trim();
      if (!body) {
        await updateCampaignRecipient(db, tenantId, campaignId, recipient.leaseId, {
          state: "skipped",
          error: "EMPTY_BODY",
        });
        continue;
      }

      const [won] = await claimCampaignRecipients(db, tenantId, campaignId, [recipient.leaseId]);
      if (!won) continue; // already claimed/sent by another run

      try {
        const res = await sendCommunityOneToOne({
          tenantId,
          licenseId: recipient.leaseId,
          body,
        });
        if (res.ok) {
          sentDelta += 1;
          await updateCampaignRecipient(db, tenantId, campaignId, recipient.leaseId, {
            state: "sent",
            messageId: res.messageId ?? null,
            error: null,
          });
        } else {
          if (res.state === "kill_switch") {
            await releaseCampaignRecipients(db, tenantId, campaignId, [recipient.leaseId]);
            return { status: "stopped" as const, sentDelta, failedDelta };
          }
          if (res.status === 429) {
            // Rejected before delivery: release so the retry can send it.
            await releaseCampaignRecipients(db, tenantId, campaignId, [recipient.leaseId]);
            throw new RetryableError("PROVIDER_RATE_LIMITED", {
              retryAfter: res.retryAfterMs ?? 60_000,
            });
          }
          failedDelta += 1;
          await updateCampaignRecipient(db, tenantId, campaignId, recipient.leaseId, {
            state: "failed",
            error: res.state,
          });
        }
      } catch (error) {
        if (error instanceof RetryableError) throw error;
        const code = (error as { code?: string })?.code ?? "SEND_FAILED";
        if (code === "PROVIDER_SESSION_RECONNECT_REQUIRED") {
          await releaseCampaignRecipients(db, tenantId, campaignId, [recipient.leaseId]);
          await updateCampaignState(db, tenantId, campaignId, {
            state: "paused_reconnect",
          });
          return { status: "reconnect_required" as const, sentDelta, failedDelta };
        }
        failedDelta += 1;
        await updateCampaignRecipient(db, tenantId, campaignId, recipient.leaseId, {
          state: "failed",
          error: code,
        });
      }
    }

    return { status: "ok" as const, sentDelta, failedDelta };
  } finally {
    db.close?.();
  }
}

async function finalizeCampaignStep(
  tenantId: string,
  campaignId: string,
  state: "completed" | "paused" | "failed",
  counts: { sentCount: number; skippedCount: number; failedCount: number },
) {
  "use step";
  console.log("[broadcast-campaign] finalizeCampaignStep", {
    tenantId,
    campaignId,
    state,
    counts,
  });
  const db = await openCommunityDb();
  try {
    return await updateCampaignState(db, tenantId, campaignId, {
      state,
      sentCount: counts.sentCount,
      skippedCount: counts.skippedCount,
      failedCount: counts.failedCount,
    });
  } finally {
    db.close?.();
  }
}

/**
 * Durable broadcast campaign workflow with optional bundled AI adaptation,
 * paced chunk delivery, 429 RetryableError backoff, session-reconnect pause hook,
 * and `broadcast:progress` stream updates.
 */
export async function broadcastCampaignWorkflow(tenantId: string, campaignId: string) {
  "use workflow";
  const { workflowRunId } = getWorkflowMetadata();
  console.log("[broadcast-campaign] workflow start", {
    tenantId,
    campaignId,
    workflowRunId,
  });

  const { campaign, recipients } = await loadCampaignStep(
    tenantId,
    campaignId,
    workflowRunId,
  );

  let workingRecipients = recipients;
  if (campaign.copyMode === "ai_adapted" && workingRecipients.length > 0) {
    const adapted: CampaignRecipientRecord[] = [];
    for (const batch of chunkArray(workingRecipients, AI_ADAPT_BATCH)) {
      const result = await adaptRecipientsBatchStep(tenantId, campaign, batch);
      adapted.push(...result);
    }
    workingRecipients = adapted;
  }

  let sentCount = campaign.sentCount;
  let skippedCount = campaign.skippedCount;
  let failedCount = campaign.failedCount;

  const chunkSize =
    campaign.copyMode === "ai_adapted" ? ADAPTED_SEND_CHUNK : REUSABLE_SEND_CHUNK;
  const chunks = chunkArray(workingRecipients, chunkSize);

  for (let i = 0; i < chunks.length; i += 1) {
    const chunk = chunks[i];
    if ((await campaignGateStep(tenantId, campaignId)) === "stop") {
      await finalizeCampaignStep(tenantId, campaignId, "paused", {
        sentCount,
        skippedCount,
        failedCount,
      });
      return { campaignId, state: "paused", sentCount, skippedCount, failedCount };
    }
    const res =
      campaign.copyMode === "ai_adapted"
        ? await sendAdaptedChunkStep(tenantId, campaignId, chunk)
        : await sendReusableChunkStep(tenantId, campaign, chunk);

    sentCount += res.sentDelta;
    failedCount += res.failedDelta;

    if (res.status === "stopped") {
      await finalizeCampaignStep(tenantId, campaignId, "paused", {
        sentCount,
        skippedCount,
        failedCount,
      });
      return { campaignId, state: "paused", sentCount, skippedCount, failedCount };
    }

    if (res.status === "reconnect_required") {
      await emitProgressStep({
        campaignId,
        state: "paused_reconnect",
        totalCount: campaign.totalCount,
        sentCount,
        skippedCount,
        failedCount,
        timestamp: Date.now(),
      });

      using resumeHook = createHook<CampaignResumeSignal>({
        token: `cm-campaign-resume:${campaignId}`,
      });
      const signal = await resumeHook;
      if (signal.action === "cancel") {
        await finalizeCampaignStep(tenantId, campaignId, "paused", {
          sentCount,
          skippedCount,
          failedCount,
        });
        return { campaignId, state: "paused", sentCount, skippedCount, failedCount };
      }
      i -= 1;
      continue;
    }

    await emitProgressStep({
      campaignId,
      state: "running",
      totalCount: campaign.totalCount,
      sentCount,
      skippedCount,
      failedCount,
      timestamp: Date.now(),
    });

    if (i < chunks.length - 1) {
      await sleep("10s");
    }
  }

  const finalState =
    failedCount > 0 && sentCount === 0 ? ("failed" as const) : ("completed" as const);
  await finalizeCampaignStep(tenantId, campaignId, finalState, {
    sentCount,
    skippedCount,
    failedCount,
  });
  await emitProgressStep({
    campaignId,
    state: finalState,
    totalCount: campaign.totalCount,
    sentCount,
    skippedCount,
    failedCount,
    timestamp: Date.now(),
  });

  console.log("[broadcast-campaign] workflow complete", {
    tenantId,
    campaignId,
    finalState,
    sentCount,
    failedCount,
  });
  return { campaignId, state: finalState, sentCount, skippedCount, failedCount };
}

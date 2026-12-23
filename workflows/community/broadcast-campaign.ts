import {
  FatalError,
  RetryableError,
  createHook,
  getWorkflowMetadata,
  getWritable,
  sleep,
} from "workflow";
import { adaptedCopyFlags, draftCommunityMessage } from "../../server/vercel/community-ai.mjs";
import {
  confirmBroadcastDelivery,
  openCommunityDb,
  resolveTenantRecipients,
  sendBroadcastChunk,
  sendCommunityOneToOne,
} from "../../server/vercel/community-send.mjs";
import {
  ADAPTED_APPROVAL_REQUIRED_CODE,
  ADAPTED_DISPATCH_APPROVAL_IMPLEMENTED,
  communityDispatchGate,
} from "../../server/vercel/community-guards.mjs";
import {
  DISPATCHING_MARKER,
  UNCONFIRMED_MARKER,
  decodeEvidence,
  encodeEvidence,
  isUnresolvedAttempt,
  type DispatchEvidence,
} from "../../server/vercel/community-evidence.mjs";
import {
  claimCampaignRecipients,
  getCampaign,
  getLatestBrief,
  listCampaignRecipients,
  listOtherAttempts,
  releaseCampaignRecipients,
  updateCampaignRecipient,
  updateCampaignState,
  type CampaignRecipientRecord,
  type CampaignRecord,
} from "../../server/vercel/community-store.mjs";

const AI_ADAPT_BATCH = 15;
const REUSABLE_SEND_CHUNK = 50;
const ADAPTED_SEND_CHUNK = 20;
const UNCONFIRMED = UNCONFIRMED_MARKER;

/** Gate states that mean "nothing was posted, stop the run" (kill switch, acceptance, review tenant). */
const GATE_STATES = new Set(["kill_switch", "delivery_not_accepted", "review_tenant_not_allowed"]);

function unconfirmedError(evidence: DispatchEvidence | undefined, code?: string): string {
  return evidence ? encodeEvidence(UNCONFIRMED, evidence) : `${UNCONFIRMED}${code ? `:${code}` : ""}`.slice(0, 120);
}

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
    const gate = communityDispatchGate(process.env, { tenantId });
    if (!gate.ok) {
      throw new FatalError(gate.code);
    }
    // Adapted copy is generated after confirmation and never operator-approved, so
    // adapted dispatch stays disabled until an approval step exists.
    if (campaign.copyMode === "ai_adapted" && !ADAPTED_DISPATCH_APPROVAL_IMPLEMENTED) {
      throw new FatalError(ADAPTED_APPROVAL_REQUIRED_CODE);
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
): Promise<{ adapted: CampaignRecipientRecord[]; skipped: number }> {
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
    let skipped = 0;

    for (const recipient of batch) {
      let body = recipient.body?.trim() ?? "";
      if (!body) {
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
        body = drafted.body?.trim() ?? "";
      }
      // Unreviewed AI copy is never sent: anything the linter flags is skipped.
      const flags = adaptedCopyFlags(body);
      if (flags.length > 0) {
        await updateCampaignRecipient(db, tenantId, campaign.campaignId, recipient.leaseId, {
          state: "skipped",
          error: `LINT_FLAGGED:${flags.join(",").slice(0, 150)}`,
        });
        skipped += 1;
        continue;
      }
      await updateCampaignRecipient(db, tenantId, campaign.campaignId, recipient.leaseId, { body });
      adapted.push({ ...recipient, body });
    }
    return { adapted, skipped };
  } finally {
    db.close?.();
  }
}

/** Fresh pause / kill-switch check before every chunk; the workflow must stop sending when it says "stop". */
async function campaignGateStep(tenantId: string, campaignId: string): Promise<"go" | "stop"> {
  "use step";
  if (!communityDispatchGate(process.env, { tenantId }).ok) return "stop";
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

type ChunkResult = {
  status: "ok" | "stopped" | "reconnect_required";
  sentDelta: number;
  failedDelta: number;
  skippedDelta: number;
};

/**
 * Reconcile recipients left `claimed` + DELIVERY_UNCONFIRMED by an earlier run
 * BEFORE anything is re-posted. Read-only: confirmed ones become `sent`; the rest
 * stay unconfirmed for operator review (they are never auto-released to pending).
 */
async function reconcileUnconfirmedStep(
  tenantId: string,
  campaign: CampaignRecord,
): Promise<{ confirmed: number }> {
  "use step";
  const db = await openCommunityDb();
  try {
    const claimed = await listCampaignRecipients(db, tenantId, campaign.campaignId, {
      state: "claimed",
      limit: 2000,
    });
    // Only attempts with a recorded dispatch (evidence) can ever be confirmed.
    const unresolved = claimed.filter((r) => isUnresolvedAttempt(r.error));
    const items = unresolved
      .map((r) => ({
        leaseId: r.leaseId,
        body: campaign.copyMode === "ai_adapted" ? (r.body ?? "") : campaign.templateBody,
        evidence: decodeEvidence(r.error),
      }))
      .filter((i) => i.body);
    if (items.length === 0) return { confirmed: 0 };
    let confirmed: { leaseId: string; messageId: string }[] = [];
    try {
      const others = await listOtherAttempts(db, tenantId, campaign.campaignId, items.map((i) => i.leaseId));
      ({ confirmed } = await confirmBroadcastDelivery({
        tenantId,
        items,
        excludeMessageIds: others.creditedMessageIds,
        overlappingLeaseIds: others.overlappingLeaseIds,
      }));
    } catch {
      return { confirmed: 0 }; // cannot read back: leave unconfirmed
    }
    for (const { leaseId, messageId } of confirmed) {
      await updateCampaignRecipient(db, tenantId, campaign.campaignId, leaseId, {
        state: "sent",
        messageId,
        error: null,
      });
    }
    return { confirmed: confirmed.length };
  } finally {
    db.close?.();
  }
}

async function sendReusableChunkStep(
  tenantId: string,
  campaign: CampaignRecord,
  chunk: CampaignRecipientRecord[],
): Promise<ChunkResult> {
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
      return { status: "ok", sentDelta: 0, failedDelta: 0, skippedDelta: 0 };
    }

    const others = await listOtherAttempts(db, tenantId, campaign.campaignId, claimed);
    const result = await sendBroadcastChunk({
      tenantId,
      leaseIds: claimed,
      body: campaign.templateBody,
      excludeMessageIds: others.creditedMessageIds,
      overlappingLeaseIds: others.overlappingLeaseIds,
      // Durable dispatch record BEFORE the POST: if this write fails, nothing is sent.
      recordAttempt: async ({ evidence }) => {
        for (const [leaseId, ev] of Object.entries(evidence)) {
          await updateCampaignRecipient(db, tenantId, campaign.campaignId, leaseId, {
            state: "claimed",
            error: encodeEvidence(DISPATCHING_MARKER, ev),
          });
        }
      },
    });

    if (result.gated || result.killSwitch) {
      // Kill switch / acceptance / review-tenant gate closed at dispatch: nothing was posted.
      await releaseCampaignRecipients(db, tenantId, campaign.campaignId, claimed);
      return { status: "stopped", sentDelta: 0, failedDelta: 0, skippedDelta: 0 };
    }

    if (result.rateLimited) {
      // Nothing was sent: safe to release and retry.
      await releaseCampaignRecipients(db, tenantId, campaign.campaignId, claimed);
      throw new RetryableError("PROVIDER_RATE_LIMITED", {
        retryAfter: result.retryAfterMs ?? 60_000,
      });
    }

    // Leases whose conversation could not be baselined were not posted and cannot be
    // verified later: fail them (never retried automatically).
    const unverifiable = new Set(result.unverifiableLeaseIds ?? []);
    for (const leaseId of unverifiable) {
      await updateCampaignRecipient(db, tenantId, campaign.campaignId, leaseId, {
        state: "failed",
        error: "BASELINE_UNREADABLE",
      });
    }
    // Leases that do not belong to the tenant are never messaged.
    const ineligible = new Set(result.ineligibleLeaseIds ?? []);
    for (const leaseId of ineligible) {
      await updateCampaignRecipient(db, tenantId, campaign.campaignId, leaseId, {
        state: "skipped",
        error: "NOT_TENANT_LEASE",
      });
    }
    const rest = claimed.filter((id) => !ineligible.has(id) && !unverifiable.has(id));

    if (result.optInRefused) {
      // Provider refused before delivering anything.
      for (const leaseId of rest) {
        await updateCampaignRecipient(db, tenantId, campaign.campaignId, leaseId, {
          state: "skipped",
          error: result.code ?? "MESSAGING_NOT_OPTED_IN",
        });
      }
      return { status: "ok", sentDelta: 0, failedDelta: unverifiable.size, skippedDelta: ineligible.size + rest.length };
    }

    // Mark ONLY confirmed deliveries as sent. The rest stay `claimed` with an
    // unconfirmed marker: not sent, not re-POSTed, reconciled by readback later.
    const delivered = new Map((result.confirmed ?? []).map((c) => [c.leaseId, c.messageId]));
    let unconfirmed = 0;
    for (const leaseId of rest) {
      if (delivered.has(leaseId)) {
        await updateCampaignRecipient(db, tenantId, campaign.campaignId, leaseId, {
          state: "sent",
          messageId: delivered.get(leaseId) ?? null,
          error: null,
        });
      } else {
        unconfirmed += 1;
        await updateCampaignRecipient(db, tenantId, campaign.campaignId, leaseId, {
          state: "claimed",
          error: unconfirmedError(result.evidence?.[leaseId]),
        });
      }
    }
    return {
      status: "ok",
      sentDelta: rest.length - unconfirmed,
      failedDelta: unconfirmed + unverifiable.size,
      skippedDelta: ineligible.size,
    };
  } catch (error) {
    if (error instanceof RetryableError) throw error;
    const code = (error as { code?: string })?.code ?? "SEND_FAILED";
    if (code === "PROVIDER_SESSION_RECONNECT_REQUIRED") {
      await releaseCampaignRecipients(db, tenantId, campaign.campaignId, claimed);
      await updateCampaignState(db, tenantId, campaign.campaignId, {
        state: "paused_reconnect",
      });
      return { status: "reconnect_required", sentDelta: 0, failedDelta: 0, skippedDelta: 0 };
    }
    if (code === "MY_OPT_IN_REQUIRED") {
      // Failed before any POST: nothing was sent, so release and pause the run.
      await releaseCampaignRecipients(db, tenantId, campaign.campaignId, claimed);
      return { status: "stopped", sentDelta: 0, failedDelta: 0, skippedDelta: 0 };
    }
    // The POST outcome is uncertain: keep recipients out of `pending` (never blind
    // re-send). Unverified ones stay claimed+unconfirmed; the rest are failed.
    const errEvidence = (error as { evidence?: Record<string, DispatchEvidence> })?.evidence;
    const unverified = new Set((error as { unconfirmedLeaseIds?: string[] })?.unconfirmedLeaseIds ?? []);
    for (const leaseId of claimed) {
      // A lease with a recorded dispatch is never `failed`: the POST may have landed.
      const keepClaimed = unverified.has(leaseId) || Boolean(errEvidence?.[leaseId]);
      await updateCampaignRecipient(db, tenantId, campaign.campaignId, leaseId, {
        state: keepClaimed ? "claimed" : "failed",
        error: keepClaimed ? unconfirmedError(errEvidence?.[leaseId], code) : code,
      });
    }
    return { status: "ok", sentDelta: 0, failedDelta: claimed.length, skippedDelta: 0 };
  } finally {
    db.close?.();
  }
}

async function sendAdaptedChunkStep(
  tenantId: string,
  campaignId: string,
  chunk: CampaignRecipientRecord[],
): Promise<ChunkResult> {
  "use step";
  console.log("[broadcast-campaign] sendAdaptedChunkStep", {
    tenantId,
    campaignId,
    chunkSize: chunk.length,
  });
  const db = await openCommunityDb();
  let sentDelta = 0;
  let failedDelta = 0;
  let skippedDelta = 0;

  try {
    // Server-side recipient truth, read fresh on every attempt: only the tenant's
    // own messageable leases are sent to, and the licenseId comes from that read
    // (a lease id is NOT a license id).
    let resolved;
    try {
      resolved = await resolveTenantRecipients({ tenantId, leaseIds: chunk.map((r) => r.leaseId) });
    } catch (error) {
      const code = (error as { code?: string })?.code ?? "SEND_FAILED";
      if (code === "PROVIDER_SESSION_RECONNECT_REQUIRED") {
        await updateCampaignState(db, tenantId, campaignId, { state: "paused_reconnect" });
        return { status: "reconnect_required", sentDelta, failedDelta, skippedDelta };
      }
      if (code === "MY_OPT_IN_REQUIRED") {
        return { status: "stopped", sentDelta, failedDelta, skippedDelta };
      }
      throw error;
    }
    const byLease = new Map(resolved.allowed.map((r: { leaseId: string }) => [r.leaseId, r]));

    for (const recipient of chunk) {
      const target = byLease.get(recipient.leaseId) as
        | { licenseId: string; conversationId: string | null }
        | undefined;
      if (!target) {
        skippedDelta += 1;
        await updateCampaignRecipient(db, tenantId, campaignId, recipient.leaseId, {
          state: "skipped",
          error: "NOT_TENANT_LEASE",
        });
        continue;
      }
      const body = recipient.body?.trim();
      if (!body) {
        skippedDelta += 1;
        await updateCampaignRecipient(db, tenantId, campaignId, recipient.leaseId, {
          state: "skipped",
          error: "EMPTY_BODY",
        });
        continue;
      }
      const flags = adaptedCopyFlags(body);
      if (flags.length > 0) {
        skippedDelta += 1;
        await updateCampaignRecipient(db, tenantId, campaignId, recipient.leaseId, {
          state: "skipped",
          error: `LINT_FLAGGED:${flags.join(",").slice(0, 150)}`,
        });
        continue;
      }

      const [won] = await claimCampaignRecipients(db, tenantId, campaignId, [recipient.leaseId]);
      if (!won) continue; // already claimed/sent by another run

      try {
        const others = await listOtherAttempts(db, tenantId, campaignId, [recipient.leaseId]);
        const res = await sendCommunityOneToOne({
          tenantId,
          licenseId: target.licenseId,
          conversationId: target.conversationId,
          body,
          excludeMessageIds: others.creditedMessageIds,
          overlapping: others.overlappingLeaseIds.includes(recipient.leaseId),
          recordAttempt: async ({ evidence }) => {
            await updateCampaignRecipient(db, tenantId, campaignId, recipient.leaseId, {
              state: "claimed",
              error: encodeEvidence(DISPATCHING_MARKER, evidence),
            });
          },
        });
        if (res.ok) {
          sentDelta += 1;
          await updateCampaignRecipient(db, tenantId, campaignId, recipient.leaseId, {
            state: "sent",
            messageId: res.messageId ?? null,
            error: null,
          });
        } else {
          if (GATE_STATES.has(res.state ?? "")) {
            await releaseCampaignRecipients(db, tenantId, campaignId, [recipient.leaseId]);
            return { status: "stopped", sentDelta, failedDelta, skippedDelta };
          }
          if (res.status === 429) {
            // Rejected before delivery: release so the retry can send it.
            await releaseCampaignRecipients(db, tenantId, campaignId, [recipient.leaseId]);
            throw new RetryableError("PROVIDER_RATE_LIMITED", {
              retryAfter: res.retryAfterMs ?? 60_000,
            });
          }
          failedDelta += 1;
          // `unconfirmed` stays claimed (not sent, not re-POSTed, reconciled later).
          await updateCampaignRecipient(db, tenantId, campaignId, recipient.leaseId, {
            state: res.state === "unconfirmed" ? "claimed" : "failed",
            error: res.state === "unconfirmed" ? unconfirmedError(res.evidence) : res.state,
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
          return { status: "reconnect_required", sentDelta, failedDelta, skippedDelta };
        }
        failedDelta += 1;
        await updateCampaignRecipient(db, tenantId, campaignId, recipient.leaseId, {
          state: "failed",
          error: code,
        });
      }
    }

    return { status: "ok", sentDelta, failedDelta, skippedDelta };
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
  let skippedBase = 0;
  if (campaign.copyMode === "ai_adapted" && workingRecipients.length > 0) {
    const adapted: CampaignRecipientRecord[] = [];
    let adaptSkipped = 0;
    for (const batch of chunkArray(workingRecipients, AI_ADAPT_BATCH)) {
      const result = await adaptRecipientsBatchStep(tenantId, campaign, batch);
      adapted.push(...result.adapted);
      adaptSkipped += result.skipped;
    }
    workingRecipients = adapted;
    skippedBase = adaptSkipped;
  }

  const reconciled = await reconcileUnconfirmedStep(tenantId, campaign);

  let sentCount = campaign.sentCount + reconciled.confirmed;
  let skippedCount = campaign.skippedCount + skippedBase;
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
    skippedCount += res.skippedDelta;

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

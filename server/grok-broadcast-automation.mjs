import { randomBytes } from "node:crypto";
import { ProviderError } from "./provider-http.mjs";
import {
  MESSAGING_BROADCAST_AUDIENCES,
  MESSAGING_BROADCAST_CONTRACT,
} from "./license-broadcast.mjs";
import {
  eligibilityMatchesMassRow,
  pickMassVerificationSample,
} from "./messaging-mass-recipients.mjs";
import { GROK_BROADCAST_STORE_MAX_PENDING_BATCH } from "./storage/d1-grok-broadcast-store.mjs";
import { lintGrokBroadcastBody, polishGrokBroadcastBody } from "./grok-broadcast-style.mjs";
import { parseGrokBotSecret } from "./ulo-reply-hmac.mjs";

export const GROK_BROADCAST_AUDIENCE_ROUTE = "/api/automation/grok-broadcast/audience";
export const GROK_BROADCAST_CREATE_ROUTE = "/api/automation/grok-broadcast/create";
export const GROK_BROADCAST_SEND_ROUTE = "/api/automation/grok-broadcast/send";
export const GROK_BROADCAST_STATUS_ROUTE = "/api/automation/grok-broadcast/status";
export const GROK_BROADCAST_ROUTES = new Set([
  GROK_BROADCAST_AUDIENCE_ROUTE,
  GROK_BROADCAST_CREATE_ROUTE,
  GROK_BROADCAST_SEND_ROUTE,
  GROK_BROADCAST_STATUS_ROUTE,
]);

export const GROK_BROADCAST_MAX_RECIPIENTS = GROK_BROADCAST_STORE_MAX_PENDING_BATCH;
export const GROK_BROADCAST_AUDIENCE_CACHE_TTL_MS = 15 * 60 * 1000;
export const GROK_OUTBOX_PREVIEW_LIMIT_PER_MINUTE = 15;
export const GROK_MASS_VERIFICATION_SAMPLE_SIZE = 5;

const BATCH_SIZE = MESSAGING_BROADCAST_CONTRACT.concurrency;
const RATE_LIMIT_CODES = new Set(["MESSAGING_RATE_LIMITED", "MESSAGING_BROADCAST_RATE_LIMITED"]);

export function grokBroadcastGlobalConfig(env = {}) {
  const allowedTenant = typeof env.NODEHUB_GROK_BROADCAST_TENANT_ID === "string" && env.NODEHUB_GROK_BROADCAST_TENANT_ID
    ? env.NODEHUB_GROK_BROADCAST_TENANT_ID
    : (typeof env.NODEHUB_COMMUNITY_DEFAULT_TENANT_ID === "string" ? env.NODEHUB_COMMUNITY_DEFAULT_TENANT_ID : null);
  return Object.freeze({
    masterEnabled: env.NODEHUB_GROK_BROADCASTS === "1",
    killSwitch: env.NODEHUB_GROK_BROADCAST_KILL_SWITCH === "1",
    allowedTenantId: allowedTenant,
    grokSecret: parseGrokBotSecret(env.NODEHUB_GROK_BOT_HMAC_SECRET),
  });
}

export function grokBroadcastAllowed(config, preferences) {
  if (!config?.masterEnabled || config.killSwitch) return false;
  if (!preferences?.grokBroadcastEnabled || preferences?.grokBroadcastPaused) return false;
  return true;
}

function audit(auditLog, eventType, accountId, metadata) {
  try { auditLog?.record({ eventType, accountId, metadata }); } catch { /* never blocks */ }
}

function assertTenant(config, tenantId) {
  if (!config?.allowedTenantId || tenantId !== config.allowedTenantId) throw new ProviderError("GROK_BROADCAST_TENANT_FORBIDDEN", 403);
}

function tenantContext(session) {
  return {
    origin: session.origin,
    cookieHeader: "",
    sessions: { requireSession: async () => session },
  };
}

function segmentFromScan(scan, maxRecipients) {
  return {
    audienceId: scan.audience,
    boundLeasedLicenses: scan.boundLeasedTotal,
    checkedLicenses: scan.checkedLicenses,
    eligibleRecipients: scan.eligibleRecipients,
    eligibleUlos: scan.eligibleUlos,
    maxRecipients,
    coverage: {
      status: "complete",
      state: "complete",
      checkedLicenses: scan.checkedLicenses,
      boundLeasedLicenses: scan.boundLeasedTotal,
    },
  };
}

export function createGrokPreviewPacing({ limitPerMinute = GROK_OUTBOX_PREVIEW_LIMIT_PER_MINUTE, now = Date.now } = {}) {
  const windows = new Map();
  function windowFor(tenantId) {
    const timestamp = now();
    let row = windows.get(tenantId);
    if (!row || row.until <= timestamp) row = { count: 0, until: timestamp + 60000 };
    windows.set(tenantId, row);
    return row;
  }
  return {
    remaining(tenantId) {
      const row = windowFor(tenantId);
      return { remaining: Math.max(0, limitPerMinute - row.count), until: row.until };
    },
    reserve(tenantId, quantity = 1) {
      if (!Number.isInteger(quantity) || quantity < 1) return { allowed: 0, until: windowFor(tenantId).until };
      const row = windowFor(tenantId);
      const headroom = Math.max(0, limitPerMinute - row.count);
      if (headroom < quantity) return { allowed: 0, until: row.until };
      row.count += quantity;
      return { allowed: quantity, until: row.until };
    },
    clear() { windows.clear(); },
  };
}

function pacingFields(until, timestamp) {
  const retryAfterMs = Math.max(0, until - timestamp);
  return {
    retryAfterMs,
    nextAllowedAt: new Date(until).toISOString(),
  };
}

export function createGrokBroadcastAutomation({
  store,
  getPreferences,
  messagingBroadcast,
  readMessagingEligibility = null,
  messagingForTenantSession,
  requireTenantSession,
  authorizeAccount,
  onRecipientDispatched,
  auditLog = null,
  config,
  previewPacing = createGrokPreviewPacing(),
  audienceCacheTtlMs = GROK_BROADCAST_AUDIENCE_CACHE_TTL_MS,
  now = Date.now,
} = {}) {
  if (!store || typeof store.insertDraft !== "function") throw new Error("GROK_BROADCAST_STORE_INVALID");
  if (!messagingBroadcast || typeof messagingBroadcast.massAudienceBundleForSession !== "function") {
    throw new Error("GROK_BROADCAST_MESSAGING_INVALID");
  }
  if (typeof requireTenantSession !== "function") throw new Error("GROK_BROADCAST_SESSION_INVALID");

  async function assertOperational(tenantId) {
    assertTenant(config, tenantId);
    if (!grokBroadcastAllowed(config, await getPreferences({ tenantId }))) throw new ProviderError("GROK_BROADCAST_DISABLED", 503);
  }

  async function previewBudget(tenantId) {
    if (typeof store.countOutboxPreviewsSince === "function") {
      const sinceMs = now() - 60000;
      const used = await store.countOutboxPreviewsSince({ tenantId, sinceMs });
      const until = now() + 60000;
      return { remaining: Math.max(0, GROK_OUTBOX_PREVIEW_LIMIT_PER_MINUTE - used), until };
    }
    return previewPacing.remaining(tenantId);
  }

  async function verifyMassSample(session, massRows, tenantId) {
    if (typeof readMessagingEligibility !== "function") return;
    const sample = pickMassVerificationSample(massRows, GROK_MASS_VERIFICATION_SAMPLE_SIZE);
    const mismatches = [];
    for (const row of sample) {
      if (!row.conversationId) continue;
      let eligibilityRows;
      try {
        eligibilityRows = await readMessagingEligibility(session, row.licenseId);
      } catch (error) {
        mismatches.push({ licenseId: row.licenseId, reason: error?.code ?? "eligibility_error" });
        continue;
      }
      const match = eligibilityMatchesMassRow(row, eligibilityRows, session.subjectId);
      if (!match.ok) mismatches.push({ licenseId: row.licenseId, reason: match.reason });
    }
    if (mismatches.length) {
      audit(auditLog, "grok_broadcast_mass_audience_mismatch", tenantId, { state: "sample_mismatch", quantity: mismatches.length });
    } else if (sample.length) {
      audit(auditLog, "grok_broadcast_mass_audience_verified", tenantId, { state: "sample_ok", quantity: sample.length });
    }
  }

  async function audienceCacheFresh(tenantId) {
    if (typeof store.getAudienceCache !== "function") return false;
    const cache = await store.getAudienceCache({ tenantId });
    if (!cache || !Number.isFinite(cache.expiresAt) || cache.expiresAt <= now()) return false;
    for (const audienceId of MESSAGING_BROADCAST_AUDIENCES) {
      const scan = await store.getAudienceScan({ tenantId, audience: audienceId });
      if (!scan || scan.state !== "complete") return false;
    }
    return true;
  }

  async function ensureMassAudienceLoaded(session, tenantId) {
    if (await audienceCacheFresh(tenantId)) return;
    const bundle = await messagingBroadcast.massAudienceBundleForSession(session);
    const cache = typeof store.getAudienceCache === "function" ? await store.getAudienceCache({ tenantId }) : null;
    const needsVerification = !cache?.verificationCompleted;
    if (needsVerification) await verifyMassSample(session, bundle.massRows, tenantId);
    const segmentMap = {};
    for (const segment of bundle.segments) segmentMap[segment.audienceId] = segment;
    if (typeof store.replaceAudienceBundle === "function") {
      await store.replaceAudienceBundle({ tenantId, segments: segmentMap, members: bundle.members });
    }
    if (typeof store.setAudienceCache === "function") {
      await store.setAudienceCache({
        tenantId,
        sourceRowCount: bundle.sourceRowCount,
        boundLeasedTotal: bundle.boundLeasedTotal,
        checkedLicenses: bundle.checkedLicenses,
        fetchedAt: bundle.fetchedAt,
        expiresAt: now() + audienceCacheTtlMs,
        verificationCompleted: needsVerification || Boolean(cache?.verificationCompleted),
      });
    }
  }

  async function listAudiences({ tenantId }) {
    await assertOperational(tenantId);
    const session = await requireTenantSession(tenantId);
    authorizeAccount(session, "account.read");
    await ensureMassAudienceLoaded(session, tenantId);
    const segments = [];
    for (const audienceId of MESSAGING_BROADCAST_AUDIENCES) {
      const scan = await store.getAudienceScan({ tenantId, audience: audienceId });
      if (!scan) throw new ProviderError("GROK_BROADCAST_AUDIENCE_SCAN_MISSING", 503);
      segments.push(segmentFromScan(scan, GROK_BROADCAST_MAX_RECIPIENTS));
    }
    return {
      segments,
      contract: {
        maxRecipients: GROK_BROADCAST_MAX_RECIPIENTS,
        rateLimitPerMinute: MESSAGING_BROADCAST_CONTRACT.rateLimitPerMinute,
        audienceCacheTtlMs,
      },
    };
  }

  async function createDraft({ tenantId, audience, body }) {
    await assertOperational(tenantId);
    if (!MESSAGING_BROADCAST_AUDIENCES.includes(audience)) throw new ProviderError("GROK_BROADCAST_AUDIENCE_INVALID", 400);
    const session = await requireTenantSession(tenantId);
    authorizeAccount(session, "account.read");
    await ensureMassAudienceLoaded(session, tenantId);
    const scan = await store.getAudienceScan({ tenantId, audience });
    if (!scan || scan.state !== "complete") throw new ProviderError("GROK_BROADCAST_AUDIENCE_INCOMPLETE", 409);
    const polished = polishGrokBroadcastBody(body);
    const lint = lintGrokBroadcastBody(polished);
    const recipients = await store.listAudienceMembers({ tenantId, audience, limit: GROK_BROADCAST_MAX_RECIPIENTS });
    if (!recipients.length) throw new ProviderError("GROK_BROADCAST_EMPTY_AUDIENCE", 409);
    const draftId = randomBytes(32).toString("base64url");
    const draft = await store.insertDraft({
      tenantId,
      draftId,
      audience,
      body: polished,
      recipients,
      lintIssues: lint.issues,
    });
    audit(auditLog, "grok_broadcast_draft_created", tenantId, { state: lint.ok ? "lint_ok" : "lint_failed", quantity: recipients.length });
    return {
      draftId: draft.draftId,
      audience: draft.audience,
      recipientCount: draft.recipientCount,
      lint: { ok: lint.ok, issues: lint.issues },
      state: draft.state,
    };
  }

  async function sendBatch({ tenantId, draftId, session, draft, confirmSend }) {
    const budget = await previewBudget(tenantId);
    if (budget.remaining === 0) {
      const status = await store.status({ tenantId, draftId });
      return { status, rateLimited: true, pacingUntil: budget.until };
    }

    if (confirmSend) {
      await store.setDraftSendConfirmed({ tenantId, draftId, autoSend: true });
      await store.setDraftState({ tenantId, draftId, state: "sending" });
    } else if (draft.state === "pending") {
      throw new ProviderError("GROK_BROADCAST_DRAFT_NOT_SENDABLE", 409);
    }

    const ctx = tenantContext(session);
    const messaging = messagingForTenantSession(session, ctx.sessions);
    const batchLimit = Math.min(BATCH_SIZE, budget.remaining, GROK_OUTBOX_PREVIEW_LIMIT_PER_MINUTE);
    const licenseIds = await store.listPendingRecipients({ tenantId, draftId, limit: batchLimit });

    let rateLimited = false;
    let pacingUntil = budget.until;
    for (const licenseId of licenseIds) {
      const currentBudget = await previewBudget(tenantId);
      pacingUntil = currentBudget.until;
      if (currentBudget.remaining === 0) {
        rateLimited = true;
        break;
      }
      if (typeof store.countOutboxPreviewsSince !== "function") {
        const reserved = previewPacing.reserve(tenantId, 1);
        if (reserved.allowed !== 1) {
          rateLimited = true;
          pacingUntil = reserved.until;
          break;
        }
      }
      try {
        const preview = await messaging.preview(ctx, { licenseId, page: 1, body: draft.body });
        const confirmed = await messaging.confirm(ctx, { confirmationId: preview.confirmationId });
        if (confirmed.state !== "verified") {
          await store.markRecipient({ tenantId, draftId, licenseId, state: "failed", errorCode: confirmed.state });
        } else {
          await store.markRecipient({ tenantId, draftId, licenseId, state: "sent", messageId: confirmed.messageId ?? null });
          await onRecipientDispatched?.(session, { licenseId });
        }
      } catch (error) {
        const code = typeof error?.code === "string" ? error.code : "GROK_BROADCAST_SEND_FAILED";
        if (RATE_LIMIT_CODES.has(code)) {
          rateLimited = true;
          break;
        }
        await store.markRecipient({ tenantId, draftId, licenseId, state: "failed", errorCode: code });
      }
    }

    const status = await store.status({ tenantId, draftId });
    if (status.pending === 0) {
      const terminal = status.failed > 0 && status.sent === 0 ? "failed" : "completed";
      await store.setDraftState({ tenantId, draftId, state: terminal });
      await store.setDraftSendConfirmed({ tenantId, draftId, autoSend: false });
      status.state = terminal;
      audit(auditLog, "grok_broadcast_send_completed", tenantId, { state: terminal, quantity: status.sent });
    } else {
      audit(auditLog, "grok_broadcast_send_progress", tenantId, { state: "sending", quantity: status.sent });
    }
    return { status, rateLimited, pacingUntil };
  }

  async function sendDraft({ tenantId, draftId, confirm }) {
    await assertOperational(tenantId);
    if (confirm !== true) throw new ProviderError("GROK_BROADCAST_CONFIRM_REQUIRED", 400);
    const draft = await store.getDraft({ tenantId, draftId });
    if (!draft) throw new ProviderError("GROK_BROADCAST_DRAFT_NOT_FOUND", 404);
    if (draft.state === "completed") return await store.status({ tenantId, draftId });
    if (draft.state !== "pending" && draft.state !== "sending") throw new ProviderError("GROK_BROADCAST_DRAFT_NOT_SENDABLE", 409);
    if (!lintGrokBroadcastBody(draft.body).ok) throw new ProviderError("GROK_BROADCAST_LINT_FAILED", 409);

    const session = await requireTenantSession(tenantId);
    authorizeAccount(session, "account.read");
    const { status, rateLimited, pacingUntil } = await sendBatch({
      tenantId,
      draftId,
      session,
      draft,
      confirmSend: !draft.sendConfirmed,
    });
    if (rateLimited || (status.pending > 0 && (await previewBudget(tenantId)).remaining === 0)) {
      return { ...status, ...pacingFields(pacingUntil, now()) };
    }
    return status;
  }

  async function draftStatus({ tenantId, draftId }) {
    await assertOperational(tenantId);
    const status = await store.status({ tenantId, draftId });
    if (!status) throw new ProviderError("GROK_BROADCAST_DRAFT_NOT_FOUND", 404);
    return status;
  }

  async function dispatchScheduledWork({ scheduledTime = now() } = {}) {
    if (!config?.allowedTenantId || !grokBroadcastAllowed(config, await getPreferences({ tenantId: config.allowedTenantId }))) {
      return { audiencePages: 0, sendBatches: 0 };
    }
    const tenantId = config.allowedTenantId;
    const session = await requireTenantSession(tenantId);
    authorizeAccount(session, "account.read");

    let sendBatches = 0;
    const draftIds = await store.listAutoSendDrafts({ tenantId });
    for (const draftId of draftIds) {
      const draft = await store.getDraft({ tenantId, draftId });
      if (!draft || !draft.autoSend || !draft.sendConfirmed || draft.pendingCount === 0) continue;
      const budget = await previewBudget(tenantId);
      if (budget.remaining === 0) break;
      await sendBatch({ tenantId, draftId, session, draft, confirmSend: false });
      sendBatches += 1;
    }
    return { audiencePages: 0, sendBatches, scheduledTime };
  }

  return Object.freeze({
    config,
    listAudiences,
    createDraft,
    sendDraft,
    draftStatus,
    dispatchScheduledWork,
    grokBroadcastAllowed: (preferences) => grokBroadcastAllowed(config, preferences),
    previewPacing,
    ensureMassAudienceLoaded,
  });
}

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
import {
  BULK_MIN_INTERVAL_MS,
  BULK_RATE_LIMIT_BACKOFF_MS,
  MASS_DELIVERY_UNCONFIRMED,
  bulkChunkSize,
  classifyRecipientLease,
  deliveredConversationIds,
  isMassOptInRefusal,
  isMassRateLimit,
  massLeaseIndex,
  postMassMessage,
  readMassConversations,
} from "./messaging-mass-send.mjs";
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

export function grokBroadcastAllowed(config, preferences, { ignorePause = false } = {}) {
  if (!config?.masterEnabled || config.killSwitch) return false;
  if (!preferences?.grokBroadcastEnabled) return false;
  if (!ignorePause && preferences?.grokBroadcastPaused) return false;
  return true;
}

function audit(auditLog, eventType, accountId, metadata) {
  try { auditLog?.record({ eventType, accountId, metadata }); } catch { /* never blocks */ }
}

function assertTenant(config, tenantId) {
  if (!config?.allowedTenantId || tenantId !== config.allowedTenantId) throw new ProviderError("GROK_BROADCAST_TENANT_FORBIDDEN", 403);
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
  request = null,
  previewPacing = createGrokPreviewPacing(),
  audienceCacheTtlMs = GROK_BROADCAST_AUDIENCE_CACHE_TTL_MS,
  now = Date.now,
} = {}) {
  if (!store || typeof store.insertDraft !== "function") throw new Error("GROK_BROADCAST_STORE_INVALID");
  if (!messagingBroadcast || typeof messagingBroadcast.massAudienceBundleForSession !== "function") {
    throw new Error("GROK_BROADCAST_MESSAGING_INVALID");
  }
  if (typeof messagingForTenantSession !== "function") throw new Error("GROK_BROADCAST_MESSAGING_INVALID");
  if (typeof requireTenantSession !== "function") throw new Error("GROK_BROADCAST_SESSION_INVALID");

  async function assertOperational(tenantId, { ignorePause = false } = {}) {
    assertTenant(config, tenantId);
    if (!grokBroadcastAllowed(config, await getPreferences({ tenantId }), { ignorePause })) throw new ProviderError("GROK_BROADCAST_DISABLED", 503);
  }

  async function assertOwnerApproval(tenantId, ownerApproval) {
    if (!ownerApproval || ownerApproval.tenantId !== tenantId || typeof ownerApproval.assertCurrent !== "function") {
      throw new ProviderError("GROK_BROADCAST_OWNER_APPROVAL_REQUIRED", 403);
    }
    await ownerApproval.assertCurrent();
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

  async function listAudiences({ tenantId, hmacAuthorized = false }) {
    await assertOperational(tenantId, { ignorePause: hmacAuthorized === true });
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

  async function createDraft({ tenantId, audience, body, hmacAuthorized = false }) {
    await assertOperational(tenantId, { ignorePause: hmacAuthorized === true });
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

  function bulkFields({ chunkSize, attempted = 0, providerSentCount = null, verified = 0, alreadyDelivered = 0, completedBatches = 0 }) {
    return {
      chunkSize,
      attempted,
      providerSentCount,
      verified,
      alreadyDelivered,
      nextChunkSize: bulkChunkSize(completedBatches),
    };
  }

  async function finishDraft(tenantId, draftId, bulk) {
    const status = await store.status({ tenantId, draftId });
    if (status.pending === 0) {
      const terminal = status.failed > 0 && status.sent === 0 ? "failed" : "completed";
      await store.setDraftState({ tenantId, draftId, state: terminal });
      await store.setDraftSendConfirmed({ tenantId, draftId, autoSend: false });
      status.state = terminal;
      status.autoSend = false;
      audit(auditLog, "grok_broadcast_send_completed", tenantId, { state: terminal, quantity: status.sent });
    } else {
      audit(auditLog, "grok_broadcast_send_progress", tenantId, { state: "sending", quantity: status.sent });
    }
    return { status, bulk };
  }

  // One mass-send call for the next chunk. Sent rows stay sent. A conversation
  // whose latest text is already this body is marked sent and left out of the
  // call. Unconfirmed rows are read back and are never claimed again.
  async function sendMassBatch({ tenantId, draftId, session, draft, confirmSend, ownerApproval = null }) {
    if (confirmSend) await store.setDraftState({ tenantId, draftId, state: "sending" });
    else if (draft.state === "pending") throw new ProviderError("GROK_BROADCAST_DRAFT_NOT_SENDABLE", 409);

    const current = await store.getDraft({ tenantId, draftId });
    const nextAt = Date.parse(current?.nextBulkAt ?? "");
    if (typeof request !== "function") throw new ProviderError("MESSAGING_MASS_SEND_UNAVAILABLE", 503);
    if (Number.isFinite(nextAt) && nextAt > now()) {
      const finished = await finishDraft(tenantId, draftId, bulkFields({
        chunkSize: 0,
        completedBatches: current.bulkBatches,
      }));
      return { ...finished, rateLimited: true, pacingUntil: nextAt };
    }

    const open = typeof store.listMutableRecipients === "function"
      ? await store.listMutableRecipients({ tenantId, draftId })
      : [];
    const promoted = open.filter(row => row.state === "sending").map(row => ({
      licenseId: row.licenseId,
      state: "unconfirmed",
      leaseId: row.leaseId,
      conversationId: row.conversationId,
      errorCode: row.confirmationId ? (row.errorCode ?? "GROK_BROADCAST_SEND_UNCONFIRMED") : MASS_DELIVERY_UNCONFIRMED,
    }));
    if (promoted.length) await store.applyRecipientUpdates({ tenantId, draftId, updates: promoted });

    const bundle = await messagingBroadcast.massAudienceBundleForSession(session);
    const byLicense = massLeaseIndex(bundle.massRows);
    const mutable = typeof store.listMutableRecipients === "function"
      ? await store.listMutableRecipients({ tenantId, draftId })
      : [];
    const leaseUpdates = [];
    for (const row of mutable) {
      if (row.state === "sent") continue;
      const decision = classifyRecipientLease(row, byLicense);
      if (decision.action === "fail") {
        if (row.state !== "unconfirmed") leaseUpdates.push({ ...row, state: "failed", errorCode: decision.errorCode });
        continue;
      }
      if (row.leaseId !== decision.leaseId || row.conversationId !== decision.conversationId) {
        leaseUpdates.push({ ...row, leaseId: decision.leaseId, conversationId: decision.conversationId });
      }
    }
    if (leaseUpdates.length) await store.applyRecipientUpdates({ tenantId, draftId, updates: leaseUpdates });

    const conversations = await readMassConversations(request, session);
    const alreadyIds = deliveredConversationIds(conversations, current.body);
    const refreshed = await store.listMutableRecipients({ tenantId, draftId });
    const deliveredUpdates = refreshed.filter(row => row.state !== "sent" && row.conversationId && alreadyIds.has(row.conversationId))
      .map(row => ({ ...row, state: "sent", errorCode: null }));
    if (deliveredUpdates.length) await store.applyRecipientUpdates({ tenantId, draftId, updates: deliveredUpdates });

    const chunkSize = bulkChunkSize(current.bulkBatches);
    if (ownerApproval) await assertOwnerApproval(tenantId, ownerApproval);
    const claimed = await store.claimMassRecipients({ tenantId, draftId, limit: chunkSize });
    if (claimed.length === 0) {
      const finished = await finishDraft(tenantId, draftId, bulkFields({
        chunkSize,
        alreadyDelivered: deliveredUpdates.length,
        completedBatches: current.bulkBatches,
      }));
      return { ...finished, rateLimited: false, pacingUntil: now() };
    }

    const dispatchStart = now();
    const windowAt = new Date(dispatchStart + BULK_MIN_INTERVAL_MS).toISOString();
    if (confirmSend) await store.setDraftSendConfirmed({ tenantId, draftId, autoSend: true });
    await store.reserveBulkWindow({ tenantId, draftId, nextBulkAt: windowAt });

    let providerSentCount;
    try {
      const result = await postMassMessage({
        request,
        session,
        leaseIds: claimed.map(row => row.leaseId),
        body: current.body,
      });
      providerSentCount = result.sentCount;
    } catch (error) {
      if (error?.code === "SIGN_IN_REQUIRED" || error?.code === "GROK_BROADCAST_OWNER_APPROVAL_REQUIRED") throw error;
      if (isMassRateLimit(error)) {
        await store.releaseMassClaims({ tenantId, draftId, licenseIds: claimed.map(row => row.licenseId) });
        const backoffAt = new Date(now() + BULK_RATE_LIMIT_BACKOFF_MS).toISOString();
        await store.reserveBulkWindow({ tenantId, draftId, nextBulkAt: backoffAt });
        const finished = await finishDraft(tenantId, draftId, bulkFields({
          chunkSize,
          attempted: claimed.length,
          alreadyDelivered: deliveredUpdates.length,
          completedBatches: current.bulkBatches,
        }));
        return { ...finished, rateLimited: true, pacingUntil: Date.parse(backoffAt) };
      }
      if (isMassOptInRefusal(error)) {
        await store.releaseMassClaims({ tenantId, draftId, licenseIds: claimed.map(row => row.licenseId) });
        throw error;
      }
      await store.applyRecipientUpdates({
        tenantId,
        draftId,
        updates: claimed.map(row => ({ ...row, state: "unconfirmed", errorCode: MASS_DELIVERY_UNCONFIRMED })),
      });
      const finished = await finishDraft(tenantId, draftId, bulkFields({
        chunkSize,
        attempted: claimed.length,
        alreadyDelivered: deliveredUpdates.length,
        completedBatches: current.bulkBatches,
      }));
      return { ...finished, rateLimited: false, pacingUntil: Date.parse(windowAt) };
    }

    let verifiedIds;
    try {
      verifiedIds = deliveredConversationIds(await readMassConversations(request, session), current.body, dispatchStart);
    } catch {
      verifiedIds = new Set();
    }
    const verifiedRows = [];
    const uncertainRows = [];
    for (const row of claimed) {
      if (row.conversationId && verifiedIds.has(row.conversationId)) verifiedRows.push({ ...row, state: "sent", errorCode: null });
      else uncertainRows.push({ ...row, state: "unconfirmed", errorCode: MASS_DELIVERY_UNCONFIRMED });
    }
    if (verifiedRows.length || uncertainRows.length) {
      await store.applyRecipientUpdates({ tenantId, draftId, updates: [...verifiedRows, ...uncertainRows] });
    }
    for (const row of verifiedRows) {
      try { await onRecipientDispatched?.(session, { licenseId: row.licenseId }); } catch { /* delivery already recorded */ }
    }
    await store.recordBulkBatch({ tenantId, draftId, nextBulkAt: windowAt });
    const finished = await finishDraft(tenantId, draftId, bulkFields({
      chunkSize,
      attempted: claimed.length,
      providerSentCount,
      verified: verifiedRows.length,
      alreadyDelivered: deliveredUpdates.length,
      completedBatches: current.bulkBatches + 1,
    }));
    return { ...finished, rateLimited: false, pacingUntil: Date.parse(windowAt) };
  }

  async function sendDraft({ tenantId, draftId, confirm, ownerApproval, hmacAuthorized = false }) {
    if (hmacAuthorized !== true) await assertOwnerApproval(tenantId, ownerApproval);
    await assertOperational(tenantId, { ignorePause: hmacAuthorized === true });
    if (confirm !== true) throw new ProviderError("GROK_BROADCAST_CONFIRM_REQUIRED", 400);
    const draft = await store.getDraft({ tenantId, draftId });
    if (!draft) throw new ProviderError("GROK_BROADCAST_DRAFT_NOT_FOUND", 404);
    if (draft.state === "completed") return await store.status({ tenantId, draftId });
    if (draft.state !== "pending" && draft.state !== "sending") throw new ProviderError("GROK_BROADCAST_DRAFT_NOT_SENDABLE", 409);
    if (!lintGrokBroadcastBody(draft.body).ok) throw new ProviderError("GROK_BROADCAST_LINT_FAILED", 409);

    const session = await requireTenantSession(tenantId);
    authorizeAccount(session, "account.read");
    const { status, rateLimited, pacingUntil, bulk } = await sendMassBatch({
      tenantId,
      draftId,
      session,
      draft,
      confirmSend: !draft.sendConfirmed,
      ownerApproval: hmacAuthorized === true ? null : ownerApproval,
    });
    if (rateLimited) return { ...status, bulk, ...pacingFields(pacingUntil, now()) };
    return { ...status, bulk };
  }

  async function draftStatus({ tenantId, draftId, hmacAuthorized = false }) {
    await assertOperational(tenantId, { ignorePause: hmacAuthorized === true });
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
      await sendMassBatch({ tenantId, draftId, session, draft, confirmSend: false });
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

import { createHash, randomBytes } from "node:crypto";
import { ProviderError } from "./provider-http.mjs";
import {
  MESSAGING_BROADCAST_AUDIENCES,
  MESSAGING_BROADCAST_CONTRACT,
} from "./license-broadcast.mjs";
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

export const GROK_BROADCAST_AUDIENCE_CACHE_TTL_MS = 60_000;
export const GROK_OUTBOX_PREVIEW_LIMIT_PER_MINUTE = 15;

const BATCH_SIZE = MESSAGING_BROADCAST_CONTRACT.concurrency;
const MAX_RECIPIENTS = MESSAGING_BROADCAST_CONTRACT.maxRecipients;
const RATE_LIMIT_CODES = new Set(["MESSAGING_RATE_LIMITED", "MESSAGING_BROADCAST_RATE_LIMITED"]);
const RECONCILE_AFTER_MS = 5 * 60 * 1000;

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

function tenantContext(session, tenantSessions) {
  const tenantId = session.tenantId;
  const requireCurrentSession = async () => {
    if (typeof tenantSessions?.requireTenantSession !== "function") return session;
    const current = await tenantSessions.requireTenantSession(tenantId);
    if (current !== session) throw new ProviderError("PROVIDER_SESSION_UNAVAILABLE", 503);
    return current;
  };
  const assertCurrentSession = (_context, expected) => {
    if (expected !== session) throw new ProviderError("SIGN_IN_REQUIRED", 401);
    if (typeof tenantSessions?.assertCurrentTenantSession === "function") {
      return tenantSessions.assertCurrentTenantSession(tenantId, expected);
    }
    return undefined;
  };
  return {
    origin: session.origin,
    cookieHeader: "",
    sessions: {
      requireSession: requireCurrentSession,
      assertCurrentSession,
      confirmationSessionKey: (_context, expected) => {
        assertCurrentSession(null, expected);
        if (typeof tenantSessions?.tenantConfirmationSessionKey !== "function") {
          throw new ProviderError("MESSAGING_SESSION_BINDING_UNAVAILABLE", 503);
        }
        return tenantSessions.tenantConfirmationSessionKey(tenantId, expected);
      },
    },
  };
}

export function createGrokBroadcastAudienceCache({ ttlMs = GROK_BROADCAST_AUDIENCE_CACHE_TTL_MS, now = Date.now } = {}) {
  const entries = new Map();
  return {
    get(tenantId) {
      const row = entries.get(tenantId);
      if (!row || row.expiresAt <= now()) {
        if (row) entries.delete(tenantId);
        return null;
      }
      return row;
    },
    set(tenantId, snapshots) {
      entries.set(tenantId, {
        expiresAt: now() + ttlMs,
        byAudience: new Map(snapshots.map(snapshot => [snapshot.audienceId, snapshot])),
      });
    },
    clear() { entries.clear(); },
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
  messagingForTenantSession,
  requireTenantSession,
  tenantSessions = null,
  authorizeAccount,
  onRecipientDispatched,
  auditLog = null,
  config,
  audienceCache = createGrokBroadcastAudienceCache(),
  previewPacing = createGrokPreviewPacing(),
  now = Date.now,
} = {}) {
  if (!store || typeof store.insertDraft !== "function") throw new Error("GROK_BROADCAST_STORE_INVALID");
  if (!messagingBroadcast || typeof messagingBroadcast.audienceBundleForSession !== "function") throw new Error("GROK_BROADCAST_MESSAGING_INVALID");
  if (typeof messagingForTenantSession !== "function") throw new Error("GROK_BROADCAST_MESSAGING_INVALID");
  if (typeof requireTenantSession !== "function") throw new Error("GROK_BROADCAST_SESSION_INVALID");

  async function assertOperational(tenantId) {
    assertTenant(config, tenantId);
    if (!grokBroadcastAllowed(config, await getPreferences({ tenantId }))) throw new ProviderError("GROK_BROADCAST_DISABLED", 503);
  }

  async function loadAudienceBundle(session, tenantId) {
    const cached = audienceCache.get(tenantId);
    if (cached) return cached;
    const bundle = await messagingBroadcast.audienceBundleForSession(session);
    audienceCache.set(tenantId, bundle.snapshots);
    return audienceCache.get(tenantId);
  }

  async function snapshotForAudience(session, tenantId, audienceId) {
    if (!MESSAGING_BROADCAST_AUDIENCES.includes(audienceId)) throw new ProviderError("GROK_BROADCAST_AUDIENCE_INVALID", 400);
    const cached = await loadAudienceBundle(session, tenantId);
    const snapshot = cached.byAudience.get(audienceId);
    if (!snapshot) throw new ProviderError("GROK_BROADCAST_AUDIENCE_INVALID", 400);
    return snapshot;
  }

  async function listAudiences({ tenantId }) {
    await assertOperational(tenantId);
    const session = await requireTenantSession(tenantId);
    authorizeAccount(session, "account.read");
    await loadAudienceBundle(session, tenantId);
    const segments = MESSAGING_BROADCAST_AUDIENCES.map((audienceId) => {
      const snapshot = audienceCache.get(tenantId).byAudience.get(audienceId);
      return {
        audienceId: snapshot.audienceId,
        boundLeasedLicenses: snapshot.boundLeasedLicenses,
        eligibleRecipients: snapshot.eligibleRecipients,
        eligibleUlos: snapshot.eligibleUlos,
        maxRecipients: snapshot.maxRecipients,
        coverage: snapshot.coverage,
      };
    });
    return { segments, contract: { maxRecipients: MAX_RECIPIENTS, rateLimitPerMinute: MESSAGING_BROADCAST_CONTRACT.rateLimitPerMinute } };
  }

  async function resolveRecipients(session, tenantId, audienceId) {
    const snapshot = await snapshotForAudience(session, tenantId, audienceId);
    if (snapshot.partial) throw new ProviderError("MESSAGING_BROADCAST_PARTIAL_AUDIENCE", 409);
    return snapshot.recipients.slice(0, MAX_RECIPIENTS);
  }

  async function createDraft({ tenantId, audience, body }) {
    await assertOperational(tenantId);
    if (!MESSAGING_BROADCAST_AUDIENCES.includes(audience)) throw new ProviderError("GROK_BROADCAST_AUDIENCE_INVALID", 400);
    const polished = polishGrokBroadcastBody(body);
    const lint = lintGrokBroadcastBody(polished);
    const session = await requireTenantSession(tenantId);
    authorizeAccount(session, "account.read");
    const recipients = await resolveRecipients(session, tenantId, audience);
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

  async function sendDraft({ tenantId, draftId, confirm }) {
    await assertOperational(tenantId);
    if (confirm !== true) throw new ProviderError("GROK_BROADCAST_CONFIRM_REQUIRED", 400);
    const draft = await store.getDraft({ tenantId, draftId });
    if (!draft) throw new ProviderError("GROK_BROADCAST_DRAFT_NOT_FOUND", 404);
    if (draft.state === "completed") return await store.status({ tenantId, draftId });
    if (draft.state !== "pending" && draft.state !== "sending") throw new ProviderError("GROK_BROADCAST_DRAFT_NOT_SENDABLE", 409);
    if (!lintGrokBroadcastBody(draft.body).ok) throw new ProviderError("GROK_BROADCAST_LINT_FAILED", 409);

    const openingBudget = previewPacing.remaining(tenantId);
    if (openingBudget.remaining === 0) {
      const status = await store.status({ tenantId, draftId });
      return { ...status, ...pacingFields(openingBudget.until, now()) };
    }

    await store.setDraftState({ tenantId, draftId, state: "sending" });
    const session = await requireTenantSession(tenantId);
    authorizeAccount(session, "account.read");
    const ctx = tenantContext(session, tenantSessions);
    const messaging = messagingForTenantSession(session, ctx.sessions);
    const claimed = await store.claimPendingRecipients({ tenantId, draftId, limit: BATCH_SIZE });
    const recovering = claimed.length < BATCH_SIZE
      ? await store.listRecipientsForReconciliation({ tenantId, draftId, limit: BATCH_SIZE - claimed.length, staleBefore: now() - RECONCILE_AFTER_MS })
      : [];

    const work = [...claimed, ...recovering].slice(0, BATCH_SIZE);
    let rateLimited = false;
    let pacingUntil = openingBudget.until;
    const releaseUnstartedClaims = async (startIndex) => {
      for (const recipient of work.slice(startIndex)) {
        if (recipient.state === "sending" && !recipient.confirmationId) {
          await store.releaseRecipientClaim({ tenantId, draftId, licenseId: recipient.licenseId });
        }
      }
    };

    for (let index = 0; index < work.length; index += 1) {
      const recipient = work[index];
      const { licenseId } = recipient;
      let confirmationId = recipient.confirmationId;
      if (!confirmationId) {
        const budget = previewPacing.remaining(tenantId);
        pacingUntil = budget.until;
        if (budget.remaining === 0) {
          rateLimited = true;
          await releaseUnstartedClaims(index);
          break;
        }
        const reserved = previewPacing.reserve(tenantId, 1);
        if (reserved.allowed !== 1) {
          rateLimited = true;
          pacingUntil = reserved.until;
          await releaseUnstartedClaims(index);
          break;
        }
        try {
          const preview = await messaging.preview(ctx, { licenseId, page: 1, body: draft.body });
          if (typeof preview?.confirmationId !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(preview.confirmationId)) {
            throw new ProviderError("GROK_BROADCAST_PREVIEW_INVALID", 502);
          }
          confirmationId = await store.saveRecipientConfirmation({ tenantId, draftId, licenseId, confirmationId: preview.confirmationId });
          if (!confirmationId) throw new ProviderError("GROK_BROADCAST_CONFIRMATION_NOT_SAVED", 503);
        } catch (error) {
          const code = typeof error?.code === "string" ? error.code : "GROK_BROADCAST_PREVIEW_FAILED";
          if (RATE_LIMIT_CODES.has(code)) {
            await store.releaseRecipientClaim({ tenantId, draftId, licenseId });
            await releaseUnstartedClaims(index + 1);
            rateLimited = true;
            break;
          }
          await store.markRecipient({ tenantId, draftId, licenseId, state: "failed", errorCode: code });
          continue;
        }
      }

      let confirmed;
      try {
        confirmed = await messaging.confirm(ctx, { confirmationId });
      } catch (error) {
        const code = typeof error?.code === "string" ? error.code : "GROK_BROADCAST_SEND_FAILED";
        await store.markRecipient({ tenantId, draftId, licenseId, state: "unconfirmed", confirmationId, errorCode: code });
        continue;
      }
      if (confirmed?.state === "verified") {
        const marked = await store.markRecipient({ tenantId, draftId, licenseId, state: "sent", messageId: confirmed.messageId ?? null, confirmationId });
        if (marked) await onRecipientDispatched?.(session, { licenseId });
      } else {
        const code = typeof confirmed?.state === "string" && /^[A-Z0-9_]{1,80}$/.test(confirmed.state)
          ? confirmed.state : "GROK_BROADCAST_SEND_UNCONFIRMED";
        await store.markRecipient({ tenantId, draftId, licenseId, state: "unconfirmed", confirmationId, errorCode: code });
      }
    }

    const status = await store.status({ tenantId, draftId });
    if (status.pending === 0) {
      const terminal = status.failed > 0 && status.sent === 0 ? "failed" : "completed";
      await store.setDraftState({ tenantId, draftId, state: terminal });
      status.state = terminal;
      audit(auditLog, "grok_broadcast_send_completed", tenantId, { state: terminal, quantity: status.sent });
    } else {
      audit(auditLog, "grok_broadcast_send_progress", tenantId, { state: "sending", quantity: status.sent });
    }
    if (rateLimited || (status.pending > 0 && previewPacing.remaining(tenantId).remaining === 0)) {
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

  return Object.freeze({
    config,
    listAudiences,
    createDraft,
    sendDraft,
    draftStatus,
    grokBroadcastAllowed: (preferences) => grokBroadcastAllowed(config, preferences),
    audienceCache,
    previewPacing,
  });
}

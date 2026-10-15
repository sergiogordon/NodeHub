import { createHash, randomBytes } from "node:crypto";
import { ProviderError } from "./provider-http.mjs";
import {
  MESSAGING_BROADCAST_AUDIENCES,
  MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS,
  MESSAGING_BROADCAST_AUDIENCE_BOUND_COMMUNICATIONS_ENABLED,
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

const BATCH_SIZE = MESSAGING_BROADCAST_CONTRACT.concurrency;
const MAX_RECIPIENTS = MESSAGING_BROADCAST_CONTRACT.maxRecipients;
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
  now = Date.now,
} = {}) {
  if (!store || typeof store.insertDraft !== "function") throw new Error("GROK_BROADCAST_STORE_INVALID");
  if (!messagingBroadcast || typeof messagingBroadcast.communityAudienceForSession !== "function") throw new Error("GROK_BROADCAST_MESSAGING_INVALID");
  if (typeof messagingForTenantSession !== "function") throw new Error("GROK_BROADCAST_MESSAGING_INVALID");
  if (typeof requireTenantSession !== "function") throw new Error("GROK_BROADCAST_SESSION_INVALID");

  async function assertOperational(tenantId) {
    assertTenant(config, tenantId);
    if (!grokBroadcastAllowed(config, await getPreferences({ tenantId }))) throw new ProviderError("GROK_BROADCAST_DISABLED", 503);
  }

  async function audienceCounts(session, audienceId) {
    const ctx = tenantContext(session, tenantSessions);
    if (audienceId === MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS) {
      let eligible = 0;
      let cursor = null;
      let boundLeasedLicenses = 0;
      do {
        const page = await messagingBroadcast.communityAudienceForSession(session, cursor);
        if (!cursor) boundLeasedLicenses = page.total;
        eligible += page.recipients.length;
        cursor = page.nextCursor;
      } while (cursor);
      return { audienceId, boundLeasedLicenses, eligibleRecipients: eligible, maxRecipients: MAX_RECIPIENTS };
    }
    const result = await messagingBroadcast.audience(ctx, new URLSearchParams({ audience: audienceId }));
    return {
      audienceId,
      boundLeasedLicenses: result.data.audience.boundLeasedLicenses,
      eligibleRecipients: result.data.audience.eligibleLicenses,
      eligibleUlos: result.data.audience.eligibleUlos,
      maxRecipients: MAX_RECIPIENTS,
      coverage: result.data.coverage,
    };
  }

  async function listAudiences({ tenantId }) {
    await assertOperational(tenantId);
    const session = await requireTenantSession(tenantId);
    authorizeAccount(session, "account.read");
    const segments = [];
    for (const audienceId of MESSAGING_BROADCAST_AUDIENCES) {
      segments.push(await audienceCounts(session, audienceId));
    }
    return { segments, contract: { maxRecipients: MAX_RECIPIENTS, rateLimitPerMinute: MESSAGING_BROADCAST_CONTRACT.rateLimitPerMinute } };
  }

  async function resolveRecipients(session, audienceId) {
    if (audienceId === MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS) {
      const recipients = [];
      let cursor = null;
      do {
        const page = await messagingBroadcast.communityAudienceForSession(session, cursor);
        recipients.push(...page.recipients);
        cursor = page.nextCursor;
      } while (cursor && recipients.length < MAX_RECIPIENTS);
      return recipients.slice(0, MAX_RECIPIENTS);
    }
    const ctx = tenantContext(session, tenantSessions);
    const result = await messagingBroadcast.audience(ctx, new URLSearchParams({ audience: audienceId }));
    if (result.state === "partial") throw new ProviderError("MESSAGING_BROADCAST_PARTIAL_AUDIENCE", 409);
    return result.data.recipients.slice(0, MAX_RECIPIENTS);
  }

  async function createDraft({ tenantId, audience, body }) {
    await assertOperational(tenantId);
    if (!MESSAGING_BROADCAST_AUDIENCES.includes(audience)) throw new ProviderError("GROK_BROADCAST_AUDIENCE_INVALID", 400);
    const polished = polishGrokBroadcastBody(body);
    const lint = lintGrokBroadcastBody(polished);
    const session = await requireTenantSession(tenantId);
    authorizeAccount(session, "account.read");
    const recipients = await resolveRecipients(session, audience);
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

    await store.setDraftState({ tenantId, draftId, state: "sending" });
    const session = await requireTenantSession(tenantId);
    authorizeAccount(session, "account.read");
    const ctx = tenantContext(session, tenantSessions);
    const messaging = messagingForTenantSession(session, ctx.sessions);
    const claimed = await store.claimPendingRecipients({ tenantId, draftId, limit: BATCH_SIZE });
    const recovering = claimed.length < BATCH_SIZE
      ? await store.listRecipientsForReconciliation({ tenantId, draftId, limit: BATCH_SIZE - claimed.length, staleBefore: now() - RECONCILE_AFTER_MS })
      : [];

    for (const recipient of [...claimed, ...recovering].slice(0, BATCH_SIZE)) {
      const { licenseId } = recipient;
      let confirmationId = recipient.confirmationId;
      if (!confirmationId) {
        try {
          const preview = await messaging.preview(ctx, { licenseId, page: 1, body: draft.body });
          if (typeof preview?.confirmationId !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(preview.confirmationId)) throw new ProviderError("GROK_BROADCAST_PREVIEW_INVALID", 502);
          confirmationId = await store.saveRecipientConfirmation({ tenantId, draftId, licenseId, confirmationId: preview.confirmationId });
          if (!confirmationId) throw new ProviderError("GROK_BROADCAST_CONFIRMATION_NOT_SAVED", 503);
        } catch (error) {
          // Preview has no provider write. A failure here is safe to classify as
          // failed; a failure after confirm starts is handled as uncertain below.
          const code = typeof error?.code === "string" ? error.code : "GROK_BROADCAST_PREVIEW_FAILED";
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
        await store.markRecipient({ tenantId, draftId, licenseId, state: "sent", messageId: confirmed.messageId ?? null, confirmationId });
        await onRecipientDispatched?.(session, { licenseId });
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
  });
}

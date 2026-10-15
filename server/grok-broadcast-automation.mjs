import { randomBytes } from "node:crypto";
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

export function createGrokBroadcastAutomation({
  store,
  getPreferences,
  messagingBroadcast,
  messagingForTenantSession,
  requireTenantSession,
  authorizeAccount,
  onRecipientDispatched,
  auditLog = null,
  config,
  now = Date.now,
} = {}) {
  if (!store || typeof store.insertDraft !== "function") throw new Error("GROK_BROADCAST_STORE_INVALID");
  if (!messagingBroadcast || typeof messagingBroadcast.communityAudienceForSession !== "function") throw new Error("GROK_BROADCAST_MESSAGING_INVALID");
  if (typeof requireTenantSession !== "function") throw new Error("GROK_BROADCAST_SESSION_INVALID");

  async function assertOperational(tenantId) {
    assertTenant(config, tenantId);
    if (!grokBroadcastAllowed(config, await getPreferences({ tenantId }))) throw new ProviderError("GROK_BROADCAST_DISABLED", 503);
  }

  async function audienceCounts(session, audienceId) {
    const ctx = tenantContext(session);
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
    const ctx = tenantContext(session);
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
    const ctx = tenantContext(session);
    const messaging = messagingForTenantSession(session, ctx.sessions);
    const licenseIds = await store.listPendingRecipients({ tenantId, draftId, limit: BATCH_SIZE });

    for (const licenseId of licenseIds) {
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
        await store.markRecipient({ tenantId, draftId, licenseId, state: "failed", errorCode: code });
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

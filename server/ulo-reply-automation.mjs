import { createHash, randomBytes } from "node:crypto";
import { ProviderError } from "./provider-http.mjs";
import { dueCentralScheduleSlot } from "./reward-review.mjs";
import { polishUloReplyDraft } from "./ulo-reply-style.mjs";
import { extractUloReplyDraftBody } from "./ulo-reply-brain.mjs";

export const ULO_REPLY_PENDING_ROUTE = "/api/automation/ulo-reply/pending";
export const ULO_REPLY_DECIDE_ROUTE = "/api/automation/ulo-reply/decide";
export const ULO_REPLY_ROUTES = new Set([ULO_REPLY_PENDING_ROUTE, ULO_REPLY_DECIDE_ROUTE]);

const QUEUE_ID_BYTES = 32;

export function uloReplyGlobalConfig(env = {}) {
  return Object.freeze({
    masterEnabled: env.NODEHUB_ULO_REPLY_AUTOMATION === "1",
    killSwitch: env.NODEHUB_ULO_REPLY_KILL_SWITCH === "1",
    grokSecret: typeof env.NODEHUB_GROK_BOT_HMAC_SECRET === "string" && env.NODEHUB_GROK_BOT_HMAC_SECRET.length >= 32
      ? env.NODEHUB_GROK_BOT_HMAC_SECRET : null,
  });
}

export function uloReplyAutomationAllowed(config, preferences) {
  if (!config?.masterEnabled || config.killSwitch) return false;
  if (!preferences?.uloReplyEnabled || preferences?.uloReplyPaused) return false;
  return true;
}

function audit(auditLog, eventType, accountId, metadata) {
  try { auditLog?.record({ eventType, accountId, metadata }); } catch { /* never blocks */ }
}

function latestInboundMessage(conversation, ownerSubjectId) {
  const messages = conversation?.messages ?? [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.senderUserId && message.senderUserId !== ownerSubjectId) return message;
  }
  return null;
}

function tenantMessagingSessions(session) {
  const sessionHash = createHash("sha256").update(`ulo-reply:v1:${session.tenantId}:${session.subjectId}`).digest("hex");
  const origin = session.origin;
  return {
    origin,
    cookieHeader: "",
    sessions: {
      requireSession: async () => session,
      assertCurrentSession: (_context, expected) => {
        if (expected !== session) throw new ProviderError("SIGN_IN_REQUIRED", 401);
      },
      confirmationSessionKey: () => sessionHash,
    },
  };
}

export function createUloReplyAutomation({
  store,
  getPreferences,
  listPollTenants,
  liveData,
  prepareDraft,
  messagingForTenantSession,
  requireTenantSession,
  authorizeAccount,
  auditLog = null,
  config,
  now = Date.now,
} = {}) {
  if (!store || typeof store.insertQueue !== "function") throw new Error("ULO_REPLY_STORE_INVALID");
  if (typeof getPreferences !== "function" || typeof listPollTenants !== "function") throw new Error("ULO_REPLY_PREFERENCES_INVALID");
  if (!liveData || typeof liveData.readUnreadMessagingConversationPage !== "function") throw new Error("ULO_REPLY_LIVE_DATA_INVALID");
  if (typeof prepareDraft !== "function") throw new Error("ULO_REPLY_PREPARE_DRAFT_INVALID");
  if (typeof requireTenantSession !== "function") throw new Error("ULO_REPLY_SESSION_INVALID");

  const at = () => new Date(now()).toISOString();

  async function pollTenant(tenantId) {
    if (!uloReplyAutomationAllowed(config, await getPreferences({ tenantId }))) {
      audit(auditLog, "ulo_reply_poll_skipped", tenantId, { reason: "disabled" });
      return { state: "skipped", reason: "disabled" };
    }
    let session;
    try {
      session = await requireTenantSession(tenantId);
      authorizeAccount(session, "account.read");
    } catch (error) {
      const code = error?.code ?? "PROVIDER_SESSION_UNAVAILABLE";
      audit(auditLog, "ulo_reply_poll_skipped", tenantId, { reason: code });
      return { state: "skipped", reason: code };
    }

    audit(auditLog, "ulo_reply_poll_started", tenantId, { state: "running" });
    const cursor = await store.getCursor({ tenantId });
    let page;
    try {
      page = await liveData.readUnreadMessagingConversationPage(session, { afterId: cursor });
    } catch (error) {
      const code = error?.code ?? "ULO_REPLY_DISCOVERY_FAILED";
      audit(auditLog, "ulo_reply_poll_completed", tenantId, { state: "failed", reason: code });
      throw error;
    }

    let drafted = 0;
    let skipped = 0;
    for (const candidate of page.candidates ?? []) {
      if (!candidate.conversationId || !candidate.licenseId) { skipped += 1; continue; }
      let target;
      let conversation;
      try {
        target = await liveData.readOwnedMessagingTarget(session, { licenseId: candidate.licenseId, page: 1 });
        conversation = target.conversationId
          ? await liveData.readMessagingConversation(session, { ...target, subjectId: session.subjectId })
          : null;
      } catch {
        skipped += 1;
        audit(auditLog, "ulo_reply_message_skipped", tenantId, { reason: "context_unavailable" });
        continue;
      }
      const inbound = latestInboundMessage(conversation, session.subjectId);
      if (!inbound?.id) {
        skipped += 1;
        audit(auditLog, "ulo_reply_message_skipped", tenantId, { reason: "no_inbound" });
        continue;
      }
      if (await store.hasSeen({ tenantId, conversationId: candidate.conversationId, inboundMessageId: inbound.id })) {
        skipped += 1;
        audit(auditLog, "ulo_reply_message_skipped", tenantId, { reason: "duplicate" });
        continue;
      }
      const prepared = await prepareDraft({
        session,
        target,
        conversation,
        threadId: candidate.conversationId,
      });
      await store.markSeen({ tenantId, conversationId: candidate.conversationId, inboundMessageId: inbound.id });
      const draftBody = extractUloReplyDraftBody(prepared);
      if (!draftBody) {
        skipped += 1;
        audit(auditLog, "ulo_reply_message_skipped", tenantId, { reason: prepared?.decision?.route ?? "no_draft" });
        continue;
      }
      try {
        await store.insertQueue({
          tenantId,
          queueId: randomBytes(QUEUE_ID_BYTES).toString("base64url"),
          conversationId: candidate.conversationId,
          licenseId: candidate.licenseId,
          leaseId: target.leaseId,
          page: 1,
          inboundMessageId: inbound.id,
          inboundPreview: typeof inbound.body === "string" ? inbound.body.slice(0, 240) : null,
          draftBody,
          draftSummary: prepared.summary ?? null,
        });
        drafted += 1;
        audit(auditLog, "ulo_reply_draft_queued", tenantId, { state: "pending", quantity: 1 });
      } catch (error) {
        if (error?.code === "ULO_REPLY_QUEUE_DUPLICATE") {
          skipped += 1;
          audit(auditLog, "ulo_reply_message_skipped", tenantId, { reason: "duplicate" });
        } else throw error;
      }
    }

    await store.setCursor({ tenantId, messageCursor: page.nextCursor ?? null });
    audit(auditLog, "ulo_reply_poll_completed", tenantId, { state: "ok", quantity: drafted, reason: skipped ? "partial_skips" : null });
    return { state: "ok", drafted, skipped, nextCursor: page.nextCursor ?? null };
  }

  async function dispatchScheduledPoll({ scheduledTime = now() } = {}) {
    if (!config?.masterEnabled || config.killSwitch) return { state: "disabled", polled: 0 };
    const slot = dueCentralScheduleSlot(scheduledTime);
    if (!slot) return { state: "not_due", polled: 0 };
    const tenants = await listPollTenants();
    let polled = 0;
    for (const tenantId of tenants.slice(0, 32)) {
      await pollTenant(tenantId);
      polled += 1;
    }
    return { state: "dispatched", polled, slot };
  }

  async function listPendingPublic({ tenantId }) {
    if (!config?.grokSecret) throw new ProviderError("ULO_REPLY_GROK_AUTH_DISABLED", 503);
    const items = await store.listPending({ tenantId });
    return items.map(item => ({
      queueId: item.queueId,
      conversationId: item.conversationId,
      licenseId: item.licenseId,
      inboundMessageId: item.inboundMessageId,
      inboundPreview: item.inboundPreview,
      draftBody: item.draftBody,
      draftSummary: item.draftSummary,
      createdAt: item.createdAt,
    }));
  }

  async function decide({ tenantId, queueId, decision, body = null }) {
    if (!["approve", "reject", "edit"].includes(decision)) throw new ProviderError("ULO_REPLY_DECISION_INVALID", 400);
    const item = await store.getQueue({ tenantId, queueId });
    if (!item || item.state !== "pending") throw new ProviderError("ULO_REPLY_QUEUE_NOT_FOUND", 404);

    if (decision === "reject") {
      await store.updateQueue({ tenantId, queueId, patch: { state: "rejected", rejectReason: "operator_rejected" } });
      audit(auditLog, "ulo_reply_draft_rejected", tenantId, { state: "rejected" });
      return { state: "rejected", queueId };
    }

    const outboundRaw = decision === "edit" ? body : item.draftBody;
    if (typeof outboundRaw !== "string" || !outboundRaw.trim()) throw new ProviderError("ULO_REPLY_BODY_INVALID", 400);
    const outbound = polishUloReplyDraft(outboundRaw.trim());

    let session;
    try {
      session = await requireTenantSession(tenantId);
      authorizeAccount(session, "account.read");
    } catch (error) {
      audit(auditLog, "ulo_reply_send_failed", tenantId, { reason: error?.code ?? "session" });
      throw error;
    }

    const ctx = tenantMessagingSessions(session);
    const messaging = messagingForTenantSession(session, ctx.sessions);
    await store.updateQueue({ tenantId, queueId, patch: { state: "sending", draftBody: outbound.trim() } });
    audit(auditLog, "ulo_reply_draft_approved", tenantId, { state: "sending" });

    let preview;
    let confirmed;
    try {
      preview = await messaging.preview(ctx, { licenseId: item.licenseId, page: item.page, body: outbound.trim() });
      confirmed = await messaging.confirm(ctx, { confirmationId: preview.confirmationId });
    } catch (error) {
      if (error?.code === "MESSAGING_AUTHORIZATION_CHANGED" && error?.status === 409) {
        const current = await store.getQueue({ tenantId, queueId });
        if (current?.state === "sending" && (current.sentMessageId == null || current.sentMessageId === "")) {
          await store.updateQueue({ tenantId, queueId, patch: { state: "pending" } });
        }
        audit(auditLog, "ulo_reply_send_failed", tenantId, { reason: error.code });
      }
      throw error;
    }
    if (confirmed.state !== "verified") {
      await store.updateQueue({ tenantId, queueId, patch: { state: "failed", rejectReason: confirmed.state } });
      audit(auditLog, "ulo_reply_send_failed", tenantId, { reason: confirmed.state });
      return { state: confirmed.state, queueId };
    }
    await store.updateQueue({
      tenantId, queueId, patch: {
        state: "sent",
        sentMessageId: confirmed.messageId ?? null,
        previewConfirmationId: preview.confirmationId,
      },
    });
    audit(auditLog, "ulo_reply_send_verified", tenantId, { state: "sent" });
    return { state: "sent", queueId, messageId: confirmed.messageId ?? null };
  }

  return Object.freeze({
    config,
    pollTenant,
    dispatchScheduledPoll,
    listPendingPublic,
    decide,
    uloReplyAutomationAllowed: (preferences) => uloReplyAutomationAllowed(config, preferences),
  });
}


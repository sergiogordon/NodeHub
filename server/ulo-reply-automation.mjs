import { createHash, randomBytes } from "node:crypto";
import { ProviderError } from "./provider-http.mjs";
import { dueUloReplyPollSlot } from "./reward-review.mjs";
import { polishUloReplyDraft } from "./ulo-reply-style.mjs";
import { extractUloReplyDraftBody } from "./ulo-reply-brain.mjs";
import { createGrokPreviewPacing, GROK_OUTBOX_PREVIEW_LIMIT_PER_MINUTE } from "./grok-broadcast-automation.mjs";
import { assertMessagingEligible, messagingTargetScope, normalizeMessageBody } from "./license-messaging.mjs";
import { matchMessagingConversationQuery, parseComposeTarget } from "./ulo-reply-resolve.mjs";
import { broadcastBodyText, compactUloReplyRecentMessages, outboundAfterInbound, uloReplyThreadState, withoutBroadcastEchoes } from "./ulo-reply-thread.mjs";

export const ULO_REPLY_PENDING_ROUTE = "/api/automation/ulo-reply/pending";
export const ULO_REPLY_DECIDE_ROUTE = "/api/automation/ulo-reply/decide";
export const ULO_REPLY_COMPOSE_ROUTE = "/api/automation/ulo-reply/compose";
export const ULO_REPLY_RESOLVE_ROUTE = "/api/automation/ulo-reply/resolve";
export const ULO_REPLY_QUEUE_ROUTE = "/api/automation/ulo-reply/queue";
export const ULO_REPLY_REOPEN_ROUTE = "/api/automation/ulo-reply/reopen";
export const ULO_REPLY_ROUTES = new Set([
  ULO_REPLY_PENDING_ROUTE,
  ULO_REPLY_DECIDE_ROUTE,
  ULO_REPLY_COMPOSE_ROUTE,
  ULO_REPLY_RESOLVE_ROUTE,
  ULO_REPLY_QUEUE_ROUTE,
  ULO_REPLY_REOPEN_ROUTE,
]);
export const ULO_REPLY_SUPERSEDED_REASON = "superseded_by_outbound";
const QUEUE_ID = /^[A-Za-z0-9_-]{43}$/;
export const ULO_REPLY_QUEUE_ORIGIN_MANUAL_GROK = "manual_grok";
const ACCOUNT_ID = /^acct_[A-Za-z0-9_-]{32,64}$/;

const QUEUE_ID_BYTES = 32;
export const ULO_REPLY_POLL_PROCESS_LIMIT = 8;
// How many unread threads one poll may look at. Only threads sent to the AI for a
// new draft count toward ULO_REPLY_POLL_PROCESS_LIMIT, so threads that were already
// drafted and still sit unread no longer use up the limit and hide newer ones.
export const ULO_REPLY_POLL_SCAN_LIMIT = 32;
// The tenant's AI allowance is spent for now: the rest of the poll would only
// fail the same way, so it stops and the next poll tries again.
const ULO_REPLY_AI_STOP_CODES = new Set(["AI_RUN_MONTHLY_LIMIT_REACHED", "AI_RUN_PLATFORM_BUDGET_REACHED", "AI_RUN_ACCOUNT_SUSPENDED"]);
const SAFE_CODE = /^[A-Z0-9_:-]{1,96}$/;

export function uloReplyGlobalConfig(env = {}) {
  const allowedHmacTenantIds = typeof env.NODEHUB_ULO_REPLY_HMAC_TENANT_IDS === "string"
    ? [...new Set(env.NODEHUB_ULO_REPLY_HMAC_TENANT_IDS.split(",").map(value => value.trim()).filter(value => ACCOUNT_ID.test(value)))].slice(0, 32)
    : [];
  return Object.freeze({
    masterEnabled: env.NODEHUB_ULO_REPLY_AUTOMATION === "1",
    killSwitch: env.NODEHUB_ULO_REPLY_KILL_SWITCH === "1",
    grokSecret: typeof env.NODEHUB_GROK_BOT_HMAC_SECRET === "string" && env.NODEHUB_GROK_BOT_HMAC_SECRET.length >= 32
      ? env.NODEHUB_GROK_BOT_HMAC_SECRET : null,
    allowedHmacTenantIds: Object.freeze(allowedHmacTenantIds),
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

/** One opaque ID per approval attempt: random, carries no tenant, queue or message data. */
function newCorrelationId() {
  return `corr_${randomBytes(18).toString("base64url")}`;
}

function sendIdempotencyKey(tenantId, queueId) {
  return createHash("sha256").update(`ulo-reply-send:v1:${tenantId}:${queueId}`).digest("hex");
}

function queueItemPublicFields(item, { recentMessages = [] } = {}) {
  return {
    queueId: item.queueId,
    conversationId: item.conversationId,
    licenseId: item.licenseId,
    inboundMessageId: item.inboundMessageId,
    inboundPreview: item.inboundPreview,
    draftBody: item.draftBody,
    draftSummary: item.draftSummary,
    reason: item.rejectReason ?? null,
    origin: item.queueOrigin ?? null,
    createdAt: item.createdAt,
    recentMessages,
  };
}

function pendingConversationCacheKey(licenseId, conversationId) {
  return `${licenseId}\u0000${conversationId}`;
}

export function uloReplyQueuePayload(prepared) {
  const draftBody = extractUloReplyDraftBody(prepared);
  if (draftBody) {
    return {
      draftBody,
      draftSummary: prepared?.summary ?? null,
      rejectReason: null,
    };
  }
  const route = typeof prepared?.decision?.route === "string" ? prepared.decision.route : "no_draft";
  const summary = typeof prepared?.summary === "string" && prepared.summary.trim()
    ? prepared.summary.trim()
    : route;
  return {
    draftBody: null,
    draftSummary: summary,
    rejectReason: "needs_review",
  };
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
  listBroadcastBodies = null,
} = {}) {
  if (!store || typeof store.insertQueue !== "function") throw new Error("ULO_REPLY_STORE_INVALID");
  if (typeof getPreferences !== "function" || typeof listPollTenants !== "function") throw new Error("ULO_REPLY_PREFERENCES_INVALID");
  if (!liveData || typeof liveData.readUnreadMessagingConversationPage !== "function" || typeof liveData.readMessagingConversationDirectory !== "function") throw new Error("ULO_REPLY_LIVE_DATA_INVALID");
  if (typeof prepareDraft !== "function") throw new Error("ULO_REPLY_PREPARE_DRAFT_INVALID");
  if (typeof requireTenantSession !== "function") throw new Error("ULO_REPLY_SESSION_INVALID");

  const at = () => new Date(now()).toISOString();
  const composePacing = createGrokPreviewPacing({ limitPerMinute: GROK_OUTBOX_PREVIEW_LIMIT_PER_MINUTE, now });

  // Recent broadcast bodies for this tenant. If they cannot be read, every
  // operator message keeps counting as a reply, which never sends twice.
  async function broadcastTextsFor(tenantId) {
    if (typeof listBroadcastBodies !== "function") return new Set();
    try {
      const bodies = await listBroadcastBodies({ tenantId });
      return new Set((Array.isArray(bodies) ? bodies : []).map(broadcastBodyText).filter(Boolean));
    } catch {
      return new Set();
    }
  }

  async function requireAutomationSession(tenantId) {
    const session = await requireTenantSession(tenantId);
    authorizeAccount(session, "account.read");
    return session;
  }

  async function assertTenantAutomationAllowed(tenantId) {
    if (!uloReplyAutomationAllowed(config, await getPreferences({ tenantId }))) {
      throw new ProviderError("ULO_REPLY_DISABLED", 403);
    }
  }

  function assertHmacTenantAllowed(tenantId) {
    if (!config?.grokSecret) throw new ProviderError("ULO_REPLY_GROK_AUTH_DISABLED", 503);
    if (!config.allowedHmacTenantIds?.includes(tenantId)) throw new ProviderError("ULO_REPLY_TENANT_FORBIDDEN", 403);
  }

  async function assertOwnerApproval(tenantId, ownerApproval) {
    if (!ownerApproval || ownerApproval.tenantId !== tenantId || typeof ownerApproval.assertCurrent !== "function") {
      throw new ProviderError("ULO_REPLY_OWNER_APPROVAL_REQUIRED", 403);
    }
    await ownerApproval.assertCurrent();
  }

  async function bindMessagingTarget(session, { conversationId, licenseId }) {
    const target = await liveData.readOwnedMessagingTarget(session, { licenseId, conversationId: conversationId ?? undefined, page: 1 });
    if (!target?.leaseId || !target.licenseId) throw new ProviderError("ULO_REPLY_TARGET_INVALID", 400);
    if (conversationId && target.conversationId !== conversationId) throw new ProviderError("MESSAGING_CONVERSATION_MISMATCH", 502);
    assertMessagingEligible(target);
    return target;
  }

  async function loadBoundConversation(session, { licenseId, conversationId }) {
    const target = await liveData.readOwnedMessagingTarget(session, {
      licenseId,
      conversationId,
      page: 1,
    });
    if (!target?.leaseId || !target.licenseId) throw new ProviderError("ULO_REPLY_TARGET_INVALID", 400);
    if (conversationId && target.conversationId !== conversationId) throw new ProviderError("MESSAGING_CONVERSATION_MISMATCH", 502);
    const conversation = target.conversationId
      ? await liveData.readMessagingConversation(session, { ...target, subjectId: session.subjectId })
      : null;
    return { target, conversation };
  }

  async function closeSupersededPending(tenantId, session, broadcastTexts) {
    const pending = await store.listPending({ tenantId, limit: 100 });
    for (const item of pending) {
      try {
        const { conversation } = await loadBoundConversation(session, {
          licenseId: item.licenseId,
          conversationId: item.conversationId,
        });
        const messages = withoutBroadcastEchoes(conversation?.messages ?? [], session.subjectId, broadcastTexts);
        const outbound = outboundAfterInbound(messages, session.subjectId, item.inboundMessageId);
        if (!outbound) continue;
        await store.updateQueue({
          tenantId,
          queueId: item.queueId,
          patch: { state: "skipped", rejectReason: ULO_REPLY_SUPERSEDED_REASON },
        });
        audit(auditLog, "ulo_reply_message_skipped", tenantId, { reason: "superseded_by_outbound" });
      } catch {
        /* per-item reconciliation must not block the poll */
      }
    }
  }

  // The queued lease ended or its conversation now belongs to someone else. The
  // draft was written for that person, so it can never become sendable again.
  async function retireChangedTarget(tenantId, queueId) {
    await store.updateQueue({ tenantId, queueId, patch: { state: "skipped", rejectReason: "target_changed" } });
  }

  /** Refuses an answered or re-leased draft; returns the exact scope it may be sent to. */
  async function assertQueueStillAnswerable(tenantId, session, item) {
    const { target, conversation } = await loadBoundConversation(session, {
      licenseId: item.licenseId,
      conversationId: item.conversationId,
    });
    const broadcastTexts = await broadcastTextsFor(tenantId);
    const messages = withoutBroadcastEchoes(conversation?.messages ?? [], session.subjectId, broadcastTexts);
    const outbound = outboundAfterInbound(messages, session.subjectId, item.inboundMessageId);
    if (!outbound) {
      if (target.leaseId !== item.leaseId) {
        await retireChangedTarget(tenantId, item.queueId);
        audit(auditLog, "ulo_reply_send_failed", tenantId, { reason: "ULO_REPLY_TARGET_CHANGED" });
        throw new ProviderError("ULO_REPLY_TARGET_CHANGED", 409);
      }
      const scope = conversation ? messagingTargetScope(session, target, conversation) : null;
      if (!scope) throw new ProviderError("ULO_REPLY_TARGET_INVALID", 409);
      return scope;
    }
    await store.updateQueue({
      tenantId,
      queueId: item.queueId,
      patch: { state: "skipped", rejectReason: ULO_REPLY_SUPERSEDED_REASON },
    });
    audit(auditLog, "ulo_reply_send_failed", tenantId, { reason: "superseded_by_outbound" });
    throw new ProviderError("ULO_REPLY_SUPERSEDED", 409);
  }

  async function resolveComposeBinding(session, target) {
    if (target.conversationId) {
      const rows = await liveData.readMessagingConversationDirectory(session);
      const match = rows.find(row => row.id === target.conversationId && row.unoUserId === session.subjectId);
      if (!match) throw new ProviderError("ULO_REPLY_RESOLVE_NOT_FOUND", 404);
      return { conversationId: match.id, licenseId: match.licenseId };
    }
    if (target.licenseId) return { conversationId: null, licenseId: target.licenseId };
    const rows = await liveData.readMessagingConversationDirectory(session);
    const match = matchMessagingConversationQuery(target.licenseAlias, rows, { subjectId: session.subjectId });
    return { conversationId: match.conversationId, licenseId: match.licenseId };
  }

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
    const broadcastTexts = await broadcastTextsFor(tenantId);
    await closeSupersededPending(tenantId, session, broadcastTexts);
    let page;
    try {
      page = await liveData.readUnreadMessagingConversationPage(session);
    } catch (error) {
      const code = error?.code ?? "ULO_REPLY_DISCOVERY_FAILED";
      audit(auditLog, "ulo_reply_poll_completed", tenantId, { state: "failed", reason: code });
      throw error;
    }

    let drafted = 0;
    let skipped = 0;
    let attempts = 0;
    let stopReason = null;
    for (const candidate of (page.candidates ?? []).slice(0, ULO_REPLY_POLL_SCAN_LIMIT)) {
      if (attempts >= ULO_REPLY_POLL_PROCESS_LIMIT) break;
      if (!candidate.conversationId || !candidate.licenseId) { skipped += 1; continue; }
      let target;
      let conversation;
      try {
        ({ target, conversation } = await loadBoundConversation(session, {
          licenseId: candidate.licenseId,
          conversationId: candidate.conversationId,
        }));
        assertMessagingEligible(target);
      } catch (error) {
        skipped += 1;
        audit(auditLog, "ulo_reply_message_skipped", tenantId, { reason: error?.code ?? "context_unavailable", conversationId: candidate.conversationId });
        continue;
      }
      const thread = uloReplyThreadState(withoutBroadcastEchoes(conversation?.messages ?? [], session.subjectId, broadcastTexts), session.subjectId);
      if (thread.kind === "skip") {
        skipped += 1;
        audit(auditLog, "ulo_reply_message_skipped", tenantId, { reason: thread.reason ?? "no_inbound", conversationId: candidate.conversationId });
        continue;
      }
      const inbound = thread.inbound;
      if (await store.hasSeen({ tenantId, conversationId: candidate.conversationId, inboundMessageId: inbound.id })) {
        skipped += 1;
        audit(auditLog, "ulo_reply_message_skipped", tenantId, { reason: "duplicate", conversationId: candidate.conversationId });
        continue;
      }
      attempts += 1;
      let prepared;
      try {
        prepared = await prepareDraft({
          session,
          target,
          conversation,
          threadId: candidate.conversationId,
          unansweredMessageIds: thread.unansweredMessageIds,
          aiRunIdempotencyKey: `ulo-${createHash("sha256").update(`${tenantId}\u0000${candidate.conversationId}\u0000${inbound.id}`).digest("hex")}`,
        });
      } catch (error) {
        // One thread's failed draft must not end the poll for the others.
        const code = SAFE_CODE.test(error?.code ?? "") ? error.code : "ULO_REPLY_DRAFT_FAILED";
        skipped += 1;
        if (code === "AI_RUN_ALREADY_RESERVED") {
          // An earlier run already spent this message's AI receipt; it is not new work.
          attempts -= 1;
          audit(auditLog, "ulo_reply_message_skipped", tenantId, { reason: "duplicate", conversationId: candidate.conversationId });
          continue;
        }
        audit(auditLog, "ulo_reply_message_skipped", tenantId, { reason: code, conversationId: candidate.conversationId });
        if (ULO_REPLY_AI_STOP_CODES.has(code)) { stopReason = code; break; }
        continue;
      }
      const queuePayload = uloReplyQueuePayload(prepared);
      const inboundPreview = thread.inboundPreview;
      const queueId = randomBytes(QUEUE_ID_BYTES).toString("base64url");
      try {
        await store.insertQueue({
          tenantId,
          queueId,
          conversationId: candidate.conversationId,
          licenseId: candidate.licenseId,
          leaseId: target.leaseId,
          page: 1,
          inboundMessageId: inbound.id,
          inboundPreview,
          draftBody: queuePayload.draftBody,
          draftSummary: queuePayload.draftSummary,
          rejectReason: queuePayload.rejectReason,
          queueOrigin: "poll",
          sendIdempotencyKey: sendIdempotencyKey(tenantId, queueId),
        });
        await store.markSeen({ tenantId, conversationId: candidate.conversationId, inboundMessageId: inbound.id });
        drafted += 1;
        audit(auditLog, "ulo_reply_draft_queued", tenantId, { state: "pending", conversationId: candidate.conversationId });
      } catch (error) {
        if (error?.code === "ULO_REPLY_QUEUE_DUPLICATE") {
          skipped += 1;
          audit(auditLog, "ulo_reply_message_skipped", tenantId, { reason: "duplicate", conversationId: candidate.conversationId });
        } else throw error;
      }
    }

    audit(auditLog, "ulo_reply_poll_completed", tenantId, { state: "ok", quantity: drafted, reason: stopReason ?? (skipped ? "partial_skips" : null) });
    return { state: "ok", drafted, skipped, ...(stopReason ? { stopped: stopReason } : {}) };
  }

  async function dispatchScheduledPoll({ scheduledTime = now() } = {}) {
    if (!config?.masterEnabled || config.killSwitch) return { state: "disabled", polled: 0 };
    const slot = dueUloReplyPollSlot(scheduledTime);
    const tenants = await listPollTenants();
    let polled = 0;
    let failed = 0;
    for (const tenantId of tenants.slice(0, 32)) {
      // One tenant's failure (a provider outage, a database error) must not
      // skip every tenant after it in this slot.
      try { await pollTenant(tenantId); polled += 1; }
      catch (error) {
        failed += 1;
        console.error(JSON.stringify({ event: "ulo_reply_poll_tenant_failed", code: SAFE_CODE.test(error?.code ?? "") ? error.code : "ULO_REPLY_POLL_FAILED" }));
      }
    }
    return { state: "dispatched", polled, slot, ...(failed ? { failed } : {}) };
  }

  async function listPendingPublic({ tenantId }) {
    assertHmacTenantAllowed(tenantId);
    await assertTenantAutomationAllowed(tenantId);
    const items = await store.listPending({ tenantId });
    if (!items.length) return [];

    const session = await requireAutomationSession(tenantId);
    const recentByConversation = new Map();
    const bindings = [];
    const seen = new Set();
    for (const item of items) {
      const key = pendingConversationCacheKey(item.licenseId, item.conversationId);
      if (seen.has(key)) continue;
      seen.add(key);
      bindings.push({ key, licenseId: item.licenseId, conversationId: item.conversationId });
    }

    await Promise.all(bindings.map(async ({ key, licenseId, conversationId }) => {
      try {
        const { conversation } = await loadBoundConversation(session, { licenseId, conversationId });
        recentByConversation.set(
          key,
          compactUloReplyRecentMessages(conversation?.messages ?? [], session.subjectId),
        );
      } catch {
        recentByConversation.set(key, []);
      }
    }));

    return items.map((item) => {
      const key = pendingConversationCacheKey(item.licenseId, item.conversationId);
      const recentMessages = recentByConversation.get(key) ?? [];
      return queueItemPublicFields(item, { recentMessages });
    });
  }

  /** The signed-in owner's own queue, for a caller that already holds the owner's session. */
  async function listPendingForOwner({ tenantId, session }) {
    if (!session || session.tenantId !== tenantId) throw new ProviderError("ULO_REPLY_OWNER_APPROVAL_REQUIRED", 403);
    await assertTenantAutomationAllowed(tenantId);
    return (await store.listPending({ tenantId })).map(item => queueItemPublicFields(item));
  }

  async function queueState({ tenantId, queueId }) {
    return (await store.getQueue({ tenantId, queueId }))?.state ?? null;
  }

  function assertQueueId(queueId) {
    if (typeof queueId !== "string" || !QUEUE_ID.test(queueId)) throw new ProviderError("ULO_REPLY_QUEUE_INVALID", 400);
  }

  /** One queue row's status for a signed caller: no message bodies. */
  async function queueStatusPublic({ tenantId, queueId }) {
    assertHmacTenantAllowed(tenantId);
    assertQueueId(queueId);
    const item = await store.getQueue({ tenantId, queueId });
    if (!item) throw new ProviderError("ULO_REPLY_QUEUE_NOT_FOUND", 404);
    return { queueId: item.queueId, state: item.state, reason: item.rejectReason ?? null, updatedAt: item.updatedAt ?? null };
  }

  // A row closed as superseded_by_outbound goes back to pending, and nothing
  // else. A second call on a pending row is a no-op. /decide still rechecks the
  // thread before any send.
  async function reopenSupersededPublic({ tenantId, queueId }) {
    assertHmacTenantAllowed(tenantId);
    await assertTenantAutomationAllowed(tenantId);
    assertQueueId(queueId);
    const item = await store.getQueue({ tenantId, queueId });
    if (!item) throw new ProviderError("ULO_REPLY_QUEUE_NOT_FOUND", 404);
    if (item.state === "pending") return { queueId, state: "pending", reopened: false };
    if (item.state !== "skipped" || item.rejectReason !== ULO_REPLY_SUPERSEDED_REASON) {
      throw new ProviderError("ULO_REPLY_QUEUE_NOT_REOPENABLE", 409);
    }
    const updated = await store.reopenSuperseded({ tenantId, queueId });
    if (!updated || updated.state !== "pending") throw new ProviderError("ULO_REPLY_QUEUE_NOT_REOPENABLE", 409);
    audit(auditLog, "ulo_reply_queue_reopened", tenantId, { state: "pending", reason: ULO_REPLY_SUPERSEDED_REASON, conversationId: item.conversationId });
    return { queueId, state: "pending", reopened: true };
  }

  async function resolveConversationPublic({ tenantId, query }) {
    assertHmacTenantAllowed(tenantId);
    await assertTenantAutomationAllowed(tenantId);
    if (typeof query !== "string" || !query.trim()) throw new ProviderError("ULO_REPLY_RESOLVE_QUERY_INVALID", 400);
    const session = await requireAutomationSession(tenantId);
    const rows = await liveData.readMessagingConversationDirectory(session);
    const match = matchMessagingConversationQuery(query, rows, { subjectId: session.subjectId });
    audit(auditLog, "ulo_reply_resolve_completed", tenantId, { state: "ok", reason: match.conversationId });
    return match;
  }

  async function composeManualPublic({ tenantId, body }) {
    assertHmacTenantAllowed(tenantId);
    await assertTenantAutomationAllowed(tenantId);
    const pacing = composePacing.reserve(tenantId, 1);
    if (!pacing.allowed) throw new ProviderError("MESSAGING_RATE_LIMITED", 429);
    const targetSelector = parseComposeTarget(body);
    if (typeof body.body !== "string" || !body.body.trim()) throw new ProviderError("ULO_REPLY_BODY_INVALID", 400);
    const draftBody = polishUloReplyDraft(normalizeMessageBody(body.body));
    const session = await requireAutomationSession(tenantId);
    const binding = await resolveComposeBinding(session, targetSelector);
    const target = await bindMessagingTarget(session, binding);
    const conversationId = target.conversationId ?? binding.conversationId;
    if (!conversationId) throw new ProviderError("MESSAGING_CONVERSATION_REQUIRED", 409);
    const queueId = randomBytes(QUEUE_ID_BYTES).toString("base64url");
    await store.insertQueue({
      tenantId,
      queueId,
      conversationId,
      licenseId: target.licenseId,
      leaseId: target.leaseId,
      page: 1,
      inboundMessageId: `manual-grok:${queueId}`,
      inboundPreview: draftBody.slice(0, 240),
      draftBody,
      draftSummary: "manual_grok_compose",
      rejectReason: null,
      queueOrigin: ULO_REPLY_QUEUE_ORIGIN_MANUAL_GROK,
      sendIdempotencyKey: sendIdempotencyKey(tenantId, queueId),
    });
    audit(auditLog, "ulo_reply_manual_compose_queued", tenantId, { state: "pending", quantity: 1 });
    return { state: "pending", queueId, origin: ULO_REPLY_QUEUE_ORIGIN_MANUAL_GROK };
  }

  async function decide({ tenantId, queueId, decision, body = null, ownerApproval, hmacAuthorized = false, expected = null }) {
    if (hmacAuthorized === true) assertHmacTenantAllowed(tenantId);
    else await assertOwnerApproval(tenantId, ownerApproval);
    if (!["approve", "reject", "edit"].includes(decision)) throw new ProviderError("ULO_REPLY_DECISION_INVALID", 400);
    const item = await store.getQueue({ tenantId, queueId });
    if (!item || item.state !== "pending") throw new ProviderError("ULO_REPLY_QUEUE_NOT_FOUND", 404);

    if (decision === "reject") {
      await store.updateQueue({ tenantId, queueId, patch: { state: "rejected", rejectReason: "operator_rejected" } });
      audit(auditLog, "ulo_reply_draft_rejected", tenantId, { state: "rejected" });
      return { state: "rejected", queueId };
    }

    // The signed decision route is not a bypass for the same opt-in/kill
    // controls that govern polling and compose. Recheck at the send boundary,
    // then again after preview immediately before confirmation.
    await assertTenantAutomationAllowed(tenantId);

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

    const queuedScope = await assertQueueStillAnswerable(tenantId, session, item);

    const ctx = tenantMessagingSessions(session);
    const messaging = messagingForTenantSession(session, ctx.sessions);
    const idempotencyKey = item.sendIdempotencyKey ?? sendIdempotencyKey(tenantId, queueId);
    // Minted at approval and carried to the send's audit entries; the idempotency
    // key is a 64-hex digest the audit boundary rightly refuses to store.
    const correlationId = newCorrelationId();
    await store.updateQueue({
      tenantId,
      queueId,
      patch: { state: "sending", draftBody: outbound.trim(), sendIdempotencyKey: idempotencyKey },
    });
    audit(auditLog, "ulo_reply_draft_approved", tenantId, { state: "sending", correlationId });

    let preview;
    let confirmed;
    let safeToReturnToPending = true;
    let targetChanged = false;
    try {
      preview = await messaging.preview(ctx, { licenseId: item.licenseId, page: item.page, body: outbound.trim() });
      // Preview resolves the license's current lease. It must still be the lease,
      // conversation and person this draft was queued for, on every send path.
      if (preview.draftScope !== queuedScope) {
        targetChanged = typeof preview.draftScope === "string" && !!preview.draftScope;
        throw new ProviderError("ULO_REPLY_TARGET_CHANGED", 409);
      }
      // The caller showed the owner one conversation. A different lease, person
      // or latest message since then is not what they approved.
      if (expected && (preview.draftScope !== expected.draftScope || (preview.latestMessageId ?? null) !== expected.latestMessageId)) throw new ProviderError("ULO_REPLY_TARGET_CHANGED", 409);
      await assertTenantAutomationAllowed(tenantId);
      if (hmacAuthorized !== true) await assertOwnerApproval(tenantId, ownerApproval);
      safeToReturnToPending = false;
      confirmed = await messaging.confirm(ctx, { confirmationId: preview.confirmationId });
    } catch (error) {
      if (safeToReturnToPending || error?.code === "MESSAGING_AUTHORIZATION_CHANGED" && error?.status === 409) {
        const current = await store.getQueue({ tenantId, queueId });
        if (current?.state === "sending" && (current.sentMessageId == null || current.sentMessageId === "")) {
          if (targetChanged) await retireChangedTarget(tenantId, queueId);
          else await store.updateQueue({ tenantId, queueId, patch: { state: "pending" } });
        }
      }
      audit(auditLog, "ulo_reply_send_failed", tenantId, { reason: error?.code ?? "ULO_REPLY_SEND_FAILED", correlationId });
      throw error;
    }
    if (confirmed.state !== "verified") {
      await store.updateQueue({ tenantId, queueId, patch: { state: "failed", rejectReason: confirmed.state } });
      audit(auditLog, "ulo_reply_send_failed", tenantId, { reason: confirmed.state, correlationId });
      return { state: confirmed.state, queueId };
    }
    await store.updateQueue({
      tenantId, queueId, patch: {
        state: "sent",
        sentMessageId: confirmed.messageId ?? null,
        previewConfirmationId: preview.confirmationId,
      },
    });
    audit(auditLog, "ulo_reply_send_verified", tenantId, { state: "sent", correlationId });
    return { state: "sent", queueId, messageId: confirmed.messageId ?? null, idempotencyKey };
  }

  return Object.freeze({
    config,
    pollTenant,
    dispatchScheduledPoll,
    listPendingPublic,
    listPendingForOwner,
    queueState,
    queueStatusPublic,
    reopenSupersededPublic,
    resolveConversationPublic,
    composeManualPublic,
    decide,
    uloReplyAutomationAllowed: (preferences) => uloReplyAutomationAllowed(config, preferences),
  });
}


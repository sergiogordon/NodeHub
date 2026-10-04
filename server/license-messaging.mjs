import { randomBytes } from "node:crypto";
import { ProviderError } from "./provider-http.mjs";
import { normalizeMessagingConversation, assertMessagingSendResponse } from "./schemas.mjs";
import { supportConversationScope } from "./support-runs.mjs";

export const MESSAGING_READ_ROUTE = "/api/licenses/messaging";
export const MESSAGING_PREVIEW_ROUTE = "/api/licenses/messaging/send/preview";
export const MESSAGING_CONFIRM_ROUTE = "/api/licenses/messaging/send/confirm";
export const MESSAGING_ROUTES = new Set([MESSAGING_READ_ROUTE, MESSAGING_PREVIEW_ROUTE, MESSAGING_CONFIRM_ROUTE]);

// This is the exact provider command observed in the signed-in portal bundle.
// It is still a local-only opt-in because provider idempotency and production
// hosting acceptance have not been established.
export const MESSAGING_COMMAND_CONTRACT = Object.freeze({
  id: "messaging.send",
  path: "/functions/v1/messaging_send_message",
  method: "POST",
  maxLength: 5000,
  confirmationRequired: true,
  readbackRequired: true,
  liveAccepted: false,
});
// Provider idempotency for an ambiguous send is not yet accepted in source
// control. Until it is, no runtime flag may enable this write path.
export const MESSAGING_IDEMPOTENCY_ACCEPTED = false;

const TTL_MS = 120000;
const MAX_PREVIEWS = 256;
const MAX_PAGE = 5001;
const LICENSE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const CONFIRMATION_ID = /^[A-Za-z0-9_-]{43}$/;
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

function exact(body, keys) {
  if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== keys.length || keys.some((key) => !Object.hasOwn(body, key))) {
    throw new ProviderError("MESSAGING_REQUEST_INVALID", 400);
  }
}

function parseTarget(body, errorCode = "MESSAGING_TARGET_INVALID") {
  if (typeof body.licenseId !== "string" || !LICENSE_ID.test(body.licenseId) || !Number.isInteger(body.page) || body.page < 1 || body.page > MAX_PAGE) {
    throw new ProviderError(errorCode, 400);
  }
  return Object.freeze({ licenseId: body.licenseId, page: body.page });
}

export function parseMessagingQuery(params = new URLSearchParams()) {
  if (!(params instanceof URLSearchParams)) throw new ProviderError("MESSAGING_QUERY_INVALID", 400);
  for (const key of params.keys()) {
    if (!["licenseId", "page", "conversationId"].includes(key) || params.getAll(key).length !== 1) throw new ProviderError("MESSAGING_QUERY_INVALID", 400);
  }
  if (params.get("licenseId") === null || params.get("page") === null) throw new ProviderError("MESSAGING_QUERY_INVALID", 400);
  const target = parseTarget({ licenseId: params.get("licenseId"), page: Number(params.get("page")) }, "MESSAGING_QUERY_INVALID");
  const conversationId = params.get("conversationId");
  if (conversationId !== null && !LICENSE_ID.test(conversationId)) throw new ProviderError("MESSAGING_QUERY_INVALID", 400);
  return conversationId ? { ...target, conversationId } : target;
}

export function normalizeMessageBody(body) {
  if (typeof body !== "string") throw new ProviderError("MESSAGING_BODY_INVALID", 400);
  const normalized = body.trim();
  if (!normalized || normalized.length > MESSAGING_COMMAND_CONTRACT.maxLength || CONTROL_CHARACTERS.test(normalized)) {
    throw new ProviderError("MESSAGING_BODY_INVALID", 400);
  }
  return normalized;
}

function source(id, state = "ok") {
  return { id, state };
}

function envelope(data, sources, now) {
  return {
    version: 1,
    route: MESSAGING_READ_ROUTE,
    state: "ok",
    data: { ...data, source: "upstream", fetchedAt: new Date(now()).toISOString() },
    sources,
  };
}

function eligibilityFor(target) {
  const eligibility = target?.eligibility;
  if (!eligibility || typeof eligibility !== "object") throw new ProviderError("MESSAGING_ELIGIBILITY_UNAVAILABLE", 502);
  return eligibility;
}

function assertTargetShape(target, selection) {
  if (!target || target.licenseId !== selection.licenseId || typeof target.leaseId !== "string" || !target.leaseId) {
    throw new ProviderError("MESSAGING_TARGET_INVALID", 502);
  }
}

export function assertMessagingEligible(target) {
  const eligibility = eligibilityFor(target);
  if (target.conversation?.unoBlockedAt || target.conversation?.uloBlockedAt) throw new ProviderError("MESSAGING_BLOCKED", 409);
  if (eligibility.unoOptedIn === false) throw new ProviderError("MY_OPT_IN_REQUIRED", 409);
  if (eligibility.uloOptedIn === false) throw new ProviderError("THEIR_OPT_IN_REQUIRED", 409);
  if (eligibility.isEligible !== true) {
    const reason = typeof eligibility.reason === "string" && /^[A-Z0-9_]{1,80}$/.test(eligibility.reason) ? eligibility.reason : "MESSAGING_NOT_ELIGIBLE";
    throw new ProviderError(reason, 409);
  }
}

function normalizePublicConversation(target, conversation) {
  if (!conversation) return null;
  try {
    return normalizeMessagingConversation(conversation, { licenseId: target.licenseId, leaseId: target.leaseId, subjectId: target.subjectId });
  } catch (error) {
    const code = typeof error?.message === "string" && /^[A-Z0-9_]{1,80}$/.test(error.message) ? error.message : "MESSAGING_CONVERSATION_INVALID";
    throw new ProviderError(code, 502);
  }
}

export function messagingTargetScope(session, target, conversation) {
  const participantId = conversation?.conversation?.uloUserId ?? target.eligibility?.uloUserId;
  return typeof participantId === "string" && participantId
    ? supportConversationScope([session.tenantId ?? session.subjectId, session.subjectId, participantId, target.licenseId, target.leaseId, target.conversationId ?? "new"])
    : null;
}

function publicData(target, conversation, now, sendingEnabled = false, scope = null) {
  const eligibility = eligibilityFor(target);
  return envelope({
    licenseId: target.licenseId,
    sendingEnabled,
    conversationRef: target.conversationId ? scope : null,
    draftScope: scope,
    alias: target.alias ?? null,
    lease: { startAt: target.leaseStartAt ?? null, endAt: target.leaseEndAt ?? null },
    eligibility: {
      isEligible: eligibility.isEligible,
      reason: eligibility.reason,
      myOptedIn: eligibility.unoOptedIn,
      theirOptedIn: eligibility.uloOptedIn,
    },
    conversation: normalizePublicConversation(target, conversation),
  }, [
    source("licenses.ids"),
    source("licenses.list"),
    source("lease.id-by-license"),
    source("messaging.conversation-for-lease"),
    source("messaging.eligibility"),
    ...(conversation ? [source("messaging.conversation")] : []),
  ], now);
}

function belongsToConversation(message, conversationId) {
  return message && (message.conversationId === undefined || message.conversationId === null || message.conversationId === conversationId);
}

export function messageIds(conversation) {
  return new Set((conversation?.messages ?? []).map((message) => message.id));
}

export function sentMessageFromConversation(conversation, { body, beforeIds, responseMessage, subjectId }) {
  if (!conversation) return null;
  const messages = conversation.messages ?? [];
  if (responseMessage?.id) {
    const exactResponse = messages.find((message) => message.id === responseMessage.id);
    if (exactResponse && belongsToConversation(exactResponse, conversation.conversation?.id) && exactResponse.body === body && exactResponse.senderUserId === subjectId) return exactResponse;
  }
  return messages.find((message) => belongsToConversation(message, conversation.conversation?.id) && !beforeIds.has(message.id) && message.body === body && message.senderUserId === subjectId) ?? null;
}

export function createLicenseMessaging({ sessions, readOwnedMessagingTarget, readMessagingConversation, request, authorizeDraftDelivery, now = Date.now, liveAccepted = MESSAGING_COMMAND_CONTRACT.liveAccepted, idempotencyAccepted = MESSAGING_IDEMPOTENCY_ACCEPTED }) {
  const previews = new Map();
  const busy = new Set();
  const limits = new WeakMap();

  function limit(session) {
    const timestamp = now();
    for (const [id, value] of previews) if (value.expiresAt <= timestamp) previews.delete(id);
    const existing = limits.get(session);
    if (!existing || existing.until <= timestamp) limits.set(session, { count: 1, until: timestamp + 60000 });
    else if (++existing.count > 15) throw new ProviderError("MESSAGING_RATE_LIMITED", 429);
  }

  async function currentSession(context) {
    return sessions.requireSession(context);
  }

  async function owned(context, selection) {
    const session = await currentSession(context);
    const target = await readOwnedMessagingTarget(session, selection);
    assertTargetShape(target, selection);
    if (await sessions.requireSession(context) !== session) throw new ProviderError("SIGN_IN_REQUIRED", 401);
    return { session, target };
  }

  async function read(context, params) {
    const selection = parseMessagingQuery(params);
    const { session, target } = await owned(context, selection);
    const conversation = target.conversationId ? await readMessagingConversation(session, { ...target, subjectId: session.subjectId }) : null;
    const scope = messagingTargetScope(session, target, conversation);
    return publicData({ ...target, subjectId: session.subjectId }, conversation, now, liveAccepted === true && idempotencyAccepted === true, scope);
  }

  async function preview(context, body, { supportRunId = null } = {}) {
    const session = await currentSession(context);
    limit(session);
    exact(body, ["licenseId", "page", "body"]);
    const selection = parseTarget(body);
    const messageBody = normalizeMessageBody(body.body);
    const { target } = await owned(context, selection);
    assertMessagingEligible(target);
    const conversation = target.conversationId ? await readMessagingConversation(session, { ...target, subjectId: session.subjectId }) : null;
    const confirmationId = randomBytes(32).toString("base64url");
    if (previews.size >= MAX_PREVIEWS) throw new ProviderError("MESSAGING_CAPACITY", 429);
    const expiresAt = now() + TTL_MS;
    previews.set(confirmationId, {
      session,
      selection,
      licenseId: target.licenseId,
      leaseId: target.leaseId,
      conversationId: target.conversationId ?? null,
      beforeIds: messageIds(conversation),
      body: messageBody,
      supportRunId,
      expiresAt,
    });
    return {
      state: "preview",
      confirmationId,
      licenseId: target.licenseId,
      alias: target.alias ?? null,
      draftScope: messagingTargetScope(session, target, conversation),
      latestMessageId: conversation ? normalizeMessagingConversation(conversation, { licenseId: target.licenseId, leaseId: target.leaseId, subjectId: session.subjectId }).messages.at(-1)?.id ?? null : null,
      messageLength: messageBody.length,
      expiresAt: new Date(expiresAt).toISOString(),
      confirmationRequired: true,
      readbackRequired: true,
      // The preview must describe the complete write gate. A live transport
      // without an accepted provider idempotency contract is still preview-only;
      // advertising it as send-ready leaves the UI promising a confirm that the
      // server will refuse.
      liveAccepted: liveAccepted === true && idempotencyAccepted === true,
    };
  }

  async function confirm(context, body) {
    const session = await currentSession(context);
    if (liveAccepted !== true || idempotencyAccepted !== true) throw new ProviderError("LIVE_MESSAGING_NOT_ACCEPTED", 503);
    exact(body, ["confirmationId"]);
    if (typeof body.confirmationId !== "string" || !CONFIRMATION_ID.test(body.confirmationId)) throw new ProviderError("MESSAGING_CONFIRMATION_INVALID", 400);
    const previewValue = previews.get(body.confirmationId);
    if (!previewValue || previewValue.session !== session || previewValue.expiresAt <= now()) throw new ProviderError("MESSAGING_CONFIRMATION_INVALID", 409);
    previews.delete(body.confirmationId);
    if (busy.has(previewValue.licenseId)) throw new ProviderError("MESSAGING_IN_PROGRESS", 409);
    busy.add(previewValue.licenseId);
    try {
      const current = await owned(context, previewValue.selection);
      assertMessagingEligible(current.target);
      if (current.target.leaseId !== previewValue.leaseId || (current.target.conversationId ?? null) !== previewValue.conversationId) throw new ProviderError("MESSAGING_TARGET_CHANGED", 409);
      if (previewValue.supportRunId) {
        if (typeof authorizeDraftDelivery !== "function") throw new ProviderError("SUPPORT_RUN_DELIVERY_INVALID", 409);
        if (await currentSession(context) !== session) throw new ProviderError("SESSION_CHANGED", 401);
        if (typeof sessions.assertCurrentSession !== "function") throw new ProviderError("SESSION_VALIDATION_UNAVAILABLE", 503);
        // Refresh/authentication may await a provider. Consent must be read
        // after that wait, immediately before dispatch. The final session guard
        // is synchronous so it cannot reopen a revocation window afterwards.
        await authorizeDraftDelivery({ session, runId: previewValue.supportRunId, licenseId: previewValue.licenseId, body: previewValue.body });
        sessions.assertCurrentSession(context, session);
      }

      let responseMessage = null;
      let writeError = null;
      try {
        const response = await request(MESSAGING_COMMAND_CONTRACT.path, {
          method: MESSAGING_COMMAND_CONTRACT.method,
          accessToken: session.accessToken,
          body: { leaseId: current.target.leaseId, body: previewValue.body },
        });
        assertMessagingSendResponse(response);
        responseMessage = response.message;
        if (responseMessage.senderUserId !== session.subjectId || responseMessage.body !== previewValue.body) throw new ProviderError("MESSAGING_RESPONSE_SUBJECT_MISMATCH", 502);
      } catch (error) {
        writeError = error;
        // A network loss or an invalid success body may still follow a
        // committed provider write. Never retry; perform one readback.
        if (error instanceof ProviderError && (error.code === "MY_OPT_IN_REQUIRED" || error.code === "THEIR_OPT_IN_REQUIRED" || error.code === "MESSAGING_BLOCKED" || error.code === "MESSAGING_NOT_ELIGIBLE" || error.status === 401 || error.status === 429)) throw error;
      }

      try {
        const afterTarget = await readOwnedMessagingTarget(session, previewValue.selection);
        assertTargetShape(afterTarget, previewValue.selection);
        if (afterTarget.leaseId !== previewValue.leaseId) throw new ProviderError("MESSAGING_TARGET_CHANGED", 409);
        const afterConversation = afterTarget.conversationId ? await readMessagingConversation(session, { ...afterTarget, subjectId: session.subjectId }) : null;
        const sent = sentMessageFromConversation(afterConversation, { body: previewValue.body, beforeIds: previewValue.beforeIds, responseMessage, subjectId: session.subjectId });
        if (sent) return {
          state: "verified",
          licenseId: previewValue.licenseId,
          alias: afterTarget.alias ?? null,
          messageId: sent.id,
          sentAt: sent.sentAt,
          checkedAt: new Date(now()).toISOString(),
          ...(previewValue.supportRunId ? { supportRunId: previewValue.supportRunId, supportRunBody: previewValue.body } : {}),
        };
      } catch {
        // Deliberately avoid a false success when the readback cannot prove
        // the exact message and account subject.
      }
      if (writeError && writeError instanceof ProviderError && writeError.code === "MESSAGING_TARGET_CHANGED") throw writeError;
      return { state: "unconfirmed", licenseId: previewValue.licenseId };
    } finally {
      busy.delete(previewValue.licenseId);
    }
  }

  return { read, preview, confirm };
}

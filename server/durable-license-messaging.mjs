import { createHash, randomBytes } from "node:crypto";
import { ProviderError } from "./provider-http.mjs";
import { assertMessagingSendResponse, normalizeMessagingConversation } from "./schemas.mjs";
import { createLicenseMessaging, MESSAGING_COMMAND_CONTRACT, assertMessagingEligible, normalizeMessageBody, parseMessagingQuery, messageIds, sentMessageFromConversation, messagingTargetScope } from "./license-messaging.mjs";

export const HOSTED_MESSAGING_CONTRACT = Object.freeze({
  id: "messaging.reviewed-single-thread.v1", implemented: true,
  duplicateProtection: "durable-at-most-once-dispatch", providerIdempotency: false,
  confirmationRequired: true, readbackRequired: true,
});
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const failed = (code, status = 409) => new ProviderError(code, status);
export const messagingInputHash = record => digest((record?.messages ?? []).map(message => [message.id, message.senderUserId, message.sentAt, message.body]).sort((a, b) => a[0].localeCompare(b[0])));

/** Human-confirmed single-thread sends only. The provider has no observed
 * idempotency key, so a durable claim permits exactly one attempt, never retry.
 * Unknown outcomes stay blocked until exact owner-scoped readback proves them.
 */
export function createDurableLicenseMessaging(dependencies) {
  const { sessions, sessionProof, readOwnedMessagingTarget, readMessagingConversation, request, authorizeDraftDelivery, onContactClaim, beforeDispatch, outbox, now = Date.now } = dependencies;
  if (!outbox || typeof sessions?.confirmationSessionKey !== "function") throw failed("MESSAGING_STORAGE_UNAVAILABLE", 503);
  const reader = createLicenseMessaging({ ...dependencies, liveAccepted: false, idempotencyAccepted: false });
  const sessionKey = (context, session) => sessions.confirmationSessionKey(context, session);
  async function owned(context, selection) {
    const session = await sessions.requireSession(context);
    const target = await readOwnedMessagingTarget(session, selection);
    if (target?.licenseId !== selection.licenseId || typeof target.leaseId !== "string" || !target.leaseId) throw failed("MESSAGING_TARGET_INVALID", 502);
    if (await sessions.requireSession(context) !== session) throw failed("SIGN_IN_REQUIRED", 401);
    return { session, target };
  }
  async function conversation(session, target, { sendable = true } = {}) {
    const record = target.conversationId ? await readMessagingConversation(session, { ...target, subjectId: session.subjectId }) : null;
    if (record) {
      normalizeMessagingConversation(record, { licenseId: target.licenseId, leaseId: target.leaseId, subjectId: session.subjectId });
      const participant = record.conversation.uloUserId;
      const expected = [target.eligibility?.uloUserId, target.conversation?.uloUserId].filter(value => value != null);
      if (!expected.length || expected.some(value => value !== participant)) throw failed("MESSAGING_PARTICIPANT_MISMATCH", 502);
      if (sendable && (record.isArchived || record.conversation?.unoBlockedAt || record.conversation?.uloBlockedAt)) throw failed("MESSAGING_BLOCKED");
      if (sendable && record.myOptIn === false) throw failed("MY_OPT_IN_REQUIRED");
      if (sendable && record.theirOptIn === false) throw failed("THEIR_OPT_IN_REQUIRED");
    }
    return record;
  }
  const scope = messagingTargetScope;
  async function preview(context, body, { supportRunId = null } = {}) {
    if (!body || Object.keys(body).sort().join(",") !== "body,licenseId,page") throw failed("MESSAGING_REQUEST_INVALID", 400);
    // The existing read parser supplies the same exact, bounded target grammar.
    const selection = parseMessagingQuery(new URLSearchParams({ licenseId: body.licenseId, page: String(body.page) }));
    if (typeof body.licenseId !== "string" || !Number.isInteger(body.page)) throw failed("MESSAGING_TARGET_INVALID", 400);
    const messageBody = normalizeMessageBody(body.body);
    const { session, target } = await owned(context, selection);
    assertMessagingEligible(target);
    const record = await conversation(session, target);
    if (!target.conversationId || !record) throw failed("MESSAGING_CONVERSATION_REQUIRED");
    const confirmationId = randomBytes(32).toString("base64url");
    const expiresAt = now() + 120000;
    const value = { selection, licenseId: target.licenseId, leaseId: target.leaseId, conversationId: target.conversationId ?? null,
      scopeHash: scope(session, target, record), inputHash: messagingInputHash(record), beforeIds: [...messageIds(record)],
      body: messageBody, supportRunId, expiresAt };
    await outbox.put(confirmationId, session, sessionKey(context, session), value);
    sessions.assertCurrentSession(context, session);
    return { state: "preview", confirmationId, licenseId: target.licenseId, alias: target.alias ?? null,
      draftScope: value.scopeHash, latestMessageId: normalizeMessagingConversation(record, { licenseId: target.licenseId, leaseId: target.leaseId, subjectId: session.subjectId }).messages.at(-1)?.id ?? null,
      messageLength: messageBody.length, expiresAt: new Date(expiresAt).toISOString(), confirmationRequired: true, readbackRequired: true, liveAccepted: true };
  }
  async function readback(context, session, record, responseMessage = null) {
    const value = record.value;
    try {
      const current = await owned(context, value.selection);
      if (current.session !== session || current.target.leaseId !== value.leaseId || (current.target.conversationId ?? null) !== value.conversationId) throw failed("MESSAGING_TARGET_CHANGED");
      const after = await conversation(session, current.target, { sendable: false });
      if (scope(session, current.target, after) !== value.scopeHash) throw failed("MESSAGING_TARGET_CHANGED");
      if (after) normalizeMessagingConversation(after, { licenseId: value.licenseId, leaseId: value.leaseId, subjectId: session.subjectId });
      const sent = sentMessageFromConversation(after, { body: value.body, beforeIds: new Set(value.beforeIds), responseMessage, subjectId: session.subjectId });
      if (sent && !value.beforeIds.includes(sent.id) && Date.parse(sent.sentAt) >= record.row.created_at - 5000) {
        const result = { state: "verified", licenseId: value.licenseId, alias: current.target.alias ?? null, messageId: sent.id, sentAt: sent.sentAt,
          checkedAt: new Date(now()).toISOString(), ...(value.supportRunId ? { supportRunId: value.supportRunId, supportRunBody: value.body } : {}) };
        await outbox.transition(record, "verified", { ...value, result });
        sessions.assertCurrentSession(context, session);
        return result;
      }
    } catch (error) {
      if (error?.status === 401 || error?.code === "MESSAGING_CONFIRMATION_CHANGED") throw error;
      // A failed or malformed read is not delivery evidence. The durable claim
      // survives this error; no provider write can be repeated.
    }
    if (record.row.state === "dispatching") await outbox.transition(record, "unconfirmed");
    return { state: "unconfirmed", licenseId: value.licenseId };
  }
  async function confirm(context, body) {
    if (!body || Object.keys(body).join(",") !== "confirmationId" || !/^[A-Za-z0-9_-]{43}$/.test(body.confirmationId ?? "")) throw failed("MESSAGING_CONFIRMATION_INVALID", 400);
    const session = await sessions.requireSession(context);
    let record = await outbox.load(body.confirmationId, session, sessionKey(context, session));
    if (!record) throw failed("MESSAGING_CONFIRMATION_INVALID");
    if (record.row.state === "verified") return record.value.result;
    if (record.row.state === "unconfirmed") return readback(context, session, record);
    // A concurrent invocation or crashed isolate may own dispatch. Repeating a
    // confirmation only checks history, including after a lost browser reply.
    if (record.row.state === "dispatching") {
      if (record.row.updated_at > now() - 300000) return { state: "unconfirmed", licenseId: record.value.licenseId };
      return readback(context, session, record);
    }
    if (record.row.state !== "preview" || record.value.expiresAt <= now()) throw failed("MESSAGING_CONFIRMATION_INVALID");
    const value = record.value;
    const current = await owned(context, value.selection);
    if (current.session !== session) throw failed("SIGN_IN_REQUIRED", 401);
    assertMessagingEligible(current.target);
    const before = await conversation(session, current.target);
    if (scope(session, current.target, before) !== value.scopeHash) throw failed("MESSAGING_TARGET_CHANGED");
    if (messagingInputHash(before) !== value.inputHash) throw failed("MESSAGING_INPUT_CHANGED");
    record = await outbox.transition(record, "dispatching");
    try {
      let knowledgeGuard;
      if (await sessions.requireSession(context) !== session) throw failed("SIGN_IN_REQUIRED", 401);
      if (value.supportRunId) {
        if (typeof authorizeDraftDelivery !== "function") throw failed("SUPPORT_RUN_DELIVERY_INVALID");
        knowledgeGuard = (await authorizeDraftDelivery({ session, runId: value.supportRunId, licenseId: value.licenseId, body: value.body }))?.knowledgeGuard;
      }
      sessions.assertCurrentSession(context, session);
      // When community review is explicitly released, operator and support
      // sends share its recipient cooldown. Persist before any provider write;
      // an uncertain send therefore also suppresses proactive follow-ups.
      if (onContactClaim) await onContactClaim(session, current.target);
      // Internal community delivery uses this final guard after its durable
      // contact reservation. It is never supplied by a browser request.
      if (beforeDispatch) await beforeDispatch(session, current.target);
      // Knowledge may change while the shared contact reservation awaits D1.
      // Fence its checked revision after every asynchronous pre-send callback.
      if (sessionProof) await outbox.fenceDispatch(record, sessionProof(session), knowledgeGuard);
      else if (knowledgeGuard !== undefined) throw failed('MESSAGING_SESSION_BINDING_UNAVAILABLE',503);
      sessions.assertCurrentSession(context, session);
    } catch (error) {
      await outbox.transition(record, "rejected");
      throw error;
    }
    let responseMessage = null;
    try {
      const response = await request(MESSAGING_COMMAND_CONTRACT.path, { method: "POST", accessToken: session.accessToken, body: { leaseId: value.leaseId, body: value.body } });
      assertMessagingSendResponse(response);
      if (response.message.senderUserId === session.subjectId && response.message.body === value.body) responseMessage = response.message;
    } catch {
      // Even a non-success response can be a committed write. Exactly one
      // dispatch is allowed; readback, never a transport retry, decides success.
    }
    return readback(context, session, record, responseMessage);
  }
  /** What became of a confirmation. Reads only: a preview that was never dispatched stays undispatched. */
  async function outcome(context, confirmationId) {
    const session = await sessions.requireSession(context);
    const record = await outbox.load(confirmationId, session, sessionKey(context, session));
    if (!record) return { state: "unknown" };
    if (record.row.state === "verified") return record.value.result;
    if (record.row.state === "preview" || record.row.state === "rejected") return { state: "not_dispatched" };
    if (record.row.state === "dispatching" && record.row.updated_at > now() - 300000) return { state: "unconfirmed" };
    return readback(context, session, record);
  }
  async function read(context, params) {
    const result = await reader.read(context, params);
    try {
      await outbox.ready();
      const session = await sessions.requireSession(context);
      const pending = result.data.draftScope ? await outbox.unresolved(session, result.data.draftScope) : null;
      let unresolved = !!pending;
      if (pending && (pending.row.state === "unconfirmed" || pending.row.updated_at <= now() - 300000)) {
        unresolved = (await readback(context, session, pending)).state !== "verified";
      }
      // Persisted receipts also survive a lost reconciliation response. BFF
      // records model delivery before exposing this owner-scoped receipt.
      const verified = result.data.draftScope ? await outbox.latestVerified(session, result.data.draftScope) : null;
      if (verified) result.deliveryReceipt = { ...verified.value.result, body: verified.value.body };
      sessions.assertCurrentSession(context, session);
      result.data.sendingEnabled = !!result.data.conversationRef;
      result.data.deliveryUnconfirmed = unresolved;
    } catch (error) {
      if (error?.status === 401) throw error;
      result.data.sendingEnabled = false;
      // A storage fault must not hide an unresolved dispatch after reload.
      result.data.deliveryUnconfirmed = true;
    }
    return result;
  }
  return Object.freeze({ read, preview, confirm, outcome });
}

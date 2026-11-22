/**
 * The NodeHub agent's server side.
 *
 * Three callers, three kinds of proof:
 *   browser  the owner's session cookie and exact Origin (settings, approvals)
 *   gateway  the same cookie, in process, before a byte is forwarded to the agent
 *   service  the agent project's OIDC token plus a conversation this owner opened
 *
 * Isolation rule: the account always comes from a verified session or from a
 * conversation row bound to one, never from a field a model or client chose.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { ProviderError } from "../provider-http.mjs";
import { AGENT_ACTION_TTL_MS, AGENT_DAILY_TURNS, AGENT_DEFAULT_MODEL, AGENT_DEMO_PRINCIPAL, AGENT_MESSAGE_MAX, AGENT_MODELS, isAgentModel } from "./config.mjs";
import { AGENT_READS, boundedResult, clip, parseInput, take, untrusted, wellFormed } from "./reads.mjs";

const SESSION_ID = /^[A-Za-z0-9_-]{8,128}$/;
const ACTION_ID = /^[A-Za-z0-9_-]{32}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const CODE = /^[A-Z0-9_]{1,64}$/;
const OPEN_ACTIONS = 8;
const HOURLY_ACTIONS = 60;
const STALE_EXECUTION_MS = 120_000;
const REPEAT_WINDOW_MS = 6 * 3600_000;
const fail = (code, status = 400) => new ProviderError(code, status);
const sha256 = value => createHash("sha256").update(value).digest("hex");
export const actionDigest = ({ id, kind, accountId, subjectId, sessionId, payload }) => sha256(JSON.stringify([id, kind, accountId, subjectId, sessionId, payload.licenseId ?? null, payload.queueId ?? null, payload.decision ?? null, payload.body ?? null,
  ...(kind === "lease_revoke" ? [payload.reviewId, payload.count, payload.setDigest, payload.windowDays, payload.definition] : [])]));

/** What the owner is asked to approve. Built here, never by the model. */
export function actionSummary(action) {
  const { payload } = action;
  if (action.kind === "lease_revoke") return `End ${payload.count} inactive lease${payload.count === 1 ? "" : "s"}`;
  const to = payload.alias ? `“${clip(payload.alias, 60)}”` : "this license";
  if (action.kind === "queue_reply" && payload.decision === "reject") return `Reject the queued draft for ${to}`;
  return `Send to ${to}: ${clip(payload.body, 160)}`;
}

const MEANINGS = {
  prepared: "Waiting for the owner.", approved: "Approved, not yet carried out.",
  verified: "Delivered. NodeHub read the message back. Do not prepare or send it again.",
  failed: "Not sent.", rejected: "The owner did not approve it. Nothing was sent.",
  unconfirmed: "It may have been sent: NodeHub could not confirm delivery. Do not prepare or send it again. Tell the owner to check the conversation on the Messages page.",
  executing: "Still in progress. Do not prepare or send it again. Ask for its outcome in a moment.",
};

const LEASE_MEANINGS = {
  verified: "Finished. Every lease counted as ended was read back as ended.", failed: "Nothing was ended.", rejected: "The owner did not approve it. Nothing was ended.",
  unconfirmed: "At least one end could not be confirmed. It will not be sent again. Tell the owner to check those licenses on the Licenses page.",
};

export function createAgentService({
  config, store, contexts, sessions, authorizeAccount, assertTenantOwner, readRoute, messagingFor, uloReply = null, polishDraft = value => value,
  normalizeMessageBody, retrieveKnowledge = null, leases = null, verifyService, auditLog, origin, demoEnabled = false, now = () => Date.now(),
}) {
  const day = () => new Date(now()).toISOString().slice(0, 10);
  const audit = (eventType, accountId, metadata) => auditLog?.record({ eventType, accountId: accountId === AGENT_DEMO_PRINCIPAL.accountId ? null : accountId, metadata });
  const allowed = accountId => config.enabled && Boolean(store) && (config.tenants.has(accountId) || demoEnabled && accountId === AGENT_DEMO_PRINCIPAL.accountId);
  const requireEnabled = () => { if (!config.enabled || !store) throw fail("AGENT_UNAVAILABLE", 404); };
  const requireWrites = () => { if (!config.writes) throw fail("AGENT_WRITES_DISABLED", 503); };

  // --- Owner (browser and gateway) -----------------------------------------
  async function ownerFromContext(context, { demo = false } = {}) {
    requireEnabled();
    if (demo && demoEnabled) return { ...AGENT_DEMO_PRINCIPAL, assertCurrent: () => {} };
    const session = await sessions.requireSession(context);
    // Not on the list, not the owner, or no tenant: one answer for all of them.
    if (!allowed(session.tenantId)) throw fail("AGENT_UNAVAILABLE", 404);
    try { authorizeAccount(session, "account.read"); assertTenantOwner(session); }
    catch { throw fail("AGENT_UNAVAILABLE", 404); }
    return { accountId: session.tenantId, subjectId: session.subjectId, assertCurrent: () => { sessions.assertCurrentSession(context, session); assertTenantOwner(session); } };
  }

  async function status(context, options) {
    let owner;
    try { owner = await ownerFromContext(context, options); }
    catch (error) {
      if ([401, 404].includes(error?.status)) return { available: false };
      throw error;
    }
    const [usage, model, waiting] = await Promise.all([store.usage({ accountId: owner.accountId, day: day() }), store.getModel(owner), store.countOpenActions(scopeOf(owner))]);
    return {
      available: true,
      // Changes with the owner, reveals nothing about them. The panel remounts on it.
      ownerKey: sha256(`agent-owner:${owner.accountId}:${owner.subjectId}`).slice(0, 24),
      writes: config.writes,
      leaseReview: Boolean(leases) && config.leaseReview, leaseRevoke: Boolean(leases) && config.leaseReview && config.leaseRevoke && config.writes,
      waiting,
      model: isAgentModel(model) ? model : AGENT_DEFAULT_MODEL,
      models: AGENT_MODELS,
      limits: { turnsToday: usage.turnsToday, dailyTurns: AGENT_DAILY_TURNS, monthUsd: Math.round(usage.monthCostMicros / 10000) / 100, monthlyUsd: config.monthlyUsd },
    };
  }

  async function setModel(context, body, options) {
    const owner = await ownerFromContext(context, options);
    if (!body || Object.keys(body).join(",") !== "model" || !isAgentModel(body.model)) throw fail("AGENT_MODEL_INVALID");
    await store.setModel({ accountId: owner.accountId, model: body.model });
    return { model: body.model };
  }

  async function conversations(context, options) {
    const owner = await ownerFromContext(context, options);
    return { conversations: await store.listConversations({ ...scopeOf(owner), limit: 20 }) };
  }

  async function getAction(context, id, options) {
    const owner = await ownerFromContext(context, options);
    return withLeases(owner, await requireAction(owner, id));
  }
  /** A lease action's card also carries its list's progress, read fresh. */
  async function withLeases(owner, action) {
    return action.kind === "lease_revoke" && leases ? { ...actionCard(action), leases: await leases.batchCard(owner, action) } : actionCard(action);
  }
  async function requireLeaseAction(context, id, options) {
    const owner = await ownerFromContext(context, options);
    const action = await requireAction(owner, id);
    if (action.kind !== "lease_revoke" || !leases) throw fail("AGENT_ACTION_NOT_FOUND", 404);
    return { owner, action };
  }
  const requireLeases = () => { if (!leases || !config.leaseReview) throw fail("AGENT_LEASE_REVIEW_UNAVAILABLE", 404); };
  async function leaseReview(context, id, options) { const owner = await ownerFromContext(context, options); requireLeases(); return leases.reviewCard(owner, id); }
  async function leaseReviewItems(context, id, after, options) { const owner = await ownerFromContext(context, options); requireLeases(); return leases.reviewItems(owner, id, after); }
  async function leaseRevokeList(context, id, after, options) { const { owner, action } = await requireLeaseAction(context, id, options); return leases.batchList(owner, action, after); }
  async function leaseRevokeStop(context, id, body, options) {
    const { owner, action } = await requireLeaseAction(context, id, options);
    if (!body || Object.keys(body).length) throw fail("AGENT_DECISION_INVALID");
    owner.assertCurrent();
    // Stopping is always allowed, including while the revoke switch is off.
    const batch = await leases.stop(owner, action);
    // Nothing is running it and nothing is in doubt, so it is over. Otherwise the runner settles it.
    if (batch && action.state === "executing" && await leases.idle(owner, action)) await settleLeases(owner, action, batch);
    audit("agent_action_decided", owner.accountId, { action: action.kind, state: "stopped" });
    return withLeases(owner, await requireAction(owner, id));
  }

  async function decideAction(context, id, body, options) {
    const owner = await ownerFromContext(context, options);
    requireWrites();
    const keys = body && typeof body === "object" ? Object.keys(body).filter(key => key !== "acknowledgement").sort().join(",") : "";
    if (keys !== "decision,digest" || "acknowledgement" in body && typeof body.acknowledgement !== "string" || !["approve", "reject"].includes(body.decision) || !DIGEST.test(body.digest ?? "")) throw fail("AGENT_DECISION_INVALID");
    const action = await requireAction(owner, id);
    if (action.digest !== body.digest) throw fail("AGENT_ACTION_CHANGED", 409);
    if (action.kind === "lease_revoke" && body.decision === "approve") {
      if (!leases || !config.leaseRevoke) throw fail("AGENT_LEASE_REVOKE_DISABLED", 503);
      // The exact phrase, with this list's count, typed by the owner; and the list still the one shown.
      leases.assertPhrase(action, body.acknowledgement);
      await leases.assertList(action);
    } else if ("acknowledgement" in body) throw fail("AGENT_DECISION_INVALID");
    const target = body.decision === "approve" ? "approved" : "rejected";
    // A repeated click is answered with the state it already produced.
    if (action.state === target) return withLeases(owner, action);
    if (action.state !== "prepared") throw fail("AGENT_ACTION_ALREADY_DECIDED", 409);
    if (action.expiresAt <= now()) throw fail("AGENT_ACTION_EXPIRED", 409);
    owner.assertCurrent();
    const next = await store.transitionAction(action, { ...scopeOf(owner), state: target });
    if (!next) throw fail("AGENT_ACTION_ALREADY_DECIDED", 409);
    audit("agent_action_decided", owner.accountId, { action: action.kind, state: target });
    return withLeases(owner, next);
  }

  const scopeOf = owner => ({ accountId: owner.accountId, subjectId: owner.subjectId });
  async function requireAction(owner, id) {
    if (!ACTION_ID.test(id ?? "")) throw fail("AGENT_ACTION_NOT_FOUND", 404);
    const action = await store.getAction({ id, ...scopeOf(owner) });
    if (!action) throw fail("AGENT_ACTION_NOT_FOUND", 404);
    return action;
  }
  function actionCard(action) {
    const { payload } = action;
    const expired = ["prepared", "approved"].includes(action.state) && action.expiresAt <= now();
    return {
      id: action.id, kind: action.kind, state: expired ? "expired" : action.state, digest: action.digest, summary: actionSummary(action),
      recipient: payload.alias ?? null, licenseId: payload.licenseId ?? null, decision: payload.decision ?? null, body: payload.body ?? null,
      replyingTo: payload.replyingTo ?? null, expiresAt: new Date(action.expiresAt).toISOString(), reason: payload.reason ?? null,
    };
  }

  // --- Gateway ---------------------------------------------------------------
  /** Decides whether one browser request may reach the agent, and as whom. */
  async function authorizeGateway(context, { operation, sessionId = null, countsTurn = false, spends = false }, options) {
    const owner = await ownerFromContext(context, options);
    if (sessionId !== null) {
      if (!SESSION_ID.test(sessionId) || !await store.getConversation({ sessionId, ...scopeOf(owner) })) throw fail("AGENT_SESSION_NOT_FOUND", 404);
    } else if (operation !== "create") throw fail("AGENT_SESSION_NOT_FOUND", 404);
    if (spends || countsTurn) {
      const usage = await store.usage({ accountId: owner.accountId, day: day() });
      if (usage.monthCostMicros >= config.monthlyUsd * 1_000_000) throw fail("AGENT_MONTHLY_LIMIT", 429);
    }
    if (countsTurn) {
      if (!await store.takeTurn({ accountId: owner.accountId, day: day(), limit: AGENT_DAILY_TURNS })) throw fail("AGENT_DAILY_LIMIT", 429);
      if (sessionId !== null) await store.touchConversation({ sessionId, ...scopeOf(owner) });
    }
    return scopeOf(owner);
  }
  async function bindConversation(principal, { sessionId, title }) {
    if (!allowed(principal.accountId) || !SESSION_ID.test(sessionId ?? "")) throw fail("AGENT_SESSION_NOT_FOUND", 404);
    await store.bindConversation({ sessionId, accountId: principal.accountId, subjectId: principal.subjectId, title: clip(String(title ?? "").replace(/\s+/g, " ").trim() || "New conversation", 80) });
    audit("agent_session_started", principal.accountId, { state: "open" });
  }
  async function archiveConversation(principal, sessionId) {
    return store.archiveConversation({ sessionId, accountId: principal.accountId, subjectId: principal.subjectId });
  }

  // --- Agent service ---------------------------------------------------------
  /** Proves the caller is the agent project and the conversation belongs to the named owner. No upstream session. */
  async function serviceScope(authorization, body, { includeEnded = false } = {}) {
    requireEnabled();
    if (demoEnabled && config.devToken) {
      const given = Buffer.from(authorization ?? ""), expected = Buffer.from(`Bearer ${config.devToken}`);
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw fail("AGENT_SERVICE_UNAUTHORIZED", 401);
    } else await verifyService(authorization);
    const { accountId, subjectId, sessionId } = body ?? {};
    if (typeof accountId !== "string" || typeof subjectId !== "string" || !subjectId || subjectId.length > 200 || !SESSION_ID.test(sessionId ?? "") || !allowed(accountId)) throw fail("AGENT_SESSION_NOT_FOUND", 404);
    // The agent names an owner; only a conversation that owner opened in the
    // browser makes it true. A conversation of another owner is "not found".
    if (!await store.getConversation({ sessionId, accountId, subjectId, includeEnded })) throw fail("AGENT_SESSION_NOT_FOUND", 404);
    return { accountId, subjectId, sessionId };
  }
  async function servicePrincipal(authorization, body, waitUntil) {
    const principal = { ...await serviceScope(authorization, body), waitUntil };
    const { accountId, subjectId } = principal;
    if (demoEnabled && accountId === AGENT_DEMO_PRINCIPAL.accountId) return { ...principal, session: null, context: contexts.create({ accountId, subjectId, origin }) };
    const session = await sessions.requireTenantSession(accountId);
    if (session.tenantId !== accountId || session.subjectId !== subjectId) throw fail("AGENT_OWNER_MISMATCH", 403);
    authorizeAccount(session, "account.read");
    assertTenantOwner(session);
    return { ...principal, session, context: contexts.create({ accountId, subjectId, origin }) };
  }

  async function read(principal, tool, input) {
    const definition = AGENT_READS[tool];
    const parsed = parseInput(definition.fields, input);
    const { status: httpStatus, body } = await readRoute(definition.path(parsed), principal.context, principal.waitUntil);
    if (httpStatus !== 200 || !body || body.data == null) {
      const code = body?.error?.code ?? body?.reason;
      throw fail(typeof code === "string" && CODE.test(code) ? code : "AGENT_READ_UNAVAILABLE", httpStatus >= 400 ? httpStatus : 503);
    }
    const data = boundedResult(definition.project(body.data, parsed));
    return { state: body.state === "ok" ? "complete" : "partial", asOf: body.data.fetchedAt ?? new Date(now()).toISOString(), data };
  }

  async function searchKnowledge(principal, input) {
    const { query } = parseInput({ query: take.text(300) }, input);
    if (!retrieveKnowledge || !principal.session) return { policies: [] };
    const policies = await retrieveKnowledge(principal.session, query);
    return { policies: policies.slice(0, 6).map(policy => ({ title: clip(String(policy.title ?? policy.policyId ?? "Policy"), 120), text: clip(String(policy.content ?? ""), 1200) })) };
  }

  async function listQueue(principal, input) {
    parseInput({}, input);
    if (!uloReply || !principal.session) return { drafts: [] };
    const items = await uloReply.listPendingForOwner({ tenantId: principal.accountId, session: principal.session });
    return { drafts: items.slice(0, 15).map(item => ({ queueId: item.queueId, licenseId: item.licenseId, createdAt: item.createdAt, inbound: item.origin === null ? untrusted(item.inboundPreview, 400) : null, writtenByOwner: item.origin !== null, draft: item.draftBody, note: item.reason ?? item.draftSummary ?? null })) };
  }

  async function prepare(principal, kind, payload) {
    requireWrites();
    if (payload.body) {
      // A lost answer must not turn into a second, identical message.
      const sent = await store.listSentActions({ ...scopeOf(principal), since: now() - REPEAT_WINDOW_MS });
      if (sent.some(action => action.payload.licenseId === payload.licenseId && action.payload.body === payload.body)) throw fail("AGENT_ACTION_REPEATED", 409);
    }
    const id = randomBytes(24).toString("base64url");
    const digest = actionDigest({ id, kind, accountId: principal.accountId, subjectId: principal.subjectId, sessionId: principal.sessionId, payload });
    const action = await store.insertAction({ id, accountId: principal.accountId, subjectId: principal.subjectId, sessionId: principal.sessionId, kind, digest, payload, expiresAt: now() + AGENT_ACTION_TTL_MS, openLimit: OPEN_ACTIONS, hourlyLimit: HOURLY_ACTIONS });
    audit("agent_action_prepared", principal.accountId, { action: kind, state: "prepared" });
    return { actionId: id, digest, shows: actionSummary(action), expiresAt: new Date(action.expiresAt).toISOString(), next: "The owner cannot see this yet. Call send_prepared_action now with exactly this actionId and digest; it shows them the approval card. Nothing happens until they approve." };
  }

  async function prepareReply(principal, input) {
    requireWrites();
    const { licenseId, page, body } = parseInput({ licenseId: take.id, page: take.int(1, 5001, 1), body: take.text(AGENT_MESSAGE_MAX) }, input);
    const text = normalizeMessageBody(body);
    const messaging = messagingFor(principal);
    const { data } = await messaging.read(principal.context, new URLSearchParams({ licenseId, page: String(page) }));
    if (!data.conversationRef || !data.draftScope) throw fail("MESSAGING_CONVERSATION_REQUIRED", 409);
    if (!data.eligibility?.isEligible) throw fail("MESSAGING_NOT_ELIGIBLE", 409);
    if (data.deliveryUnconfirmed) throw fail("MESSAGING_DELIVERY_UNCONFIRMED", 409);
    if (!data.sendingEnabled) throw fail("MESSAGING_SENDING_UNAVAILABLE", 409);
    const messages = data.conversation?.messages ?? [];
    const inbound = [...messages].reverse().find(message => !message.isMine);
    return prepare(principal, "message_reply", {
      licenseId, page, body: text, alias: data.alias ?? null, draftScope: data.draftScope, latestMessageId: messages.at(-1)?.id ?? null,
      replyingTo: inbound ? { text: clip(String(inbound.body ?? ""), 600), sentAt: inbound.sentAt ?? null } : null, confirmationId: null,
    });
  }

  async function prepareQueueReply(principal, input) {
    requireWrites();
    const { queueId, decision, body } = parseInput({ queueId: take.id, decision: take.oneOf(["send", "reject"]), body: take.text(AGENT_MESSAGE_MAX, "") }, input);
    if (!uloReply || !principal.session || !decision) throw fail("AGENT_QUEUE_UNAVAILABLE", 503);
    const item = (await uloReply.listPendingForOwner({ tenantId: principal.accountId, session: principal.session })).find(row => row.queueId === queueId);
    if (!item) throw fail("ULO_REPLY_QUEUE_NOT_FOUND", 404);
    // The card must say who this goes to, and the send is bound to that exact
    // conversation. A lease that has since moved to someone else is refused.
    const thread = () => messagingFor(principal).read(principal.context, new URLSearchParams({ licenseId: item.licenseId, page: "1", conversationId: item.conversationId }));
    let outbound = null, data = null;
    if (decision === "send") {
      data = (await thread()).data;
      if (!data.draftScope || !data.eligibility?.isEligible) throw fail("MESSAGING_NOT_ELIGIBLE", 409);
      if (data.deliveryUnconfirmed) throw fail("MESSAGING_DELIVERY_UNCONFIRMED", 409);
      outbound = polishDraft(normalizeMessageBody(body || item.draftBody || ""));
      // The sender polishes again. What is shown must already be what is sent.
      if (polishDraft(outbound) !== outbound || normalizeMessageBody(outbound) !== outbound) throw fail("AGENT_DRAFT_UNSTABLE", 409);
    }
    return prepare(principal, "queue_reply", {
      queueId, decision, body: outbound, licenseId: item.licenseId,
      alias: data?.alias ?? await thread().then(result => result.data.alias ?? null, () => null),
      draftScope: data?.draftScope ?? null, latestMessageId: data?.conversation?.messages?.at(-1)?.id ?? null,
      // A draft the owner wrote themself has no inbound message behind it.
      replyingTo: item.origin === null && item.inboundPreview ? { text: clip(item.inboundPreview, 600), sentAt: item.createdAt ?? null } : null,
    });
  }

  function sameSession(principal, action) { if (action.sessionId !== principal.sessionId) throw fail("AGENT_ACTION_NOT_FOUND", 404); }

  /** The agent's approval policy calls this, before the owner is asked and again before running. */
  async function checkAction(principal, input) {
    const { actionId, digest } = parseInput({ actionId: take.text(64), digest: take.text(64) }, input);
    let action = await requireAction(principal, actionId);
    sameSession(principal, action);
    if (action.digest !== digest) return { ok: false, state: action.state, reason: "AGENT_ACTION_CHANGED", meaning: null };
    if (action.kind === "lease_revoke") {
      const enabled = config.writes && config.leaseRevoke && leases, open = action.state === "executing" ? true : ["prepared", "approved"].includes(action.state) && action.expiresAt > now();
      // One already under way may be continued: same list, same approval, and the owner is asked to continue.
      return { ok: Boolean(enabled && open), state: action.state, reason: !enabled ? "AGENT_LEASE_REVOKE_DISABLED" : open ? null : ["prepared", "approved"].includes(action.state) ? "AGENT_ACTION_EXPIRED" : "AGENT_ACTION_DECIDED", meaning: open || ["prepared", "approved"].includes(action.state) ? null : LEASE_MEANINGS[action.state] };
    }
    // Already carried out, or possibly so: say what happened, after reading it back. Never "try again".
    if (!["prepared", "approved"].includes(action.state)) {
      if (action.state === "unconfirmed" || action.state === "executing" && action.updatedAt <= now() - STALE_EXECUTION_MS) action = await recheck(principal, action);
      return { ok: false, state: action.state, reason: "AGENT_ACTION_DECIDED", meaning: MEANINGS[action.state] };
    }
    const open = action.expiresAt > now();
    return { ok: config.writes && open, state: action.state, reason: !config.writes ? "AGENT_WRITES_DISABLED" : !open ? "AGENT_ACTION_EXPIRED" : null, meaning: null };
  }

  async function executeAction(principal, input) {
    const { actionId, digest } = parseInput({ actionId: take.text(64), digest: take.text(64) }, input);
    requireWrites();
    let action = await requireAction(principal, actionId);
    sameSession(principal, action);
    if (action.digest !== digest || action.kind === "lease_revoke") throw fail("AGENT_ACTION_CHANGED", 409);
    const scope = scopeOf(principal);
    if (["verified", "failed", "rejected"].includes(action.state)) return outcome(action);
    if (action.state === "unconfirmed") return outcome(await recheck(principal, action));
    if (action.state === "executing") {
      if (action.updatedAt > now() - STALE_EXECUTION_MS) return outcome(action);
      return outcome(await recheck(principal, action));
    }
    if (action.state !== "approved") throw fail("AGENT_APPROVAL_REQUIRED", 409);
    if (action.expiresAt <= now()) throw fail("AGENT_ACTION_EXPIRED", 409);
    const claimed = await store.transitionAction(action, { ...scope, state: "executing" });
    if (!claimed) return outcome(await requireAction(principal, actionId));
    action = claimed.kind === "message_reply" ? await executeReply(principal, claimed) : await executeQueueReply(principal, claimed);
    audit("agent_action_finished", principal.accountId, { action: action.kind, state: action.state, ...(action.payload.reason ? { reason: action.payload.reason } : {}) });
    return outcome(action);
  }
  const outcome = action => ({
    state: action.state, reason: action.payload.reason ?? null, sentAt: action.payload.sentAt ?? null,
    meaning: action.state === "verified" && action.payload.decision === "reject" ? "The draft was rejected. Nothing was sent." : MEANINGS[action.state] ?? action.state,
  });
  async function settle(principal, action, state, extra = {}) {
    const next = await store.transitionAction(action, { ...scopeOf(principal), state, payload: { ...action.payload, ...extra } });
    return next ?? requireAction(principal, action.id);
  }
  const codeOf = error => typeof error?.code === "string" && CODE.test(error.code) ? error.code : "AGENT_EXECUTION_FAILED";

  async function executeReply(principal, action) {
    const { payload } = action;
    const messaging = messagingFor(principal);
    let current = action;
    let confirmationId;
    try {
      const preview = await messaging.preview(principal.context, { licenseId: payload.licenseId, page: payload.page, body: payload.body });
      // A new message, another lease or another person since the owner read the card.
      if (preview.draftScope !== payload.draftScope || (preview.latestMessageId ?? null) !== payload.latestMessageId) return settle(principal, current, "failed", { reason: "CONVERSATION_CHANGED" });
      confirmationId = preview.confirmationId;
      // Stored before the only call that can send, so a crash can be read back and never repeated.
      const saved = await store.transitionAction(current, { ...scopeOf(principal), state: "executing", payload: { ...payload, confirmationId } });
      if (!saved) return requireAction(principal, action.id);
      current = saved;
    } catch (error) { return settle(principal, current, "failed", { reason: codeOf(error) }); }
    let result;
    try { result = await messaging.confirm(principal.context, { confirmationId }); }
    catch (error) {
      // The outbox row, not the error, says whether the one provider call was made.
      const known = await messaging.outcome(principal.context, confirmationId).catch(() => ({ state: "unknown" }));
      if (known.state === "not_dispatched") return settle(principal, current, "failed", { reason: codeOf(error) });
      result = known;
    }
    return result.state === "verified" ? settle(principal, current, "verified", { sentAt: result.sentAt ?? null, messageId: result.messageId ?? null }) : settle(principal, current, "unconfirmed", { reason: "DELIVERY_UNCONFIRMED" });
  }

  /** Reads back what became of an action. Never dispatches. */
  async function recheck(principal, action) {
    if (action.kind !== "message_reply") return action.state === "unconfirmed" ? action : settle(principal, action, "unconfirmed", { reason: "DELIVERY_UNCONFIRMED" });
    // No stored confirmation means the process died before it could send.
    if (!action.payload.confirmationId) return action.state === "executing" ? settle(principal, action, "failed", { reason: "INTERRUPTED_BEFORE_SEND" }) : action;
    const known = await messagingFor(principal).outcome(principal.context, action.payload.confirmationId).catch(() => ({ state: "unknown" }));
    if (known.state === "verified") return settle(principal, action, "verified", { sentAt: known.sentAt ?? null, messageId: known.messageId ?? null, reason: null });
    if (known.state === "not_dispatched") return settle(principal, action, "failed", { reason: "INTERRUPTED_BEFORE_SEND" });
    return action.state === "unconfirmed" ? action : settle(principal, action, "unconfirmed", { reason: "DELIVERY_UNCONFIRMED" });
  }

  async function executeQueueReply(principal, action) {
    const { payload } = action;
    const ownerApproval = {
      tenantId: principal.accountId,
      assertCurrent: async () => {
        // Recheck the switch, the owner and this action's claim at the send boundary.
        if (!allowed(principal.accountId) || !config.writes) throw fail("AGENT_WRITES_DISABLED", 503);
        assertTenantOwner(principal.session);
        const latest = await store.getAction({ id: action.id, ...scopeOf(principal) });
        if (latest?.state !== "executing" || latest.revision !== action.revision) throw fail("AGENT_ACTION_CHANGED", 409);
      },
    };
    try {
      const result = await uloReply.decide({ tenantId: principal.accountId, queueId: payload.queueId, decision: payload.decision === "reject" ? "reject" : "edit", body: payload.body, ownerApproval,
        expected: payload.decision === "reject" ? null : { draftScope: payload.draftScope, latestMessageId: payload.latestMessageId } });
      if (["sent", "rejected"].includes(result.state)) return settle(principal, action, "verified", { sentAt: result.state === "sent" ? new Date(now()).toISOString() : null });
      return settle(principal, action, "unconfirmed", { reason: "DELIVERY_UNCONFIRMED" });
    } catch (error) {
      const state = await uloReply.queueState({ tenantId: principal.accountId, queueId: payload.queueId }).catch(() => null);
      return settle(principal, action, ["pending", "skipped", "rejected"].includes(state) || error?.code === "ULO_REPLY_QUEUE_NOT_FOUND" ? "failed" : "unconfirmed", { reason: codeOf(error) });
    }
  }

  // --- Inactive leases ----------------------------------------------------------
  const leaseTool = name => (principal, input) => { requireLeases(); return leases[name](principal, input); };
  async function prepareLeaseRevoke(principal, input) {
    requireWrites(); requireLeases();
    const proposal = await leases.propose(principal, input);
    const id = randomBytes(24).toString("base64url"), kind = "lease_revoke";
    const digest = actionDigest({ id, kind, accountId: principal.accountId, subjectId: principal.subjectId, sessionId: principal.sessionId, payload: proposal.payload });
    const action = await store.insertAction({ id, accountId: principal.accountId, subjectId: principal.subjectId, sessionId: principal.sessionId, kind, digest, payload: proposal.payload, expiresAt: now() + AGENT_ACTION_TTL_MS, openLimit: OPEN_ACTIONS, hourlyLimit: HOURLY_ACTIONS });
    // Until the list has landed the action cannot be approved: the digest check finds no list.
    await leases.attach(principal, action, proposal);
    audit("agent_action_prepared", principal.accountId, { action: kind, state: "prepared" });
    return { actionId: id, digest, count: proposal.payload.count, eligible: proposal.payload.eligible, shows: actionSummary(action), expiresAt: new Date(action.expiresAt).toISOString(), next: "The owner cannot see this yet. Call revoke_approved_leases now with exactly this actionId and digest; it shows them the list to approve. Nothing happens until they type the phrase on the card." };
  }
  async function settleLeases(owner, action, { counts, reason }) {
    const { revoked = 0, unconfirmed = 0, dispatching = 0 } = counts;
    return settle(owner, action, unconfirmed + dispatching > 0 ? "unconfirmed" : revoked > 0 ? "verified" : "failed", { reason: reason ?? (revoked ? null : "NOTHING_ENDED") });
  }
  /** One step of an approved list. The approval was recorded by the owner's own browser session. */
  async function runLeaseRevoke(principal, input) {
    const { actionId, digest } = parseInput({ actionId: take.text(64), digest: take.text(64) }, input);
    requireWrites(); requireLeases();
    let action = await requireAction(principal, actionId);
    sameSession(principal, action);
    if (action.kind !== "lease_revoke" || action.digest !== digest) throw fail("AGENT_ACTION_CHANGED", 409);
    const scope = scopeOf(principal);
    const answer = async state => ({ ...state, state: action.state, list: state.state, meaning: LEASE_MEANINGS[action.state] ?? null });
    if (["verified", "unconfirmed", "failed", "rejected"].includes(action.state)) return answer({ done: true, ...await leases.batchCard(principal, action) });
    if (action.state === "approved") {
      if (action.expiresAt <= now()) throw fail("AGENT_ACTION_EXPIRED", 409);
      const claimed = await store.transitionAction(action, { ...scope, state: "executing", payload: { ...action.payload, startedAt: now() } });
      action = claimed ?? await requireAction(principal, actionId);
    }
    if (action.state !== "executing") throw fail("AGENT_APPROVAL_REQUIRED", 409);
    const held = action;
    const result = await leases.runStep(principal, action, { assertCurrent: async () => {
      if (!allowed(principal.accountId) || !config.writes || !config.leaseRevoke) throw fail("AGENT_LEASE_REVOKE_DISABLED", 503);
      if (principal.session) assertTenantOwner(principal.session);
      const latest = await store.getAction({ id: held.id, ...scope });
      if (latest?.state !== "executing" || latest.revision !== held.revision) throw fail("AGENT_ACTION_CHANGED", 409);
    } });
    if (result.done) {
      action = await settleLeases(principal, held, result);
      audit("agent_action_finished", principal.accountId, { action: action.kind, state: action.state, ...(action.payload.reason && CODE.test(action.payload.reason.toUpperCase()) ? { reason: action.payload.reason.toUpperCase() } : {}) });
    }
    return answer(result);
  }

  const WRITE_TOOLS = Object.freeze({ survey_inactive_licenses: leaseTool("survey"), check_inactive_licenses: leaseTool("advance"), get_inactive_report: leaseTool("report"), prepare_lease_revoke: prepareLeaseRevoke, run_lease_revoke: runLeaseRevoke, list_reply_queue: listQueue, search_knowledge: searchKnowledge, prepare_reply: prepareReply, prepare_queue_reply: prepareQueueReply, check_action: checkAction, execute_action: executeAction });

  async function callTool(authorization, body, { waitUntil } = {}) {
    if (!body || typeof body !== "object" || Array.isArray(body) || typeof body.tool !== "string") throw fail("AGENT_INPUT_INVALID");
    const principal = await servicePrincipal(authorization, body, waitUntil);
    const { tool, input } = body;
    if (Object.hasOwn(AGENT_READS, tool)) return wellFormed(await read(principal, tool, input ?? {}));
    if (Object.hasOwn(WRITE_TOOLS, tool)) return wellFormed(await WRITE_TOOLS[tool](principal, input ?? {}));
    throw fail("AGENT_TOOL_UNKNOWN", 404);
  }

  async function runtime(authorization, body) {
    const principal = await serviceScope(authorization, body);
    const model = await store.getModel({ accountId: principal.accountId });
    return { model: isAgentModel(model) ? model : AGENT_DEFAULT_MODEL, writes: config.writes };
  }

  async function reportUsage(authorization, body) {
    // A conversation ended mid-answer still spent what it spent.
    const principal = await serviceScope(authorization, body, { includeEnded: true });
    const { turnId, costUsd } = body;
    if (typeof turnId !== "string" || !SESSION_ID.test(turnId) || typeof costUsd !== "number" || !Number.isFinite(costUsd) || costUsd < 0 || costUsd > 100) throw fail("AGENT_INPUT_INVALID");
    await store.reportCost({ reportId: sha256(`${principal.sessionId}:${turnId}`), accountId: principal.accountId, day: day(), costMicros: Math.round(costUsd * 1_000_000) });
    return { recorded: true };
  }

  return Object.freeze({ status, setModel, conversations, getAction, decideAction, leaseReview, leaseReviewItems, leaseRevokeList, leaseRevokeStop, authorizeGateway, bindConversation, archiveConversation, callTool, runtime, reportUsage });
}

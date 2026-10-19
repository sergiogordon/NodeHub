import { createHash, randomUUID } from "node:crypto";
import { replyContext } from "./message-context.mjs";
import { classifyUloMessage } from "./message-assist.mjs";
import { SUPPORT_PILOT, pilotReservation, supportPilotForTenant } from "./support-pilot-budget.mjs";
import { supportContextWindow, selectSupportWindow, SUPPORT_CONTEXT_MAX_MESSAGES } from "./support-context-window.mjs";

export const SUPPORT_RUNS_ROUTE = "/api/licenses/messaging/support-brain/runs";
const ID = /^[A-Za-z0-9_-]{1,160}$/;
const KEY = /^[A-Za-z0-9:_-]{1,160}$/;
// A closed acknowledgment vocabulary cannot consume a question, new problem,
// supplied diagnostic facts or an ambiguous typo. Require preceding owner
// guidance and every unanswered message to match before skipping the model.
const ACKNOWLEDGEMENT = /^(?:ok(?:ay)?|noted|understood|thanks|thank you|got it|will do|perfect|great)(?:[\s,.!]+(?:ok(?:ay)?|noted|understood|thanks|thank you|got it|will do|perfect|great|sir|serg))*(?:[\s.!]|(?:\u{1F44D}|\u{1F64F}|\u{1F44C}|\u2705)\uFE0F?)*$/iu;
export const SUPPORT_RUN_LEASE_MS = 5 * 60_000;

function conversationRestricted(target, record, { allowHistorical = false } = {}) {
  return record.isArchived === true || record.myOptIn === false || record.theirOptIn === false
    || Boolean(record.conversation.unoBlockedAt || record.conversation.uloBlockedAt)
    || target.eligibility?.isEligible !== true && !(allowHistorical && target.eligibility?.reason === "HISTORICAL_CONVERSATION");
}

function failure(code, status = 400) {
  return Object.assign(new Error(code), { code, status });
}

function valid(value, pattern = ID) {
  return typeof value === "string" && pattern.test(value);
}

export function parseSupportRunCreate(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)
    || Object.keys(body).some(key => !["licenseId", "conversationId", "idempotencyKey", "expectedLatestMessageId", "guidance", "parentRunId"].includes(key))
    || !valid(body.licenseId) || !valid(body.conversationId) || !valid(body.idempotencyKey, KEY)
    || body.expectedLatestMessageId !== undefined && !valid(body.expectedLatestMessageId)
    || body.parentRunId !== undefined && !valid(body.parentRunId)
    || body.guidance !== undefined && (typeof body.guidance !== "string" || body.guidance.length > 500 || /[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(body.guidance))) {
    throw failure("SUPPORT_RUN_REQUEST_INVALID");
  }
  return body;
}

function boundMessages(session, target, selectedConversationId, record) {
  const conversation = record?.conversation;
  if (!conversation || conversation.id !== selectedConversationId || target?.conversationId !== selectedConversationId
    || conversation.licenseId !== target.licenseId || conversation.leaseId !== target.leaseId
    || conversation.unoUserId !== session.subjectId || !valid(conversation.uloUserId)
    || target?.eligibility?.uloUserId && target.eligibility.uloUserId !== conversation.uloUserId
    || target?.conversation?.uloUserId && target.conversation.uloUserId !== conversation.uloUserId) {
    throw failure("SUPPORT_RUN_BINDING_INVALID", 409);
  }
  if (!Array.isArray(record.messages) || record.messages.length > 100) throw failure("SUPPORT_RUN_MESSAGES_INVALID", 502);
  const ordered = record.messages.map((message, sourceOrder) => {
    if (!valid(message?.id) || typeof message?.body !== "string" || message.body.length > 5000
      || !Number.isFinite(Date.parse(message.sentAt))) throw failure("SUPPORT_RUN_MESSAGES_INVALID", 502);
    if (message.senderUserId !== conversation.unoUserId && message.senderUserId !== conversation.uloUserId) {
      throw failure("SUPPORT_RUN_SENDER_INVALID", 502);
    }
    return { id: message.id, body: message.body, sentAt: message.sentAt, isMine: message.senderUserId === conversation.unoUserId, sourceOrder };
  });
  const context = replyContext(ordered, SUPPORT_CONTEXT_MAX_MESSAGES);
  if (context.ambiguous) throw failure("MESSAGE_ORDER_AMBIGUOUS", 409);
  if (context.truncated) throw failure("UNANSWERED_CONTEXT_TRUNCATED", 409);
  return { ordered: context.ordered, participantId: conversation.uloUserId };
}

export function supportConversationScope(parts) {
  return `threadref-${createHash("sha256").update(parts.join("\u0000")).digest("hex").slice(0, 40)}`;
}

function publicRun(run) {
  if (run?.purpose === 'community_generation' || run?.scopeId?.startsWith('community-budget-')) throw failure('SUPPORT_RUN_NOT_FOUND',404);
  const { tenantId: _tenantId, subjectId: _subjectId, participantId: _participantId, leaseId: _leaseId, conversationId: _conversationId, idempotencyKey: _idempotencyKey, ...publicFields } = run;
  return structuredClone({ ...publicFields, conversationRef: run.scopeId });
}

export function createSupportRuns({ store, brain, loadTarget, loadConversation, loadSupportData = null, now = Date.now, manualSendEnabled = false, maxDailyRuns = SUPPORT_PILOT.maxRuns, maxDailyRunsForSession = null, maxTenantRuns = null, maxTenantRunsForSession = null } = {}) {
  if (!store || typeof store.saveRun !== "function" || typeof store.completeRun !== "function" || typeof store.claimRun !== "function" || typeof store.getRun !== "function" || typeof store.findRunByIdempotency !== "function"
    || !brain || typeof brain.prepare !== "function" || typeof loadTarget !== "function" || typeof loadConversation !== "function"
    || !Number.isSafeInteger(maxDailyRuns) || maxDailyRuns < 1 || maxDailyRuns > 125
    || maxDailyRunsForSession !== null && typeof maxDailyRunsForSession !== "function") {
    throw new Error("SUPPORT_RUN_DEPENDENCY_INVALID");
  }

  const clock = () => typeof now === "function" ? now() : now;
  const interrupted = run => ({ ...run, availability: "unavailable", reason: "SUPPORT_RUN_INTERRUPTED", summary: "Reply preparation was interrupted. Review the conversation manually; retrying this reserved run will not make another model call.", customerDraft: null, dataView: null, provenance: null, reviewReasons: [], deliveryPermission: "prohibited", updatedAt: new Date(clock()).toISOString() });
  async function recover(run) {
    if (run?.purpose === 'community_generation' || run?.scopeId?.startsWith('community-budget-')) throw failure('SUPPORT_RUN_NOT_FOUND',404);
    const expiresAt = Date.parse(run.leaseExpiresAt ?? "") || Date.parse(run.createdAt) + SUPPORT_RUN_LEASE_MS;
    if (run.reason === "RUN_IN_PROGRESS" && clock() >= expiresAt) return store.completeRun(interrupted(run));
    return run;
  }

  async function authorized(session, run) {
    if (run?.purpose === 'community_generation' || run?.scopeId?.startsWith('community-budget-')) throw failure('SUPPORT_RUN_NOT_FOUND',404);
    if (!session?.tenantId && !session?.subjectId || run.tenantId !== (session.tenantId ?? session.subjectId) || run.subjectId !== session.subjectId) {
      throw failure("SUPPORT_RUN_NOT_FOUND", 404);
    }
    const target = await loadTarget(session, { licenseId: run.licenseId, conversationId: run.conversationId });
    if (target.licenseId !== run.licenseId) throw failure("SUPPORT_RUN_BINDING_INVALID", 409);
    const record = await loadConversation(session, target);
    const bound = boundMessages(session, target, run.conversationId, record);
    if (target.leaseId !== run.leaseId || bound.participantId !== run.participantId) throw failure("SUPPORT_RUN_BINDING_INVALID", 409);
    return { target, record, bound };
  }

  async function create({ session, ...raw }, { assertSession = () => {} } = {}) {
    const input = parseSupportRunCreate(raw);
    if (!valid(session?.subjectId) || !valid(session?.tenantId ?? session?.subjectId)) throw failure("SUPPORT_RUN_SESSION_INVALID", 401);
    const tenantId = session.tenantId ?? session.subjectId;
    const target = await loadTarget(session, { licenseId: input.licenseId, conversationId: input.conversationId });
    if (target.licenseId !== input.licenseId) throw failure("SUPPORT_RUN_BINDING_INVALID", 409);
    const record = await loadConversation(session, target);
    assertSession();
    const { ordered, participantId } = boundMessages(session, target, input.conversationId, record);
    const newest = ordered.at(-1) ?? null;
    if (input.expectedLatestMessageId && input.expectedLatestMessageId !== newest?.id) throw failure("SUPPORT_RUN_STALE_INPUT", 409);
    const scope = supportConversationScope([tenantId, session.subjectId, participantId, input.licenseId, target.leaseId, input.conversationId]);
    const prior = await store.findRunByIdempotency(tenantId, scope, input.idempotencyKey);
    if (prior) {
      if (prior.latestMessageId !== (newest?.id ?? null)) throw failure("SUPPORT_RUN_STALE_INPUT", 409);
      return publicRun(await recover(prior));
    }
    const parent = input.parentRunId ? await store.getRun(tenantId, input.parentRunId) : null;
    if (input.parentRunId && (!parent || parent.scopeId !== scope)) throw failure("SUPPORT_RUN_PARENT_INVALID", 409);
    const historyWindow = supportContextWindow(now);
    let windowMessages;
    try { windowMessages = selectSupportWindow(ordered, { window: historyWindow, hasMore: record.hasMore ?? null }).messages; }
    catch (error) { throw failure(error.message, 409); }
    const lastOperator = windowMessages.findLastIndex(message => message.isMine);
    const unanswered = windowMessages.slice(lastOperator + 1).filter(message => !message.isMine);
    const stamp = historyWindow.endAt;
    const tenantRunLimit = typeof maxTenantRunsForSession === "function"
      ? await maxTenantRunsForSession(session)
      : Number.isSafeInteger(maxTenantRuns) ? maxTenantRuns : supportPilotForTenant(tenantId).maxRuns;
    const dailyRunLimit = typeof maxDailyRunsForSession === "function"
      ? await maxDailyRunsForSession(session)
      : maxDailyRuns;
    if (!Number.isSafeInteger(dailyRunLimit) || dailyRunLimit < 1 || dailyRunLimit > 125) {
      throw failure("SUPPORT_RUN_DAILY_LIMIT_INVALID", 503);
    }
    const runBase = {
      tenantId, subjectId: session.subjectId, participantId, licenseId: input.licenseId, leaseId: target.leaseId,
      conversationId: input.conversationId, scopeId: scope, runId: randomUUID(), idempotencyKey: input.idempotencyKey,
      parentRunId: parent?.runId ?? null, latestMessageId: newest?.id ?? null, unansweredMessageIds: unanswered.map(message => message.id),
      historyWindow, historyPartial: false,
      availability: "unavailable", reviewReasons: [], deliveryPermission: "prohibited", customerDraft: null,
      summary: "Reply preparation is in progress.", provenance: null, reason: "RUN_IN_PROGRESS",
      approvedAt: null, copiedAt: null, verifiedSentAt: null, decision: null, finalReply: null, createdAt: stamp, updatedAt: stamp,
      pilotBudget: tenantRunLimit <= supportPilotForTenant(tenantId).maxRuns ? pilotReservation(tenantId) : null,
      dataView: null,
      leaseExpiresAt: new Date(Date.parse(stamp) + SUPPORT_RUN_LEASE_MS).toISOString(),
    };
    const claimed = await store.claimRun(runBase, { maxDailyRuns: dailyRunLimit, maxTenantRuns: tenantRunLimit });
    if (claimed.runId !== runBase.runId) return publicRun(await recover(claimed));
    try {
      let result = null;
      const classification = classifyUloMessage(unanswered.map(message => message.body).join(" ").replace(/\s+/g, " "));
      const restricted = conversationRestricted(target, record, { allowHistorical: true });
      let reason = restricted ? "CONVERSATION_RESTRICTED" : classification.intent === "sensitive_request" ? classification.reasonCode : null;
      const acknowledgementOnly = lastOperator >= 0 && unanswered.length > 0
        && unanswered.every(message => ACKNOWLEDGEMENT.test(message.body.trim()));
      let dataView = null;
      if (!restricted && typeof loadSupportData === "function") {
        dataView = await loadSupportData(session, target, historyWindow);
        assertSession();
      }
      if (unanswered.length && !reason && !acknowledgementOnly) {
        try {
          assertSession();
          result = await brain.prepare({
            tenantId, threadId: scope, conversationId: input.conversationId, licenseId: input.licenseId,
            participantIdentity: participantId, messages: windowMessages, unansweredMessageIds: unanswered.map(message => message.id),
            historyWindow, historyPartial: runBase.historyPartial,
            aiRunIdempotencyKey: `${runBase.runId}:support_run`,
            guidance: input.guidance ?? null, evidence: target.supportEvidence ?? {}, supportData: dataView,
          }, { session, assertSession });
        } catch (error) {
          // A plan-cap denial happens before provider egress. Return a terminal
          // run receipt so the client can clear its idempotency attempt, show
          // the UTC reset guidance, and start a new run after reset or upgrade.
          if (["AI_RUN_MONTHLY_LIMIT_REACHED", "AI_RUN_PLATFORM_BUDGET_REACHED"].includes(error?.code)) reason = error.code;
          else if (typeof error?.code === "string" && error.code.startsWith("AI_RUN_")) throw error;
          else reason = typeof error?.code === "string" ? error.code : "DRAFT_PREPARATION_FAILED";
        }
      }
      // A long model call can outlive a reply, lease change or permission change.
      const current = await authorized(session, runBase);
      assertSession();
      if (current.bound.ordered.at(-1)?.id !== newest?.id) {
        result = null; reason = "SUPPORT_RUN_STALE_INPUT";
      } else if (conversationRestricted(current.target, current.record, { allowHistorical: true })) {
        result = null; reason ??= "SUPPORT_RUN_STALE_INPUT";
      }
      const customerDraft = !reason && typeof result?.draft === "string" && result.draft.trim() ? result.draft : null;
      const noReplyNeeded = !reason && !result?.errorCode && (acknowledgementOnly || result?.replyNeeded === false);
      const availability = reason ? "unavailable" : !unanswered.length || noReplyNeeded ? "no_reply" : customerDraft ? "generated" : "unavailable";
      const reviewReasons = customerDraft ? ["operator_review"] : [];
      if (customerDraft && ["enthusiastic", "sympathetic", "naturalSpokenEnglish", "personableCare"].some(key => result?.provenance?.toneCheck?.[key] === false)) reviewReasons.push("tone_review_required");
      if (current.target.status?.flagged === true) reviewReasons.push("provider_flag");
      if (current.target.eligibility?.reason === "HISTORICAL_CONVERSATION") reviewReasons.push("historical_conversation");
      if (runBase.historyPartial) reviewReasons.push("partial_history");
      if (customerDraft && (result?.decision?.jev?.routing?.available === false || result?.decision?.jev?.draft?.available === false || result?.decision?.reason?.includes("Jev unavailable"))) reviewReasons.push("optional_judge_unavailable");
      if (result?.decision?.route === "escalation") reviewReasons.push("escalation");
      const deliveryPermission = availability !== "generated" || current.target.eligibility?.reason === "HISTORICAL_CONVERSATION" ? "prohibited"
        : manualSendEnabled && current.target.eligibility?.isEligible === true ? "manual_send" : "copy_only";
      const run = {
        ...runBase,
        availability, reviewReasons, deliveryPermission, customerDraft, dataView: reason === "SUPPORT_RUN_STALE_INPUT" ? null : dataView,
        summary: result?.summary ?? (acknowledgementOnly && !reason ? "The latest messages acknowledge operator guidance; no reply is needed." : unanswered.length ? "Draft unavailable" : "No unanswered ULO message in the last 48 hours"),
        provenance: result?.provenance ?? null, reason: reason ?? (availability === "unavailable" ? result?.errorCode ?? result?.decision?.reason ?? "DRAFT_UNAVAILABLE" : availability === "no_reply" ? unanswered.length ? "NO_REPLY_NEEDED" : "NO_UNANSWERED_MESSAGE_IN_WINDOW" : null),
        settingsRevision: result?.settingsRevision ?? null,
      };
      if (clock() >= Date.parse(runBase.leaseExpiresAt)) return publicRun(await store.completeRun(interrupted(runBase)));
      return publicRun(await store.completeRun(run));
    } catch (error) {
      // Session/ownership/provider failures after the durable reservation must
      // leave a terminal failure. A Worker interruption is recovered by lease.
      await store.completeRun(interrupted(runBase));
      throw error;
    }
  }

  async function get({ session, runId }) {
    if (!valid(runId)) throw failure("SUPPORT_RUN_ID_INVALID");
    const run = await store.getRun(session?.tenantId ?? session?.subjectId, runId);
    if (!run) throw failure("SUPPORT_RUN_NOT_FOUND", 404);
    await authorized(session, run);
    return publicRun(await recover(run));
  }

  async function update({ session, runId, changes, requireCopyPermission = false }) {
    const run = await store.getRun(session?.tenantId ?? session?.subjectId, runId);
    if (!run) throw failure("SUPPORT_RUN_NOT_FOUND", 404);
    const current = await authorized(session, run);
    if (requireCopyPermission) assertCopyPermission(run, current);
    const stamp = new Date(typeof now === "function" ? now() : now).toISOString();
    const updated = { ...run, ...changes, updatedAt: stamp };
    await store.saveRun(updated);
    return publicRun(updated);
  }

  function assertCopyPermission(run, { target, record, bound }) {
    if (conversationRestricted(target, record) || run.deliveryPermission === "prohibited") throw failure("SUPPORT_RUN_CONVERSATION_RESTRICTED", 409);
    if (run.availability !== "generated" || bound.ordered.at(-1)?.id !== run.latestMessageId) throw failure("SUPPORT_RUN_STALE_INPUT", 409);
  }

  async function feedback({ session, runId, decision, finalReply = null }) {
    if (!["approved_unchanged", "approved_edited", "rejected"].includes(decision)
      || decision !== "rejected" && (typeof finalReply !== "string" || !finalReply.trim() || finalReply.length > 5000)) {
      throw failure("SUPPORT_RUN_FEEDBACK_INVALID");
    }
    const run = await store.getRun(session?.tenantId ?? session?.subjectId, runId);
    if (!run) throw failure("SUPPORT_RUN_NOT_FOUND", 404);
    const current = await authorized(session, run);
    if (decision !== "rejected") assertCopyPermission(run, current);
    return update({ session, runId, requireCopyPermission: decision !== "rejected", changes: { decision, finalReply: decision === "rejected" ? null : finalReply.trim(), approvedAt: decision === "rejected" ? null : new Date(clock()).toISOString() } });
  }

  async function authorizeDelivery({ session, runId, licenseId, body }) {
    const run = await store.getRun(session?.tenantId ?? session?.subjectId, runId);
    if (!run) throw failure("SUPPORT_RUN_NOT_FOUND", 404);
    const { target, record, bound } = await authorized(session, run);
    if (conversationRestricted(target, record)
      || run.licenseId !== licenseId || run.deliveryPermission !== "manual_send" || run.approvedAt === null
      || run.finalReply !== body || bound.ordered.at(-1)?.id !== run.latestMessageId) throw failure("SUPPORT_RUN_DELIVERY_INVALID", 409);
    return run;
  }

  async function copied({ session, runId }) {
    const run = await store.getRun(session?.tenantId ?? session?.subjectId, runId);
    if (!run || run.availability !== "generated" || !run.approvedAt) throw failure("SUPPORT_RUN_COPY_INVALID", 409);
    assertCopyPermission(run, await authorized(session, run));
    return update({ session, runId, requireCopyPermission: true, changes: { copiedAt: new Date(clock()).toISOString() } });
  }

  async function verifiedSent({ session, runId, body, sentAt }) {
    if (!valid(runId) || typeof body !== "string" || !Number.isFinite(Date.parse(sentAt))) throw failure("SUPPORT_RUN_DELIVERY_INVALID");
    const run = await store.getRun(session?.tenantId ?? session?.subjectId, runId);
    if (!run || run.tenantId !== (session?.tenantId ?? session?.subjectId) || run.subjectId !== session?.subjectId) throw failure("SUPPORT_RUN_NOT_FOUND", 404);
    if (run.deliveryPermission !== "manual_send" || (run.finalReply ?? run.customerDraft) !== body) throw failure("SUPPORT_RUN_DELIVERY_INVALID", 409);
    const verifiedSentAt = new Date(sentAt).toISOString();
    if (run.verifiedSentAt) {
      if (run.verifiedSentAt !== verifiedSentAt) throw failure("SUPPORT_RUN_DELIVERY_INVALID", 409);
      return publicRun(run);
    }
    await authorized(session, run);
    const updated = { ...run, verifiedSentAt, updatedAt: new Date(clock()).toISOString() };
    await store.saveRun(updated);
    return publicRun(updated);
  }

  return Object.freeze({ create, get, feedback, copied, authorizeDelivery, verifiedSent });
}

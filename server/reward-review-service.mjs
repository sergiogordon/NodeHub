import { ProviderError } from "./provider-http.mjs";
import {
  REWARD_REVIEW_PROVIDER_GATE_CODE,
  REWARD_REVIEW_PROVIDER_SEMANTICS_VERIFIED,
  buildRewardSupportDraft,
  classifyRewardRecord,
  dueCentralScheduleSlot,
  missedRewardDates,
  nextCentralSchedule,
  previousUtcDay,
  rewardReviewDateWindow,
  rewardEvidenceCsv,
} from "./reward-review.mjs";

const SAFE_CODE = /^[A-Z0-9_:-]{1,96}$/;
const MAX_PROVIDER_CONCURRENCY = 2;
const LICENSES_PER_QUEUE_BATCH = 20;
const MAX_QUEUE_ATTEMPTS = 8;
const CLAIM_MS = 5 * 60 * 1000;

export const AUTOMATION_STATUS_ROUTE = "/api/automation/status";
export const AUTOMATION_PREFERENCES_ROUTE = "/api/automation/preferences";
export const AUTOMATION_RUN_ROUTE = "/api/automation/run";
export const AUTOMATION_RETRY_ROUTE = "/api/automation/retry";
export const REWARD_REVIEW_ROUTE = "/api/reward-review";
export const REWARD_REVIEW_SUMMARY_ROUTE = "/api/reward-review/summary";
export const REWARD_REVIEW_CASE_PREFIX = "/api/reward-review/cases/";
export const REWARD_REVIEW_DRAFTS_ROUTE = "/api/reward-review/drafts";
export const REWARD_REVIEW_EXPORT_ROUTE = "/api/reward-review/export";

function providerCode(error, fallback = "AUTOMATION_WORK_FAILED") {
  return typeof error?.code === "string" && SAFE_CODE.test(error.code) ? error.code : fallback;
}

function statusOf(error) { return Number.isSafeInteger(error?.status) ? error.status : 502; }

function makeId(prefix) {
  return `${prefix}-${globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`}`;
}

function timestamp(now) {
  const date = new Date(typeof now === "function" ? now() : now);
  if (!Number.isFinite(date.getTime())) throw new ProviderError("AUTOMATION_TIME_INVALID", 500);
  return date.toISOString();
}

async function mapLimit(values, limit, fn) {
  let cursor = 0;
  const output = new Array(values.length);
  async function worker() {
    while (true) {
      const index = cursor++;
      if (index >= values.length) return;
      output[index] = await fn(values[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, Math.max(1, values.length)) }, () => worker()));
  return output;
}

function isReconnectError(error) {
  return error?.status === 401 || error?.status === 403 || ["SIGN_IN_REQUIRED", "PROVIDER_SESSION_UNAVAILABLE", "PROVIDER_SESSION_RECONNECT_REQUIRED", "UPSTREAM_SUBJECT_MISMATCH", "LICENSE_NOT_AVAILABLE"].includes(error?.code);
}

function isRateLimited(error) { return error?.status === 429 || error?.code === "UPSTREAM_RATE_LIMITED"; }

function recoveryState(caseRecord, classification, reportingDate) {
  if (!caseRecord) return null;
  if (classification.state === "recovered") return { recovered: true, reportingDate };
  if (classification.state === "does_not_qualify") return { recovered: false, reportingDate: null };
  return null;
}

/**
 * Account-level automation and reward-review orchestration. Queue messages
 * contain only a durable work id; provider sessions are resolved from the
 * encrypted session store for each batch and are never refreshed here.
 */
export function createRewardReviewService({
  store,
  messageScan,
  requireTenantSession,
  authorizeAccount = () => {},
  readLicenseIdentities,
  readLicenseDailyHistory,
  sendQueue = null,
  persistMessageScan = async () => {},
  semanticsVerified = REWARD_REVIEW_PROVIDER_SEMANTICS_VERIFIED,
  now = Date.now,
} = {}) {
  if (!store || typeof store.getPreferences !== "function" || typeof store.createRun !== "function" || typeof store.claimWork !== "function") throw new Error("REWARD_REVIEW_STORE_INVALID");
  if (typeof requireTenantSession !== "function" || typeof authorizeAccount !== "function") throw new Error("REWARD_REVIEW_SESSION_DEPENDENCY_INVALID");
  if (typeof messageScan?.start !== "function") throw new Error("REWARD_REVIEW_MESSAGE_SCAN_INVALID");
  if (typeof readLicenseIdentities !== "function" || typeof readLicenseDailyHistory !== "function") throw new Error("REWARD_REVIEW_PROVIDER_DEPENDENCY_INVALID");
  if (sendQueue !== null && typeof sendQueue !== "function") throw new Error("REWARD_REVIEW_QUEUE_INVALID");
  if (typeof persistMessageScan !== "function") throw new Error("REWARD_REVIEW_MESSAGE_PERSISTENCE_INVALID");

  const at = () => timestamp(now);
  const preferences = tenantId => store.getPreferences({ tenantId });

  async function createRun({ tenantId, kind, scheduleKey, reportingDate = null, startedBy = "automation", blocked = false } = {}) {
    const startedAt = at();
    const rewardBasis = kind === "reward_review" ? await preferences(tenantId) : null;
    const requestedRunId = makeId("run");
    const run = await store.createRun({
      tenantId, runId: requestedRunId, kind, scheduleKey, reportingDate, startedBy,
      uptimeThresholdBasisPoints: rewardBasis?.uptimeThresholdBasisPoints ?? null,
      rewardThresholdMicros: rewardBasis?.rewardThresholdMicros ?? null,
      startedAt, updatedAt: startedAt, state: blocked ? "paused" : "queued",
      errorCode: blocked ? REWARD_REVIEW_PROVIDER_GATE_CODE : null,
    });
    if (run.runId !== requestedRunId) return { run, work: null };
    if (blocked || ["completed", "partial", "failed", "paused"].includes(run.state)) return { run, work: null };
    const work = await store.createWork({ tenantId, runId: run.runId, kind, workId: makeId("work"), availableAt: startedAt, createdAt: startedAt });
    return { run, work };
  }

  async function enqueue(work) {
    if (!work) return null;
    if (sendQueue) {
      await sendQueue({ workId: work.workId });
      return store.getRun({ tenantId: work.tenantId, runId: work.runId });
    }
    for (let batch = 0; batch < 10000; batch += 1) {
      const result = await processWork(work.workId);
      if (result.state !== "rescheduled") return store.getRun({ tenantId: work.tenantId, runId: work.runId });
    }
    throw new ProviderError("AUTOMATION_INLINE_BATCH_LIMIT", 503);
  }

  async function launch({ tenantId, kind, scheduleKey, reportingDate = null, startedBy = "operator" } = {}) {
    if (kind === "reward_review" && !semanticsVerified) {
      const blocked = await createRun({ tenantId, kind, scheduleKey, reportingDate, startedBy, blocked: true });
      return blocked.run;
    }
    const created = await createRun({ tenantId, kind, scheduleKey, reportingDate, startedBy });
    if (created.work) await enqueue(created.work);
    return store.getRun({ tenantId, runId: created.run.runId });
  }

  async function drainDueWork({ minimumAgeMs = 0 } = {}) {
    await store.sweepExpiredClaims?.({ now: now() });
    const due = await store.listDueWork({ now: now(), limit: 100 });
    const eligible = due.filter(item => new Date(item.createdAt).getTime() <= new Date(now()).getTime() - minimumAgeMs);
    for (const item of eligible) {
      if (sendQueue) await sendQueue({ workId: item.workId });
      else await enqueue(item);
    }
    return eligible.length;
  }

  async function dispatchScheduled({ scheduledTime = now() } = {}) {
    const slot = dueCentralScheduleSlot(scheduledTime);
    const requeued = await drainDueWork({ minimumAgeMs: slot ? 10 * 60 * 1000 : 0 });
    if (!slot) return { state: "not_due", queued: 0, requeued };
    let created = 0;
    if (slot.rewardScheduleKey && semanticsVerified) {
      for (const tenantId of await store.listEnabledTenants({ kind: "reward_review" })) {
        const run = await launch({ tenantId, kind: "reward_review", scheduleKey: slot.rewardScheduleKey, reportingDate: previousUtcDay(scheduledTime), startedBy: "automation" });
        if (run?.state === "queued" || run?.state === "running") created += 1;
      }
    }
    for (const tenantId of await store.listEnabledTenants({ kind: "message_triage" })) {
      const run = await launch({ tenantId, kind: "message_triage", scheduleKey: slot.messageScheduleKey, startedBy: "automation" });
      if (run?.state === "queued" || run?.state === "running") created += 1;
    }
    return { state: "dispatched", created, requeued, slot };
  }

  async function sessionFor(tenantId) {
    const session = await requireTenantSession(tenantId);
    authorizeAccount(session, "account.read");
    return session;
  }

  async function finishRunForWork(work, { state, errorCode = null } = {}) {
    const counts = work.kind === "reward_review" ? await store.countRunLicenses({ tenantId: work.tenantId, runId: work.runId }) : null;
    const current = await store.getRun({ tenantId: work.tenantId, runId: work.runId });
    const finalState = state ?? (counts?.pending ? "running" : counts?.notEvaluated ? "partial" : "completed");
    if (finalState === "running") return current;
    return store.updateRun({ tenantId: work.tenantId, runId: work.runId, patch: {
      state: finalState, finishedAt: at(), errorCode,
      ...(counts ? {
        totalLicenses: counts.total,
        evaluatedCount: counts.evaluatedCount,
        notEvaluatedCount: counts.notEvaluatedCount,
        qualifyingCount: counts.qualifyingCount,
      } : {}),
      ...(errorCode ? { errorCode } : {}),
    } });
  }

  async function pauseForReconnect(work, error) {
    const code = isReconnectError(error) ? "RECONNECT_TO_CONTINUE" : providerCode(error);
    await store.updateRun({ tenantId: work.tenantId, runId: work.runId, patch: { state: "paused", errorCode: code, finishedAt: at() } });
    await store.updateWork({ workId: work.workId, claimToken: work.claimToken, patch: { state: "paused", failureCode: code } });
    return { state: "paused", code };
  }

  async function retryAfterRateLimit(work, error) {
    const code = providerCode(error, "UPSTREAM_RATE_LIMITED");
    if (work.attempts >= MAX_QUEUE_ATTEMPTS) {
      await store.updateRun({ tenantId: work.tenantId, runId: work.runId, patch: { state: "partial", errorCode: "RATE_LIMIT_RETRIES_EXHAUSTED", finishedAt: at() } });
      await store.updateWork({ workId: work.workId, claimToken: work.claimToken, patch: { state: "failed", failureCode: "RATE_LIMIT_RETRIES_EXHAUSTED" } });
      return { state: "failed", code: "RATE_LIMIT_RETRIES_EXHAUSTED" };
    }
    const delaySeconds = Math.min(3600, 15 * (2 ** Math.min(7, work.attempts - 1)));
    const availableAt = new Date(new Date(at()).getTime() + delaySeconds * 1000).toISOString();
    await store.updateRun({ tenantId: work.tenantId, runId: work.runId, patch: { state: "running", errorCode: code } });
    await store.updateWork({ workId: work.workId, claimToken: work.claimToken, patch: { state: "retry", availableAt, failureCode: code } });
    return { state: "retry", code, delaySeconds };
  }

  async function retryAfterMessageConflict(work, error) {
    const code = providerCode(error, "MESSAGE_SCAN_ALREADY_RUNNING");
    if (work.attempts >= MAX_QUEUE_ATTEMPTS) {
      await store.updateRun({ tenantId: work.tenantId, runId: work.runId, patch: { state: "failed", errorCode: "MESSAGE_SCAN_RETRIES_EXHAUSTED", finishedAt: at() } });
      await store.updateWork({ workId: work.workId, claimToken: work.claimToken, patch: { state: "failed", failureCode: "MESSAGE_SCAN_RETRIES_EXHAUSTED" } });
      return { state: "failed", code: "MESSAGE_SCAN_RETRIES_EXHAUSTED" };
    }
    const delaySeconds = 60;
    const availableAt = new Date(new Date(at()).getTime() + delaySeconds * 1000).toISOString();
    await store.updateRun({ tenantId: work.tenantId, runId: work.runId, patch: { state: "running", errorCode: code } });
    await store.updateWork({ workId: work.workId, claimToken: work.claimToken, patch: { state: "retry", availableAt, failureCode: code } });
    return { state: "retry", code, delaySeconds };
  }

  async function processMessageWork(work, session) {
    const started = messageScan.start({
      tenantId: work.tenantId,
      startedBy: session.subjectId,
      mode: "scheduled",
      context: { automation: true, messageCursor: work.messageCursor ?? null },
    });
    const completed = await started.result;
    // The scan store buffers D1 writes. Publish its source run before the
    // automation run becomes completed and visible to another Worker isolate.
    await persistMessageScan();
    const current = await store.getRun({ tenantId: work.tenantId, runId: work.runId });
    const pageFailures = completed.run.failureCount ?? 0;
    const failureCount = (current?.failureCount ?? 0) + pageFailures;
    if (completed.nextCursor) {
      await store.updateRun({ tenantId: work.tenantId, runId: work.runId, patch: {
        state: "running", sourceRunId: completed.run.runId, failureCount, errorCode: null,
      } });
      await store.updateWork({ workId: work.workId, claimToken: work.claimToken, patch: {
        state: "queued", attempts: 0, availableAt: at(), messageCursor: completed.nextCursor, failureCode: null,
      } });
      return { state: "rescheduled" };
    }
    const sourceState = completed.run.state;
    const state = sourceState === "failed" && failureCount === pageFailures ? "failed"
      : sourceState !== "completed" || failureCount > 0 ? "partial" : "completed";
    const errorCode = completed.run.errorCode ?? (failureCount > 0 ? "MESSAGE_SCAN_TRIAGE_PARTIAL" : null);
    await store.updateRun({ tenantId: work.tenantId, runId: work.runId, patch: { state, sourceRunId: completed.run.runId, failureCount, finishedAt: at(), errorCode } });
    await store.updateWork({ workId: work.workId, claimToken: work.claimToken, patch: { state, failureCode: errorCode } });
    return { state, sourceRunId: completed.run.runId };
  }

  async function processRewardBatch(work, session, settings, { deadlineAt, signal } = {}) {
    const reportingDate = work.reportingDate ?? (await store.getRun({ tenantId: work.tenantId, runId: work.runId }))?.reportingDate;
    if (!reportingDate) throw new ProviderError("REWARD_REVIEW_DATE_INVALID", 500);
    const dates = rewardReviewDateWindow(reportingDate);
    if (signal?.aborted || (Number.isFinite(deadlineAt) && deadlineAt - now() < 60000)) {
      await store.updateWork({ workId: work.workId, claimToken: work.claimToken, patch: { state: "retry", availableAt: at(), failureCode: null } });
      return { state: "retry", delaySeconds: 60 };
    }
    const membership = await readLicenseIdentities(session, { signal, deadlineAt });
    await store.seedRunLicenses({ tenantId: work.tenantId, runId: work.runId, licenses: membership, updatedAt: now() });
    let counts = await store.countRunLicenses({ tenantId: work.tenantId, runId: work.runId });
    await store.updateRun({ tenantId: work.tenantId, runId: work.runId, patch: { totalLicenses: counts.total } });
    const pending = await store.listPendingRunLicenses({ tenantId: work.tenantId, runId: work.runId, limit: LICENSES_PER_QUEUE_BATCH });
    if (!pending.length) {
      const finalState = counts.notEvaluated > 0 || counts.notEvaluatedCount > 0 ? "partial" : "completed";
      await finishRunForWork(work, { state: finalState });
      await store.updateWork({ workId: work.workId, claimToken: work.claimToken, patch: { state: finalState } });
      if (finalState !== "failed") await generateUnreportedDrafts(work.tenantId, work.runId, settings, at());
      return { state: finalState };
    }

    const memberById = new Map(membership.map(row => [row.id, row]));
    let reconnectError = null;
    let rateError = null;
    const outcomes = await mapLimit(pending, MAX_PROVIDER_CONCURRENCY, async license => {
      if (Number.isFinite(deadlineAt) && deadlineAt - now() < 60000) return { license, state: "deadline" };
      const currentMember = memberById.get(license.licenseId);
      if (!currentMember) return { license, state: "not_evaluated", reason: "LICENSE_OWNERSHIP_CHANGED", entries: [] };
      try {
        const history = await readLicenseDailyHistory(session, {
          licenseId: license.licenseId,
          startDate: dates[0], endDate: dates.at(-1), verifiedMembership: membership,
        }, { signal, deadlineAt });
        return { license, state: "complete", alias: currentMember.alias ?? license.alias, history };
      } catch (error) {
        if (signal?.aborted || (Number.isFinite(deadlineAt) && deadlineAt - now() < 60000)) return { license, state: "deadline" };
        if (isReconnectError(error)) { reconnectError ??= error; return { license, state: "reconnect", error }; }
        if (isRateLimited(error)) { rateError ??= error; return { license, state: "rate_limited", error }; }
        return { license, state: "not_evaluated", reason: providerCode(error, "PROVIDER_DAILY_READ_FAILED"), entries: [] };
      }
    });

    if (reconnectError) return pauseForReconnect(work, reconnectError);

    for (const outcome of outcomes) {
      if (outcome.state === "rate_limited" || outcome.state === "reconnect" || outcome.state === "deadline") continue;
      const existingCase = await store.getOpenCaseByLicense({ tenantId: work.tenantId, licenseId: outcome.license.licenseId });
      if (outcome.state === "not_evaluated") {
        if (existingCase) for (const reporting of dates) await store.addEvidence({
          tenantId: work.tenantId, runId: work.runId, caseId: existingCase.caseId, licenseId: outcome.license.licenseId,
          alias: outcome.license.alias, reportingDate: reporting, state: "not_evaluated", uptime: null,
          uptimeThresholdBasisPoints: settings.uptimeThresholdBasisPoints, rewardThresholdMicros: settings.rewardThresholdMicros,
          ownerRewardMicros: null, observedAt: at(), failureCode: outcome.reason,
        });
        await store.completeRunLicense({ tenantId: work.tenantId, runId: work.runId, licenseId: outcome.license.licenseId, state: "not_evaluated", failureCode: outcome.reason, notEvaluatedCount: dates.length });
        continue;
      }

      let caseRecord = existingCase;
      let licenseEvaluatedCount = 0;
      let licenseNotEvaluatedCount = 0;
      let licenseQualifyingCount = 0;
      for (const reporting of dates) {
        const row = outcome.history.find(item => item.date === reporting) ?? null;
        const classification = classifyRewardRecord(row, { ...settings, reportingDate: reporting }, { openCase: Boolean(caseRecord), semanticsVerified: true });
        if (classification.state === "not_evaluated") {
          licenseNotEvaluatedCount += 1;
          if (caseRecord) await store.addEvidence({ tenantId: work.tenantId, runId: work.runId, caseId: caseRecord.caseId, licenseId: outcome.license.licenseId, alias: outcome.alias, reportingDate: reporting, state: "not_evaluated", uptime: null, uptimeThresholdBasisPoints: settings.uptimeThresholdBasisPoints, rewardThresholdMicros: settings.rewardThresholdMicros, ownerRewardMicros: null, observedAt: at(), failureCode: classification.reason });
          continue;
        }
        licenseEvaluatedCount += 1;
        if (classification.state === "qualifies") {
          caseRecord = await store.createOrUpdateCase({ tenantId: work.tenantId, licenseId: outcome.license.licenseId, alias: outcome.alias, occurrenceDate: reporting, now: now() });
          await store.setCaseRecovery({ tenantId: work.tenantId, caseId: caseRecord.caseId, reportingDate: null, recovered: false });
          await store.addEvidence({ tenantId: work.tenantId, runId: work.runId, caseId: caseRecord.caseId, licenseId: outcome.license.licenseId, alias: outcome.alias, reportingDate: reporting, state: "qualifies", uptime: classification.uptime, uptimeThresholdBasisPoints: settings.uptimeThresholdBasisPoints, rewardThresholdMicros: settings.rewardThresholdMicros, ownerRewardMicros: classification.amountMicros, observedAt: at() });
          await store.markDraftsStaleForCase({ tenantId: work.tenantId, caseId: caseRecord.caseId });
          licenseQualifyingCount += 1;
          continue;
        }
        if (caseRecord) {
          const state = classification.state === "recovered" ? "recovered" : "observed";
          await store.addEvidence({ tenantId: work.tenantId, runId: work.runId, caseId: caseRecord.caseId, licenseId: outcome.license.licenseId, alias: outcome.alias, reportingDate: reporting, state, uptime: classification.uptime, uptimeThresholdBasisPoints: settings.uptimeThresholdBasisPoints, rewardThresholdMicros: settings.rewardThresholdMicros, ownerRewardMicros: classification.amountMicros, observedAt: at() });
          const recovery = recoveryState(caseRecord, classification, reporting);
          if (recovery) caseRecord = await store.setCaseRecovery({ tenantId: work.tenantId, caseId: caseRecord.caseId, ...recovery });
          await store.markDraftsStaleForCase({ tenantId: work.tenantId, caseId: caseRecord.caseId });
        }
      }
      await store.completeRunLicense({
        tenantId: work.tenantId, runId: work.runId, licenseId: outcome.license.licenseId,
        state: "completed", evaluatedCount: licenseEvaluatedCount,
        notEvaluatedCount: licenseNotEvaluatedCount, qualifyingCount: licenseQualifyingCount,
      });
    }

    counts = await store.countRunLicenses({ tenantId: work.tenantId, runId: work.runId });
    await store.updateRun({ tenantId: work.tenantId, runId: work.runId, patch: {
      state: "running", totalLicenses: counts.total, evaluatedCount: counts.evaluatedCount,
      notEvaluatedCount: counts.notEvaluatedCount, qualifyingCount: counts.qualifyingCount,
      errorCode: rateError ? providerCode(rateError, "UPSTREAM_RATE_LIMITED") : null,
    } });

    if (rateError) return retryAfterRateLimit(work, rateError);
    const after = await store.countRunLicenses({ tenantId: work.tenantId, runId: work.runId });
    if (after.pending > 0) {
      await persistMessageScan();
      const noProgress = outcomes.every(outcome => outcome.state === "deadline");
      await store.updateWork({ workId: work.workId, claimToken: work.claimToken, patch: { state: noProgress ? "retry" : "queued", availableAt: at(), failureCode: null } });
      return noProgress ? { state: "retry", delaySeconds: 60 } : { state: "rescheduled" };
    }
    const finalState = after.notEvaluated > 0 || after.notEvaluatedCount > 0 ? "partial" : "completed";
    await finishRunForWork(work, { state: finalState });
    await store.updateWork({ workId: work.workId, claimToken: work.claimToken, patch: { state: finalState } });
    if (finalState !== "failed") await generateUnreportedDrafts(work.tenantId, work.runId, settings, at());
    return { state: finalState };
  }

  async function generateUnreportedDrafts(tenantId, runId, settings, observedAt) {
    const run = await store.getRun({ tenantId, runId });
    if (!run?.reportingDate) return [];
    const [current, cases, priorDrafts] = await Promise.all([
      store.listEvidence({ tenantId, runId }),
      store.listCases({ tenantId, state: "open", limit: 5000 }),
      store.listDrafts({ tenantId, limit: 200 }),
    ]);
    const caseById = new Map(cases.map(item => [item.caseId, item]));
    const alreadyDrafted = new Set(priorDrafts.filter(item => item.state === "draft").flatMap(item => item.caseIds));
    const byCase = new Map();
    for (const row of current) {
      if (row.state !== "qualifies") continue;
      const item = caseById.get(row.caseId);
      if (!item || item.supportStatus !== "unreported" || alreadyDrafted.has(item.caseId)) continue;
      const previous = byCase.get(item.caseId);
      if (!previous || row.reportingDate > previous.reportingDate) byCase.set(item.caseId, { ...row, firstOccurrence: item.firstOccurrence, latestOccurrence: item.latestOccurrence });
    }
    if (!byCase.size) return [];
    if (priorDrafts.some(item => item.kind === "initial" && item.state === "draft" && item.reportingDate === run.reportingDate)) {
      await store.markDraftsStaleForDate({ tenantId, reportingDate: run.reportingDate });
      return [];
    }
    const rows = [...byCase.values()];
    const template = buildRewardSupportDraft({ reportingDate: run.reportingDate, reportingDates: rows.map(row => row.reportingDate), observedAt, caseCount: rows.length, settings });
    const draft = await store.createDraft({
      tenantId, reportingDate: run.reportingDate, kind: "initial", ...template,
      uptimeThresholdBasisPoints: settings.uptimeThresholdBasisPoints,
      rewardThresholdMicros: settings.rewardThresholdMicros,
      caseIds: [...byCase.keys()], evidence: rows, createdAt: observedAt, updatedAt: observedAt,
    });
    return [draft];
  }

  async function processWork(workId, options = {}) {
    const found = await store.getWork({ workId });
    if (!found) return { state: "missing" };
    if (["completed", "partial", "failed", "paused"].includes(found.state)) return { state: found.state };
    const claimToken = makeId("claim");
    const claimed = await store.claimWork({ workId, claimToken, now: now(), claimExpiresAt: new Date(new Date(at()).getTime() + CLAIM_MS).toISOString() });
    if (!claimed) return { state: "busy" };
    const work = claimed;
    const run = await store.getRun({ tenantId: work.tenantId, runId: work.runId });
    if (!run) {
      await store.updateWork({ workId, claimToken, patch: { state: "failed", failureCode: "AUTOMATION_RUN_NOT_FOUND" } });
      return { state: "failed", code: "AUTOMATION_RUN_NOT_FOUND" };
    }
    try {
      if (work.kind === "reward_review" && !semanticsVerified) {
        await store.updateRun({ tenantId: work.tenantId, runId: work.runId, patch: { state: "paused", errorCode: REWARD_REVIEW_PROVIDER_GATE_CODE, finishedAt: at() } });
        await store.updateWork({ workId, claimToken, patch: { state: "paused", failureCode: REWARD_REVIEW_PROVIDER_GATE_CODE } });
        return { state: "paused", code: REWARD_REVIEW_PROVIDER_GATE_CODE };
      }
      const session = await sessionFor(work.tenantId);
      if (work.kind === "message_triage") return await processMessageWork(work, session);
      const configured = await preferences(work.tenantId);
      const settings = {
        uptimeThresholdBasisPoints: run.uptimeThresholdBasisPoints ?? configured.uptimeThresholdBasisPoints,
        rewardThresholdMicros: run.rewardThresholdMicros ?? configured.rewardThresholdMicros,
      };
      return await processRewardBatch(work, session, settings, options);
    } catch (error) {
      if (options.signal?.aborted) {
        await store.updateWork({ workId, claimToken, patch: { state: "retry", availableAt: at(), failureCode: null } });
        return { state: "retry", delaySeconds: 60 };
      }
      if (isReconnectError(error)) return pauseForReconnect(work, error);
      if (isRateLimited(error)) return retryAfterRateLimit(work, error);
      if (work.kind === "message_triage" && providerCode(error) === "MESSAGE_SCAN_ALREADY_RUNNING") return retryAfterMessageConflict(work, error);
      const code = providerCode(error);
      const current = await store.countRunLicenses({ tenantId: work.tenantId, runId: work.runId }).catch(() => null);
      const terminalState = current && current.completed > 0 ? "partial" : "failed";
      await store.updateRun({ tenantId: work.tenantId, runId: work.runId, patch: { state: terminalState, errorCode: code, finishedAt: at() } });
      await store.updateWork({ workId, claimToken, patch: { state: terminalState, failureCode: code } });
      return { state: terminalState, code, status: statusOf(error) };
    }
  }

  async function runStatus({ tenantId } = {}) {
    const [settings, recent] = await Promise.all([preferences(tenantId), store.listRuns({ tenantId, limit: 50 })]);
    const connected = await requireTenantSession(tenantId).then(() => true).catch(() => false);
    const rewardRun = recent.find(run => run.kind === "reward_review") ?? null;
    const messageRun = recent.find(run => run.kind === "message_triage") ?? null;
    const lastSuccess = recent.find(run => run.state === "completed") ?? null;
    const nowValue = now();
    const rewardEnabled = settings.rewardReviewEnabled && semanticsVerified;
    const nextRewardRun = rewardEnabled ? nextCentralSchedule(nowValue, 8) : null;
    const nextMessageCandidates = settings.messageTriageEnabled ? [nextCentralSchedule(nowValue, 8), nextCentralSchedule(nowValue, 20)].sort() : [];
    return {
      preferences: settings,
      providerSemanticsVerified: semanticsVerified,
      providerGateCode: semanticsVerified ? null : REWARD_REVIEW_PROVIDER_GATE_CODE,
      connectionStatus: connected ? "connected" : "reconnect_required",
      lastSuccessfulRun: lastSuccess,
      nextRewardRun,
      nextMessageRun: nextMessageCandidates[0] ?? null,
      latestRewardRun: rewardRun,
      latestMessageRun: messageRun,
      recentRuns: recent,
    };
  }

  async function updatePreferences({ tenantId, value } = {}) {
    if (value?.rewardReviewEnabled === true && !semanticsVerified && !(await preferences(tenantId)).rewardReviewEnabled) {
      throw new ProviderError(REWARD_REVIEW_PROVIDER_GATE_CODE, 409);
    }
    return store.updatePreferences({ tenantId, value });
  }

  async function manualRun({ tenantId, kind, subjectId } = {}) {
    if (!["reward_review", "message_triage"].includes(kind)) throw new ProviderError("AUTOMATION_KIND_INVALID", 400);
    const nowStamp = at();
    const scheduleKey = `manual:${kind}:${nowStamp}:${makeId("request")}`;
    return launch({ tenantId, kind, scheduleKey, reportingDate: kind === "reward_review" ? previousUtcDay(now()) : null, startedBy: subjectId ?? "operator" });
  }

  async function retryRun({ tenantId, runId, subjectId } = {}) {
    const prior = await store.getRun({ tenantId, runId });
    if (!prior) throw new ProviderError("AUTOMATION_RUN_NOT_FOUND", 404);
    if (!["partial", "failed", "paused"].includes(prior.state)) throw new ProviderError("AUTOMATION_RUN_NOT_RETRYABLE", 409);
    if (prior.kind === "reward_review" && !semanticsVerified) throw new ProviderError(REWARD_REVIEW_PROVIDER_GATE_CODE, 409);
    return launch({ tenantId, kind: prior.kind, scheduleKey: `retry:${runId}:${at()}:${makeId("retry")}`, reportingDate: prior.reportingDate, startedBy: subjectId ?? "operator" });
  }

  async function dispatchDueWorkFromCron({ scheduledTime = now() } = {}) {
    return dispatchScheduled({ scheduledTime });
  }

  async function onSignIn({ tenantId, subjectId } = {}) { return onSignInInternal({ tenantId, subjectId }); }

  async function onSignInInternal({ tenantId, subjectId } = {}) {
    const settings = await preferences(tenantId);
    let resumed = 0;
    for (const item of await store.listWorkForTenant({ tenantId, limit: 500 })) {
      if (item.state === "paused" || item.state === "retry") {
        const resumedWork = await store.resumeWork({ tenantId, workId: item.workId, availableAt: now() });
        if (!resumedWork || resumedWork.state !== "queued") continue;
        resumed += 1;
        if (sendQueue) await sendQueue({ workId: resumedWork.workId });
        else await enqueue(resumedWork);
      } else if (["queued", "running"].includes(item.state)) resumed += 1;
    }
    let catchupRuns = 0;
    const utcDate = new Date(now()).toISOString().slice(0, 10);
    if (settings.messageTriageEnabled) {
      const created = await createRun({ tenantId, kind: "message_triage", scheduleKey: `messages:signin:${utcDate}`, startedBy: subjectId ?? "automation" });
      if (created.work) { catchupRuns += 1; await enqueue(created.work); }
    }
    if (settings.rewardReviewEnabled && semanticsVerified) {
      for (const reportingDate of missedRewardDates(now(), 7)) {
        const created = await createRun({ tenantId, kind: "reward_review", scheduleKey: `reward:signin:${reportingDate}`, reportingDate, startedBy: subjectId ?? "automation" });
        if (created.work) { catchupRuns += 1; await enqueue(created.work); }
      }
    }
    return { resumed, catchupRuns };
  }

  async function listCases({ tenantId, state } = {}) { return store.listCases({ tenantId, state, limit: 5000 }); }
  async function reviewSummary({ tenantId } = {}) {
    const [openCaseCount, unreportedCaseCount, waitingForSupportCount, status] = await Promise.all([
      store.countCases({ tenantId, state: "open" }),
      store.countCases({ tenantId, state: "open", supportStatus: "unreported" }),
      store.countCases({ tenantId, state: "open", supportStatus: "waiting" }),
      runStatus({ tenantId }),
    ]);
    return { openCaseCount, unreportedCaseCount, waitingForSupportCount, latestRun: status.latestRewardRun, providerSemanticsVerified: semanticsVerified, providerGateCode: status.providerGateCode };
  }
  async function getCase({ tenantId, caseId } = {}) {
    const item = await store.getCase({ tenantId, caseId });
    if (!item) throw new ProviderError("REWARD_REVIEW_CASE_NOT_FOUND", 404);
    const evidence = await store.listEvidence({ tenantId, caseId });
    const history = evidence.map(row => ({ ...row, firstOccurrence: item.firstOccurrence, latestOccurrence: item.latestOccurrence }));
    return { ...item, evidence: history, latestEvidence: history.at(-1) ?? null };
  }
  async function updateCase({ tenantId, caseId, patch } = {}) {
    const item = await store.updateCase({ tenantId, caseId, patch });
    if (!item) throw new ProviderError("REWARD_REVIEW_CASE_NOT_FOUND", 404);
    if (patch.state && patch.state !== "open") await store.markDraftsStaleForCase({ tenantId, caseId });
    return item;
  }

  async function generateDraft({ tenantId, action = "generate", draftId = null, caseIds = [] } = {}) {
    if (!["generate", "regenerate", "follow_up"].includes(action)) throw new ProviderError("REWARD_REVIEW_DRAFT_ACTION_INVALID", 400);
    const previous = draftId ? await store.getDraft({ tenantId, draftId }) : null;
    if (draftId && !previous) throw new ProviderError("REWARD_REVIEW_DRAFT_NOT_FOUND", 404);
    if (action === "regenerate" && !previous) throw new ProviderError("REWARD_REVIEW_DRAFT_NOT_FOUND", 404);
    if (action === "regenerate" && previous.state !== "draft") throw new ProviderError("REWARD_REVIEW_DRAFT_SENT_IMMUTABLE", 409);

    const [allCases, recentRewardRuns] = await Promise.all([
      store.listCases({ tenantId, state: "open", limit: 5000 }),
      store.listRuns({ tenantId, kind: "reward_review", limit: 50 }),
    ]);
    const latestRun = recentRewardRuns.find(run => run.state === "completed" || run.state === "partial");
    const reportingDate = previous?.reportingDate ?? latestRun?.reportingDate ?? previousUtcDay(now());
    const sourceRun = recentRewardRuns.find(run => run.reportingDate === reportingDate && (run.state === "completed" || run.state === "partial")) ?? latestRun;
    const requested = new Set(action === "regenerate" ? previous.caseIds : caseIds);

    if (action === "generate") {
      const drafts = await store.listDrafts({ tenantId, reportingDate, limit: 200 });
      const existingUnsent = drafts.find(item => item.kind === "initial" && item.state === "draft");
      if (existingUnsent) return store.getDraft({ tenantId, draftId: existingUnsent.draftId });
    }

    let eligible = allCases.filter(item => item.state === "open");
    if (action === "follow_up") {
      eligible = eligible.filter(item => requested.has(item.caseId) && item.supportStatus !== "unreported");
    } else if (action === "regenerate") {
      eligible = eligible.filter(item => requested.has(item.caseId) || item.supportStatus === "unreported");
    } else {
      eligible = eligible.filter(item => item.supportStatus === "unreported" && (!requested.size || requested.has(item.caseId)));
    }
    if (!eligible.length) throw new ProviderError("REWARD_REVIEW_DRAFT_HAS_NO_CASES", 409);

    const caseRows = await Promise.all(eligible.map(async item => ({ item, rows: await store.listEvidence({ tenantId, caseId: item.caseId }) })));
    const prepared = caseRows.flatMap(({ item, rows }) => {
      const valid = rows.filter(row => row.state !== "not_evaluated");
      valid.sort((a, b) => b.reportingDate.localeCompare(a.reportingDate) || b.observedAt.localeCompare(a.observedAt));
      const latestByDate = valid.filter((row, index) => valid.findIndex(item => item.reportingDate === row.reportingDate) === index);
      const selectedRow = action === "follow_up"
        ? latestByDate[0]
        : latestByDate.find(row => row.reportingDate <= reportingDate && row.state === "qualifies");
      if (action !== "follow_up" && selectedRow?.state !== "qualifies") return [];
      return selectedRow ? [{ item, row: { ...selectedRow, firstOccurrence: item.firstOccurrence, latestOccurrence: item.latestOccurrence } }] : [];
    });
    if (!prepared.length) throw new ProviderError("REWARD_REVIEW_DRAFT_HAS_NO_EVIDENCE", 409);

    const configured = await preferences(tenantId);
    const settings = {
      uptimeThresholdBasisPoints: sourceRun?.uptimeThresholdBasisPoints ?? previous?.uptimeThresholdBasisPoints ?? configured.uptimeThresholdBasisPoints,
      rewardThresholdMicros: sourceRun?.rewardThresholdMicros ?? previous?.rewardThresholdMicros ?? configured.rewardThresholdMicros,
    };
    const template = buildRewardSupportDraft({ reportingDate, reportingDates: prepared.map(({ row }) => row.reportingDate), observedAt: at(), caseCount: prepared.length, settings });
    const followUp = action === "follow_up";
    const subject = followUp ? `Follow-up: ${template.subject}` : template.subject;
    const body = followUp
      ? `Hello Unetwork Support,\nThis is a manual follow-up regarding ${prepared.length} licenses previously reported for ${reportingDate}. Please review the attached updated evidence and advise whether any action is needed. These amounts may still update.`
      : template.body;
    return store.createDraft({
      tenantId, reportingDate, kind: followUp ? "follow_up" : "initial",
      uptimeThresholdBasisPoints: settings.uptimeThresholdBasisPoints,
      rewardThresholdMicros: settings.rewardThresholdMicros,
      recipient: previous?.recipient ?? template.recipient,
      subject, body, caseIds: prepared.map(({ item }) => item.caseId), evidence: prepared.map(({ row }) => row),
      createdAt: at(), updatedAt: at(),
    });
  }

  async function updateDraft({ tenantId, draftId, patch } = {}) {
    const updated = await store.updateDraft({ tenantId, draftId, patch });
    if (!updated) throw new ProviderError("REWARD_REVIEW_DRAFT_NOT_FOUND", 404);
    return updated;
  }
  async function getDraft({ tenantId, draftId } = {}) {
    const draft = await store.getDraft({ tenantId, draftId });
    if (!draft) throw new ProviderError("REWARD_REVIEW_DRAFT_NOT_FOUND", 404);
    return draft;
  }
  async function listDrafts({ tenantId, reportingDate } = {}) { return store.listDrafts({ tenantId, reportingDate, limit: 200 }); }
  async function markDraftSent({ tenantId, draftId, subjectId } = {}) {
    const result = await store.markDraftSent({ tenantId, draftId, subjectId, markedAt: now() });
    if (!result) throw new ProviderError("REWARD_REVIEW_DRAFT_NOT_FOUND", 404);
    return result;
  }
  async function exportDraft({ tenantId, draftId } = {}) {
    const draft = await store.getDraft({ tenantId, draftId });
    if (!draft) throw new ProviderError("REWARD_REVIEW_DRAFT_NOT_FOUND", 404);
    return rewardEvidenceCsv(draft.evidence);
  }

  return Object.freeze({
    providerSemanticsVerified: semanticsVerified,
    getPreferences: preferences,
    updatePreferences,
    runStatus,
    manualRun,
    retryRun,
    processWork,
    dispatchDueWorkFromCron,
    onSignIn,
    listCases,
    reviewSummary,
    getCase,
    updateCase,
    generateDraft,
    getDraft,
    listDrafts,
    updateDraft,
    markDraftSent,
    exportDraft,
    store,
  });
}

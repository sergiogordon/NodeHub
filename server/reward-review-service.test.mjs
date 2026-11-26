import assert from "node:assert/strict";
import test from "node:test";
import { ProviderError } from "./provider-http.mjs";
import { createRewardReviewService } from "./reward-review-service.mjs";
import { createRewardReviewStore } from "./reward-review-store.mjs";
import { rewardReviewDateWindow } from "./reward-review.mjs";

const TENANT = "acct_" + "a".repeat(32);
const REPORT_DATE = "2026-09-22";
const START = Date.parse("2026-09-23T13:05:00.000Z");

function makeService({ ids = [], history, queue = false, semanticsVerified = true, clock = { value: START }, session = { available: true }, readIdentities, messageResults = [], persistMessageScan = async () => {} } = {}) {
  const store = createRewardReviewStore({ now: () => clock.value });
  const queued = [];
  let activeReads = 0;
  let maximumReads = 0;
  let historyReads = 0;
  const messageRuns = [];
  const service = createRewardReviewService({
    store,
    messageScan: {
      start: value => {
        messageRuns.push(value);
        return { result: Promise.resolve(messageResults[messageRuns.length - 1] ?? { run: { runId: "source-run-1", state: "completed", failureCount: 0, errorCode: null } }) };
      },
    },
    requireTenantSession: async tenantId => {
      if (!session.available) throw new ProviderError("SESSION_EXPIRED", 401);
      return { tenantId, subjectId: "subject-1" };
    },
    authorizeAccount: () => {},
    readLicenseIdentities: async () => readIdentities ? readIdentities() : ids,
    readLicenseDailyHistory: async (_session, range) => {
      activeReads += 1;
      historyReads += 1;
      maximumReads = Math.max(maximumReads, activeReads);
      try {
        await Promise.resolve();
        return await history(range);
      } finally {
        activeReads -= 1;
      }
    },
    sendQueue: queue ? async message => { queued.push(message); } : null,
    persistMessageScan,
    semanticsVerified,
    now: () => clock.value,
  });
  return { service, store, queued, clock, session, metrics: () => ({ activeReads, maximumReads, historyReads, messageRuns }) };
}

function dateHistory({ amount = "20000", uptime = 0.95, omit = new Set() } = {}) {
  return async ({ licenseId, startDate, endDate }) => {
    const output = [];
    const date = new Date(startDate + "T00:00:00.000Z");
    const last = new Date(endDate + "T00:00:00.000Z");
    while (date <= last) {
      const reportingDate = date.toISOString().slice(0, 10);
      if (!omit.has(licenseId + ":" + reportingDate)) output.push({ date: reportingDate, uptime, sumMicros: amount });
      date.setUTCDate(date.getUTCDate() + 1);
    }
    return output;
  };
}

async function enableRewardReview(service) {
  return service.updatePreferences({ tenantId: TENANT, value: {
    rewardReviewEnabled: true,
    messageTriageEnabled: false,
    uptimeThresholdBasisPoints: 9000,
    rewardThresholdMicros: "10000",
  } });
}

test("unrelated preference updates preserve the saved broadcast flags", async () => {
  const { service } = makeService();
  await service.updatePreferences({ tenantId: TENANT, value: {
    rewardReviewEnabled: false, messageTriageEnabled: false,
    grokBroadcastEnabled: true, grokBroadcastPaused: true,
  } });
  const updated = await service.updatePreferences({ tenantId: TENANT, value: {
    rewardReviewEnabled: true, messageTriageEnabled: false,
  } });
  assert.equal(updated.grokBroadcastEnabled, true);
  assert.equal(updated.grokBroadcastPaused, true);
});

test("completed scans persist exact cases, draft edits, corrections, and marked-sent snapshots", async () => {
  const ids = ["license_qualifies", "license_exact_uptime", "license_exact_reward", "license_sparse"].map((id, index) => ({ id, alias: "License " + index }));
  const rows = new Map();
  const dates = rewardReviewDateWindow(REPORT_DATE);
  for (const { id } of ids) for (const reportingDate of dates) rows.set(id + ":" + reportingDate, { date: reportingDate, uptime: 0.95, sumMicros: "20000" });
  rows.set("license_qualifies:" + REPORT_DATE, { date: REPORT_DATE, uptime: 0.9001, sumMicros: "9000" });
  rows.set("license_exact_uptime:" + REPORT_DATE, { date: REPORT_DATE, uptime: 0.9, sumMicros: "0" });
  rows.set("license_exact_reward:" + REPORT_DATE, { date: REPORT_DATE, uptime: 0.95, sumMicros: "10000" });
  rows.delete("license_sparse:" + REPORT_DATE);
  const fixture = makeService({ ids, history: async range => {
    const values = await dateHistory({})({ licenseId: range.licenseId, startDate: range.startDate, endDate: range.endDate });
    return values.map(row => rows.get(range.licenseId + ":" + row.date)).filter(Boolean);
  } });
  await enableRewardReview(fixture.service);

  const firstRun = await fixture.service.manualRun({ tenantId: TENANT, kind: "reward_review", subjectId: "subject-1" });
  assert.equal(firstRun.state, "partial");
  assert.equal(firstRun.reportingDate, REPORT_DATE);
  assert.equal(firstRun.totalLicenses, 4);
  assert.equal(firstRun.evaluatedCount, 15);
  assert.equal(firstRun.notEvaluatedCount, 1);
  assert.equal(firstRun.qualifyingCount, 1);
  assert.equal(firstRun.uptimeThresholdBasisPoints, 9000);
  assert.equal(firstRun.rewardThresholdMicros, "10000");

  const cases = await fixture.service.listCases({ tenantId: TENANT, state: "open" });
  assert.equal(cases.length, 1);
  assert.equal(cases[0].latestEvidence.state, "qualifies");
  assert.equal(cases[0].latestEvidence.ownerRewardMicros, "9000");
  assert.equal(cases[0].latestEvidence.rewardThresholdMicros, "10000");

  const drafts = await fixture.service.listDrafts({ tenantId: TENANT, reportingDate: REPORT_DATE });
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0].caseCount, 1);
  assert.equal(drafts[0].evidence[0].ownerRewardMicros, "9000");
  assert.equal(drafts[0].uptimeThresholdBasisPoints, 9000);
  assert.match(drafts[0].body, /reported owner rewards below \$0\.01/);
  assert.match(await fixture.service.exportDraft({ tenantId: TENANT, draftId: drafts[0].draftId }), /0\.009000,9000,90\.00,0\.010000/);
  assert.equal((await fixture.service.generateDraft({ tenantId: TENANT, action: "generate" })).draftId, drafts[0].draftId);

  await fixture.service.updateDraft({ tenantId: TENANT, draftId: drafts[0].draftId, patch: { subject: "Operator-edited subject" } });
  rows.set("license_qualifies:" + REPORT_DATE, { date: REPORT_DATE, uptime: 0.91, sumMicros: "8000" });
  fixture.clock.value += 60000;
  await fixture.service.manualRun({ tenantId: TENANT, kind: "reward_review", subjectId: "subject-1" });
  const edited = await fixture.service.getDraft({ tenantId: TENANT, draftId: drafts[0].draftId });
  assert.equal(edited.subject, "Operator-edited subject");
  assert.equal(edited.evidenceStale, true);
  assert.equal(edited.evidence[0].ownerRewardMicros, "9000");

  const regenerated = await fixture.service.generateDraft({ tenantId: TENANT, action: "regenerate", draftId: drafts[0].draftId });
  assert.equal(regenerated.version, 2);
  assert.equal(regenerated.evidence[0].ownerRewardMicros, "8000");
  const sent = await fixture.service.markDraftSent({ tenantId: TENANT, draftId: regenerated.draftId, subjectId: "subject-1" });
  assert.equal(sent.state, "marked_sent");
  assert.equal(sent.markedSentBy, "subject-1");
  assert.equal((await fixture.service.getCase({ tenantId: TENANT, caseId: cases[0].caseId })).supportStatus, "waiting");

  rows.set("license_qualifies:" + REPORT_DATE, { date: REPORT_DATE, uptime: 0.95, sumMicros: "20000" });
  fixture.clock.value += 60000;
  await fixture.service.manualRun({ tenantId: TENANT, kind: "reward_review", subjectId: "subject-1" });
  const latestCase = await fixture.service.getCase({ tenantId: TENANT, caseId: cases[0].caseId });
  assert.equal(latestCase.measuredRecovery, "recovered");
  assert.equal(latestCase.latestEvidence.state, "recovered");
  assert.equal(latestCase.supportStatus, "waiting");
  assert.equal((await fixture.service.getDraft({ tenantId: TENANT, draftId: sent.draftId })).evidence[0].ownerRewardMicros, "8000");

  const followUp = await fixture.service.generateDraft({ tenantId: TENANT, action: "follow_up", caseIds: [cases[0].caseId] });
  assert.equal(followUp.kind, "follow_up");
  assert.match(followUp.body, /manual follow-up/);
  assert.match(followUp.body, /These amounts may still update/);
  assert.equal(fixture.metrics().messageRuns.length, 0);
});

test("a late qualifying record from the three-day refresh enters the next morning draft", async () => {
  let lateAdjustment = false;
  const fixture = makeService({
    ids: [{ id: "license_late", alias: "Late license" }, { id: "license_current", alias: "Current license" }],
    history: async range => (await dateHistory({})(range)).map(row => lateAdjustment && ((range.licenseId === "license_late" && row.date === REPORT_DATE) || (range.licenseId === "license_current" && row.date === "2026-09-23"))
      ? { ...row, sumMicros: "9000" }
      : row),
  });
  await enableRewardReview(fixture.service);
  const first = await fixture.service.manualRun({ tenantId: TENANT, kind: "reward_review" });
  assert.equal(first.state, "completed");
  assert.equal((await fixture.service.listCases({ tenantId: TENANT, state: "open" })).length, 0);

  lateAdjustment = true;
  fixture.clock.value = Date.parse("2026-09-24T13:05:00.000Z");
  const second = await fixture.service.manualRun({ tenantId: TENANT, kind: "reward_review" });
  assert.equal(second.reportingDate, "2026-09-23");
  const drafts = await fixture.service.listDrafts({ tenantId: TENANT, reportingDate: second.reportingDate });
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0].caseCount, 2);
  assert.deepEqual(drafts[0].evidence.map(row => row.reportingDate).sort(), [REPORT_DATE, "2026-09-23"]);
  assert.match(drafts[0].body, /for UTC reporting dates 2026-09-22, 2026-09-23/);
  assert.equal((await fixture.service.generateDraft({ tenantId: TENANT, action: "generate" })).draftId, drafts[0].draftId);
});

test("a schema-invalid license stays not evaluated while valid findings remain available", async () => {
  const fixture = makeService({
    ids: [{ id: "license_invalid", alias: "Invalid history" }, { id: "license_valid", alias: "Valid history" }],
    history: async range => {
      if (range.licenseId === "license_invalid") throw new ProviderError("PROVIDER_SCHEMA_INVALID", 502);
      return dateHistory({ amount: "9000" })(range);
    },
  });
  await enableRewardReview(fixture.service);
  const run = await fixture.service.manualRun({ tenantId: TENANT, kind: "reward_review" });
  assert.equal(run.state, "partial");
  assert.equal(run.totalLicenses, 2);
  assert.equal(run.evaluatedCount, 4);
  assert.equal(run.notEvaluatedCount, 4);
  assert.equal(run.qualifyingCount, 4);
  assert.equal((await fixture.service.listCases({ tenantId: TENANT, state: "open" })).length, 1);
  const drafts = await fixture.service.listDrafts({ tenantId: TENANT, reportingDate: REPORT_DATE });
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0].caseCount, 1);
  assert.equal(drafts[0].evidence[0].licenseId, "license_valid");
});

test("provider history reads stay at two concurrent while evaluating two thousand licenses", async () => {
  const ids = Array.from({ length: 2000 }, (_, index) => ({ id: "license_" + String(index).padStart(4, "0"), alias: null }));
  const fixture = makeService({ ids, history: dateHistory() });
  await enableRewardReview(fixture.service);
  const run = await fixture.service.manualRun({ tenantId: TENANT, kind: "reward_review", subjectId: "subject-1" });
  assert.equal(run.state, "completed");
  assert.equal(run.totalLicenses, 2000);
  assert.equal(run.evaluatedCount, 8000);
  assert.equal(run.notEvaluatedCount, 0);
  assert.equal(fixture.metrics().historyReads, 2000);
  assert.equal(fixture.metrics().maximumReads, 2);
});

test("queue claims deduplicate delivery and an interrupted scan resumes from saved license progress", async () => {
  const ids = Array.from({ length: 45 }, (_, index) => ({ id: "resume_" + String(index).padStart(3, "0"), alias: null }));
  let releaseReads;
  let signalRead;
  const release = new Promise(resolve => { releaseReads = resolve; });
  const firstRead = new Promise(resolve => { signalRead = resolve; });
  let pauseFirstBatch = true;
  const history = async range => {
    if (pauseFirstBatch) {
      signalRead();
      await release;
    }
    return dateHistory() (range);
  };
  const fixture = makeService({ ids, history, queue: true });
  await enableRewardReview(fixture.service);
  const queuedRun = await fixture.service.manualRun({ tenantId: TENANT, kind: "reward_review", subjectId: "subject-1" });
  const workId = fixture.queued[0].workId;
  const firstProcessing = fixture.service.processWork(workId);
  await firstRead;
  assert.equal((await fixture.service.processWork(workId)).state, "busy");
  pauseFirstBatch = false;
  releaseReads();
  assert.equal((await firstProcessing).state, "rescheduled");

  const partial = await fixture.store.getRun({ tenantId: TENANT, runId: queuedRun.runId });
  assert.equal(partial.evaluatedCount, 80);
  const persisted = await fixture.store.countRunLicenses({ tenantId: TENANT, runId: queuedRun.runId });
  assert.equal(persisted.completed, 20);
  assert.equal(persisted.pending, 25);

  let result = { state: "rescheduled" };
  while (result.state === "rescheduled") result = await fixture.service.processWork(workId);
  assert.equal(result.state, "completed");
  const completed = await fixture.store.getRun({ tenantId: TENANT, runId: queuedRun.runId });
  assert.equal(completed.evaluatedCount, 180);
  assert.equal(completed.totalLicenses, 45);
  const beforeDuplicate = fixture.metrics().historyReads;
  assert.equal((await fixture.service.processWork(workId)).state, "completed");
  assert.equal(fixture.metrics().historyReads, beforeDuplicate);
  assert.equal(fixture.metrics().maximumReads, 2);
});

test("authorization expiry pauses work and sign-in resumes it without refreshing credentials", async () => {
  const fixture = makeService({ ids: [{ id: "license_one", alias: null }], history: dateHistory(), queue: true });
  const run = await fixture.service.manualRun({ tenantId: TENANT, kind: "reward_review", subjectId: "subject-1" });
  const workId = fixture.queued[0].workId;
  fixture.session.available = false;
  assert.deepEqual(await fixture.service.processWork(workId), { state: "paused", code: "RECONNECT_TO_CONTINUE" });
  const paused = await fixture.store.getRun({ tenantId: TENANT, runId: run.runId });
  assert.equal(paused.state, "paused");
  assert.equal(paused.errorCode, "RECONNECT_TO_CONTINUE");
  assert.equal(fixture.metrics().historyReads, 0);
  fixture.session.available = true;
  const result = await fixture.service.onSignIn({ tenantId: TENANT, subjectId: "subject-1" });
  assert.equal(result.resumed, 1);
  assert.equal(fixture.queued.at(-1).workId, workId);
  assert.equal((await fixture.store.getWork({ workId })).state, "queued");
});

test("unverified provider semantics block reward opt-in and evaluation", async () => {
  const fixture = makeService({ ids: [{ id: "license_one", alias: null }], history: dateHistory(), semanticsVerified: false });
  await assert.rejects(enableRewardReview(fixture.service), { code: "REWARD_PROVIDER_RECORD_SEMANTICS_UNVERIFIED" });
  const run = await fixture.service.manualRun({ tenantId: TENANT, kind: "reward_review", subjectId: "subject-1" });
  assert.equal(run.state, "paused");
  assert.equal(run.errorCode, "REWARD_PROVIDER_RECORD_SEMANTICS_UNVERIFIED");
  assert.equal(fixture.metrics().historyReads, 0);
  assert.equal((await fixture.store.listWorkForTenant({ tenantId: TENANT })).length, 0);
  const status = await fixture.service.runStatus({ tenantId: TENANT });
  assert.equal(status.providerSemanticsVerified, false);
  assert.equal(status.providerGateCode, "REWARD_PROVIDER_RECORD_SEMANTICS_UNVERIFIED");
});

test("Central schedule keys and sign-in inbox catch-up are idempotent", async () => {
  const fixture = makeService({ history: dateHistory(), queue: true, semanticsVerified: false });
  await fixture.service.updatePreferences({ tenantId: TENANT, value: {
    rewardReviewEnabled: false, messageTriageEnabled: true,
    uptimeThresholdBasisPoints: 9000, rewardThresholdMicros: "10000",
  } });
  await fixture.service.dispatchDueWorkFromCron({ scheduledTime: "2026-09-23T13:45:00.000Z" });
  await fixture.service.dispatchDueWorkFromCron({ scheduledTime: "2026-09-23T13:50:00.000Z" });
  assert.equal((await fixture.store.listRuns({ tenantId: TENANT, kind: "message_triage" })).length, 1);
  assert.equal(fixture.queued.length, 1);
  await fixture.service.onSignIn({ tenantId: TENANT, subjectId: "subject-1" });
  await fixture.service.onSignIn({ tenantId: TENANT, subjectId: "subject-1" });
  assert.equal((await fixture.store.listRuns({ tenantId: TENANT, kind: "message_triage" })).length, 2);
  assert.equal(fixture.queued.length, 2);
});

test("scheduled message triage persists the unread cursor across bounded queue batches", async () => {
  const fixture = makeService({ queue: true, semanticsVerified: false, messageResults: [
    { run: { runId: "source-page-one", state: "partial", failureCount: 0, errorCode: "MORE_UNREAD_CONVERSATIONS" }, nextCursor: "conversation-08" },
    { run: { runId: "source-page-two", state: "completed", failureCount: 0, errorCode: null }, nextCursor: null },
  ] });
  const run = await fixture.service.manualRun({ tenantId: TENANT, kind: "message_triage", subjectId: "subject-1" });
  const workId = fixture.queued[0].workId;
  assert.deepEqual(await fixture.service.processWork(workId), { state: "rescheduled" });
  assert.equal((await fixture.store.getWork({ workId })).messageCursor, "conversation-08");
  assert.equal((await fixture.store.getWork({ workId })).attempts, 0);
  assert.equal((await fixture.store.getRun({ tenantId: TENANT, runId: run.runId })).state, "running");
  assert.equal((await fixture.service.processWork(workId)).state, "completed");
  assert.equal(fixture.metrics().messageRuns[1].context.messageCursor, "conversation-08");
  assert.equal((await fixture.store.getRun({ tenantId: TENANT, runId: run.runId })).state, "completed");

  const unavailable = makeService({ queue: true, messageResults: [
    { run: { runId: "source-unavailable", state: "failed", failureCount: 0, errorCode: "PROVIDER_RESPONSE_TOO_LARGE" }, nextCursor: null },
  ] });
  const failedRun = await unavailable.service.manualRun({ tenantId: TENANT, kind: "message_triage", subjectId: "subject-1" });
  assert.equal((await unavailable.service.processWork(unavailable.queued[0].workId)).state, "failed");
  assert.equal((await unavailable.store.getRun({ tenantId: TENANT, runId: failedRun.runId })).errorCode, "PROVIDER_RESPONSE_TOO_LARGE");
});

test("message automation is not completed before its source scan is durable", async () => {
  let releaseFlush;
  let enteredFlush;
  const flushGate = new Promise(resolve => { releaseFlush = resolve; });
  const entered = new Promise(resolve => { enteredFlush = resolve; });
  const fixture = makeService({ queue: true, persistMessageScan: () => { enteredFlush(); return flushGate; } });
  const run = await fixture.service.manualRun({ tenantId: TENANT, kind: "message_triage", subjectId: "subject-1" });
  const processing = fixture.service.processWork(fixture.queued[0].workId);
  await entered;
  assert.notEqual((await fixture.store.getRun({ tenantId: TENANT, runId: run.runId })).state, "completed");
  releaseFlush();
  assert.equal((await processing).state, "completed");
  assert.equal((await fixture.store.getRun({ tenantId: TENANT, runId: run.runId })).state, "completed");
});

test("rate limits persist exponential retry availability until the backoff expires", async () => {
  const clock = { value: START };
  let calls = 0;
  const fixture = makeService({
    ids: [{ id: "license_one", alias: null }], queue: true, clock,
    history: async range => {
      calls += 1;
      if (calls === 1) throw new ProviderError("UPSTREAM_RATE_LIMITED", 429);
      return dateHistory()(range);
    },
  });
  await enableRewardReview(fixture.service);
  const run = await fixture.service.manualRun({ tenantId: TENANT, kind: "reward_review", subjectId: "subject-1" });
  const workId = fixture.queued[0].workId;
  assert.deepEqual(await fixture.service.processWork(workId), { state: "retry", code: "UPSTREAM_RATE_LIMITED", delaySeconds: 15 });
  const retry = await fixture.store.getWork({ workId });
  assert.equal(retry.state, "retry");
  assert.equal(retry.availableAt, new Date(START + 15000).toISOString());
  assert.equal((await fixture.store.getRun({ tenantId: TENANT, runId: run.runId })).state, "running");
  assert.equal(fixture.queued.length, 1);
  clock.value += 15000;
  const result = await fixture.service.dispatchDueWorkFromCron({ scheduledTime: "2026-09-23T15:00:00.000Z" });
  assert.equal(result.requeued, 1);
  assert.equal(fixture.queued.length, 2);
});

test("concurrent unrelated preferences cannot undo a saved broadcast pause", async () => {
  for (const pauseFirst of [true, false]) {
    const store = createRewardReviewStore({ now: () => START });
    await store.updatePreferences({ tenantId: TENANT, value: { rewardReviewEnabled: false, messageTriageEnabled: false, grokBroadcastEnabled: true, grokBroadcastPaused: false } });
    const updates = [{ grokBroadcastPaused: true }, { messageTriageEnabled: true }];
    if (!pauseFirst) updates.reverse();
    await Promise.all(updates.map(value => store.updatePreferences({ tenantId: TENANT, value })));
    const saved = await store.getPreferences({ tenantId: TENANT });
    assert.equal(saved.grokBroadcastPaused, true);
    assert.equal(saved.grokBroadcastEnabled, true);
    assert.equal(saved.messageTriageEnabled, true);
  }
});

test("deadline checkpoints completed licenses and retries without progress (bug: a reschedule with zero progress)", async () => {
  const clock = { value: START };
  const ids = Array.from({ length: 6 }, (_, i) => ({ id: `deadline_${i}`, alias: null }));
  let persisted = 0;
  const seen = [];
  const fixture = makeService({ ids, clock, queue: true, persistMessageScan: async () => { persisted++; }, history: async range => {
    seen.push(range.licenseId);
    clock.value = START + 200000;
    return dateHistory()(range);
  } });
  await enableRewardReview(fixture.service);
  const run = await fixture.service.manualRun({ tenantId: TENANT, kind: "reward_review", subjectId: "subject-1" });
  const workId = fixture.queued[0].workId;
  assert.equal((await fixture.service.processWork(workId, { deadlineAt: START + 240000 })).state, "rescheduled");
  const checkpoint = await fixture.store.countRunLicenses({ tenantId: TENANT, runId: run.runId });
  assert.ok(checkpoint.completed > 0 && checkpoint.pending > 0);
  assert.ok(persisted > 0);
  const before = seen.length;
  assert.equal((await fixture.service.processWork(workId, { deadlineAt: clock.value + 10000 })).state, "retry");
  assert.equal(seen.length, before);
  clock.value = START;
  await fixture.service.processWork(workId, { deadlineAt: START + 240000 });
  assert.equal(new Set(seen).size, seen.length);
});

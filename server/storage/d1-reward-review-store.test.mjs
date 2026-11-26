import assert from "node:assert/strict";
import test from "node:test";
import { createD1RewardReviewStore } from "./d1-reward-review-store.mjs";
import { createSqliteD1 } from "./d1-sqlite-shim.mjs";
import { readMigrationSql } from "./migration-fixtures.mjs";

const NOW = Date.parse("2026-09-23T13:05:00.000Z");
const AT = new Date(NOW).toISOString();
const TENANT = "acct_" + "a".repeat(32);
const OTHER = "acct_" + "b".repeat(32);

function insertAccount(db, tenantId, nibble) {
  return db.prepare("INSERT INTO accounts (id, unetwork_subject, wallet_address, plan_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(tenantId, "subject-" + nibble, "0x" + nibble.repeat(40), "pilot", AT, AT).run();
}

test("D1 reward review store persists scoped runs, counters, evidence, drafts, and sent snapshots", async () => {
  const db = createSqliteD1();
  try {
    db.exec(readMigrationSql());
    await insertAccount(db, TENANT, "a");
    await insertAccount(db, OTHER, "b");
    const store = createD1RewardReviewStore({ db, now: () => NOW });
    const defaults = await store.getPreferences({ tenantId: TENANT });
    assert.equal(defaults.rewardReviewEnabled, false);
    assert.equal(defaults.messageTriageEnabled, false);
    const preferences = await store.updatePreferences({ tenantId: TENANT, value: {
      rewardReviewEnabled: true, messageTriageEnabled: true, grokBroadcastEnabled: true, grokBroadcastPaused: true,
      uptimeThresholdBasisPoints: 9050, rewardThresholdMicros: "9500",
    } });
    assert.equal(preferences.uptimeThresholdBasisPoints, 9050);
    const unrelatedUpdate = await store.updatePreferences({ tenantId: TENANT, value: { rewardReviewEnabled: false, messageTriageEnabled: false } });
    assert.equal(unrelatedUpdate.grokBroadcastEnabled, true);
    assert.equal(unrelatedUpdate.grokBroadcastPaused, true);
    assert.equal(unrelatedUpdate.uptimeThresholdBasisPoints, 9050);

    const run = await store.createRun({
      tenantId: TENANT, runId: "run-review-0001", kind: "reward_review", scheduleKey: "daily-reward:2026-09-22",
      reportingDate: "2026-09-22", uptimeThresholdBasisPoints: 9050, rewardThresholdMicros: "9500",
      state: "queued", startedBy: "subject-1", startedAt: AT, updatedAt: AT,
    });
    const duplicateRun = await store.createRun({
      tenantId: TENANT, runId: "run-review-duplicate", kind: "reward_review", scheduleKey: "daily-reward:2026-09-22",
      reportingDate: "2026-09-22", uptimeThresholdBasisPoints: 9050, rewardThresholdMicros: "9500",
      state: "queued", startedBy: "subject-1", startedAt: AT, updatedAt: AT,
    });
    assert.equal(duplicateRun.runId, run.runId);
    assert.equal(duplicateRun.rewardThresholdMicros, "9500");

    const work = await store.createWork({ tenantId: TENANT, runId: run.runId, kind: "reward_review", workId: "work-review-0001", availableAt: AT, createdAt: AT });
    const claim = await store.claimWork({ workId: work.workId, claimToken: "claim-one", now: NOW, claimExpiresAt: new Date(NOW + 60000).toISOString() });
    assert.equal(claim.state, "running");
    assert.equal(await store.claimWork({ workId: work.workId, claimToken: "claim-two", now: NOW, claimExpiresAt: new Date(NOW + 60000).toISOString() }), null);

    const secondRun = await store.createRun({
      tenantId: TENANT, runId: "run-review-0002", kind: "reward_review", scheduleKey: "manual:review:2",
      reportingDate: "2026-09-22", uptimeThresholdBasisPoints: 9050, rewardThresholdMicros: "9500",
      state: "queued", startedBy: "subject-1", startedAt: AT, updatedAt: AT,
    });
    const secondWork = await store.createWork({ tenantId: TENANT, runId: secondRun.runId, kind: "reward_review", workId: "work-review-0002", availableAt: AT, createdAt: AT });
    assert.equal(await store.claimWork({ workId: secondWork.workId, claimToken: "claim-three", now: NOW, claimExpiresAt: new Date(NOW + 60000).toISOString() }), null);
    await store.updateWork({ workId: work.workId, claimToken: "claim-one", patch: { state: "completed", attempts: 0, messageCursor: "conversation-08" } });
    assert.equal((await store.getWork({ workId: work.workId })).messageCursor, "conversation-08");
    assert.equal((await store.getWork({ workId: work.workId })).attempts, 0);
    assert.equal((await store.claimWork({ workId: secondWork.workId, claimToken: "claim-four", now: NOW, claimExpiresAt: new Date(NOW + 60000).toISOString() })).state, "running");

    await store.seedRunLicenses({ tenantId: TENANT, runId: run.runId, licenses: [{ id: "license_1", alias: "Alpha" }, { id: "license_2", alias: "Beta" }], updatedAt: AT });
    await store.completeRunLicense({ tenantId: TENANT, runId: run.runId, licenseId: "license_1", evaluatedCount: 4, qualifyingCount: 1 });
    await store.completeRunLicense({ tenantId: TENANT, runId: run.runId, licenseId: "license_2", state: "not_evaluated", failureCode: "PROVIDER_DAILY_READ_FAILED", notEvaluatedCount: 4 });
    const counts = await store.countRunLicenses({ tenantId: TENANT, runId: run.runId });
    assert.deepEqual(counts, { total: 2, pending: 0, completed: 1, notEvaluated: 1, evaluatedCount: 4, notEvaluatedCount: 4, qualifyingCount: 1 });

    const item = await store.createOrUpdateCase({ tenantId: TENANT, licenseId: "license_1", alias: "Alpha", occurrenceDate: "2026-09-22", now: NOW });
    const evidence = await store.addEvidence({
      tenantId: TENANT, runId: run.runId, caseId: item.caseId, licenseId: "license_1", alias: "Alpha",
      reportingDate: "2026-09-22", state: "qualifies", uptime: 0.91,
      uptimeThresholdBasisPoints: 9050, rewardThresholdMicros: "9500", ownerRewardMicros: "9000",
      observedAt: AT, createdAt: AT,
    });
    assert.equal(evidence.rewardThresholdMicros, "9500");
    assert.equal((await store.addEvidence({
      tenantId: TENANT, runId: run.runId, caseId: item.caseId, licenseId: "license_1", alias: "Alpha",
      reportingDate: "2026-09-22", state: "qualifies", uptime: 0.91,
      uptimeThresholdBasisPoints: 9050, rewardThresholdMicros: "9500", ownerRewardMicros: "7000",
      observedAt: AT, createdAt: AT,
    })).ownerRewardMicros, "9000");
    assert.equal((await store.listCases({ tenantId: TENANT }))[0].latestEvidence.uptimeThresholdBasisPoints, 9050);
    assert.equal((await store.listCases({ tenantId: OTHER })).length, 0);

    const draft = await store.createDraft({
      tenantId: TENANT, reportingDate: "2026-09-22", uptimeThresholdBasisPoints: 9050, rewardThresholdMicros: "9500",
      kind: "initial", recipient: "support@unetwork.io", subject: "Review requested", body: "Please review.",
      caseIds: [item.caseId], evidence: [{ ...evidence, firstOccurrence: item.firstOccurrence, latestOccurrence: item.latestOccurrence }],
      createdAt: AT, updatedAt: AT,
    });
    assert.equal(draft.evidenceCount, 1);
    assert.equal(draft.evidence[0].rewardThresholdMicros, "9500");
    assert.equal(await store.getDraft({ tenantId: OTHER, draftId: draft.draftId }), null);
    await store.updateDraft({ tenantId: TENANT, draftId: draft.draftId, patch: { subject: "Custom subject" } });
    const sent = await store.markDraftSent({ tenantId: TENANT, draftId: draft.draftId, subjectId: "subject-1", markedAt: NOW });
    assert.equal(sent.subject, "Custom subject");
    assert.equal(sent.state, "marked_sent");
    assert.equal((await store.getCase({ tenantId: TENANT, caseId: item.caseId })).supportStatus, "waiting");
    assert.equal(await store.markDraftsStaleForCase({ tenantId: TENANT, caseId: item.caseId }), 0);
    assert.equal((await store.getDraft({ tenantId: TENANT, draftId: draft.draftId })).evidenceStale, false);
  } finally {
    db.close();
  }
});

test("independent D1 preference writers preserve a concurrent broadcast pause", async () => {
  const db = createSqliteD1();
  try {
    db.exec(readMigrationSql());
    await insertAccount(db, TENANT, "a");
    const first = createD1RewardReviewStore({ db, now: () => NOW });
    const second = createD1RewardReviewStore({ db, now: () => NOW });
    for (const pauseFirst of [true, false]) {
      await first.updatePreferences({ tenantId: TENANT, value: { rewardReviewEnabled: false, messageTriageEnabled: false, grokBroadcastEnabled: true, grokBroadcastPaused: false } });
      const updates = [{ grokBroadcastPaused: true }, { messageTriageEnabled: true }];
      if (!pauseFirst) updates.reverse();
      await Promise.all(updates.map((value, index) => (index === 0 ? first : second).updatePreferences({ tenantId: TENANT, value })));
      const saved = await first.getPreferences({ tenantId: TENANT });
      assert.equal(saved.grokBroadcastPaused, true);
      assert.equal(saved.grokBroadcastEnabled, true);
      assert.equal(saved.messageTriageEnabled, true);
    }
  } finally { db.close(); }
});

async function wp1WorkFixture() {
  const db = createSqliteD1();
  db.exec(readMigrationSql());
  await insertAccount(db, TENANT, "a");
  await insertAccount(db, OTHER, "b");
  const store = createD1RewardReviewStore({ db, now: () => NOW });
  for (const suffix of ["old", "live", "poison"]) {
    const runId = `run-wp1-${suffix}`;
    const tenantId = suffix === "live" ? OTHER : TENANT;
    await store.createRun({ tenantId, runId, kind: "reward_review", scheduleKey: `manual:wp1:${suffix}`, reportingDate: "2026-09-22", uptimeThresholdBasisPoints: 9000, rewardThresholdMicros: "10000", state: "queued", startedBy: "test", startedAt: AT, updatedAt: AT });
    await store.createWork({ tenantId, runId, kind: "reward_review", workId: `work-wp1-${suffix}`, availableAt: AT, createdAt: AT });
  }
  await db.prepare("UPDATE automation_work_items SET state='running', claim_token='old', claim_expires_at=? WHERE work_id='work-wp1-old'").bind(new Date(NOW - 1).toISOString()).run();
  await db.prepare("UPDATE automation_work_items SET state='running', claim_token='live', claim_expires_at=? WHERE work_id='work-wp1-live'").bind(new Date(NOW + 60000).toISOString()).run();
  return { db, store };
}

test("sweep re-drives expired claims without touching live claims (bug: a stuck running row is never re-driven, or a live claim is clobbered)", async () => {
  const { db, store } = await wp1WorkFixture();
  try {
    await store.sweepExpiredClaims({ now: NOW });
    assert.equal((await store.getWork({ workId: "work-wp1-old" })).state, "retry");
    assert.equal((await store.getWork({ workId: "work-wp1-old" })).failureCode, "CLAIM_EXPIRED");
    assert.equal((await store.getWork({ workId: "work-wp1-live" })).claimToken, "live");
  } finally { db.close(); }
});

test("dead-letter marking fences claims and terminates repeated poison work (bug: poison reward work re-driven forever)", async () => {
  const { db, store } = await wp1WorkFixture();
  try {
    await store.markDeadLettered({ workId: "work-wp1-live", now: NOW });
    assert.equal((await store.getWork({ workId: "work-wp1-live" })).state, "running");
    await store.markDeadLettered({ workId: "work-wp1-old", now: NOW });
    const retry = await store.getWork({ workId: "work-wp1-old" });
    assert.equal(retry.failureCode, "DEAD_LETTERED");
    assert.equal(retry.availableAt, new Date(NOW + 3600000).toISOString());
    await db.prepare("UPDATE automation_work_items SET attempts=27 WHERE work_id='work-wp1-poison'").run();
    await store.markDeadLettered({ workId: "work-wp1-poison", now: NOW });
    assert.equal((await store.getWork({ workId: "work-wp1-poison" })).state, "failed");
  } finally { db.close(); }
});

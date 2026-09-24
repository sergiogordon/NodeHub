import assert from "node:assert/strict";
import test from "node:test";
import { createD1MessageScanStore } from "./d1-message-scan-store.mjs";
import { createSqliteD1 } from "./d1-sqlite-shim.mjs";
import { readMigrationSql } from "./migration-fixtures.mjs";

const KEY = "ab".repeat(32);

test("D1 message scan store round-trips runs and deduped items", async () => {
  const db = createSqliteD1();
  try {
    db.exec(readMigrationSql());
    const writer = createD1MessageScanStore({ db, storageKey: KEY });
    await writer.hydrate();
    const run = writer.createRun({ tenantId: "acct_scan", startedBy: "operator", runId: "scan-test-1" });
    writer.putItem({ tenantId: "acct_scan", runId: run.runId, candidate: { conversationId: "conversation-1", providerMessageId: "message-1", licenseId: "license-1", unreadCount: 2 }, state: "drafts_ready", summary: "Prepared", draft: "Reply" });
    writer.updateRun({ tenantId: "acct_scan", runId: run.runId, patch: { candidateCount: 1, processedCount: 1, draftCount: 1, state: "completed", coverage: { state: "partial", reason: "provider_partial" } } });
    await writer.flush();

    const reader = createD1MessageScanStore({ db, storageKey: KEY });
    await reader.hydrate();
    const status = reader.readRun({ tenantId: "acct_scan", runId: run.runId });
    assert.equal(status.state, "completed");
    assert.equal(status.coverage.state, "partial");
    assert.equal(reader.listItems({ tenantId: "acct_scan", runId: run.runId })[0].providerMessageId, "message-1");
    assert.equal(reader.listItems({ tenantId: "acct_other" }).length, 0);
  } finally {
    db.close();
  }
});

test("a warm isolate reads a scan completed by another isolate", async () => {
  const db = createSqliteD1();
  try {
    db.exec(readMigrationSql());
    const writer = createD1MessageScanStore({ db, storageKey: KEY });
    const reader = createD1MessageScanStore({ db, storageKey: KEY });
    await reader.hydrate();
    await writer.hydrate();
    const run = writer.createRun({ tenantId: "acct_scan", startedBy: "operator", runId: "scan-cross-isolate" });
    assert.equal((await writer.refreshRun({ tenantId: "acct_scan", runId: run.runId })).state, "running");
    await writer.flush();
    assert.throws(() => reader.readRun({ tenantId: "acct_scan", runId: run.runId }), /MESSAGE_SCAN_RUN_NOT_FOUND/);
    await reader.refreshRun({ tenantId: "acct_scan", runId: run.runId });
    assert.equal(reader.activeRun("acct_scan"), run.runId);
    writer.updateRun({ tenantId: "acct_scan", runId: run.runId, patch: { state: "completed", coverage: { state: "complete", source: "fixture" } } });
    assert.equal((await writer.refreshRun({ tenantId: "acct_scan", runId: run.runId })).state, "completed");
    await writer.flush();
    await reader.refreshActiveTenant({ tenantId: "acct_scan" });
    assert.equal(reader.activeRun("acct_scan"), null);
    assert.equal(reader.readRun({ tenantId: "acct_scan", runId: run.runId }).state, "completed");
  } finally { db.close(); }
});

test("overlapping D1 flushes commit snapshots in order and keep newer reads visible", async () => {
  const baseDb = createSqliteD1();
  let releaseFirstBatch;
  let announceFirstBatch;
  let batchCalls = 0;
  const firstBatchEntered = new Promise(resolve => { announceFirstBatch = resolve; });
  const firstBatchGate = new Promise(resolve => { releaseFirstBatch = resolve; });
  const db = {
    prepare: sql => baseDb.prepare(sql),
    exec: sql => baseDb.exec(sql),
    close: () => baseDb.close(),
    async batch(statements) {
      batchCalls += 1;
      if (batchCalls === 1) {
        announceFirstBatch();
        await firstBatchGate;
      }
      return baseDb.batch(statements);
    },
  };

  try {
    db.exec(readMigrationSql());
    const writer = createD1MessageScanStore({ db, storageKey: KEY });
    await writer.hydrate();
    const run = writer.createRun({ tenantId: "acct_scan", startedBy: "operator", runId: "scan-overlapping-flushes" });
    const firstFlush = writer.flush();
    await firstBatchEntered;

    writer.updateRun({ tenantId: "acct_scan", runId: run.runId, patch: { state: "completed", coverage: { state: "complete", source: "fixture" } } });
    const secondFlush = writer.flush();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(batchCalls, 1, "the newer batch waits for the older batch to commit");
    assert.equal((await writer.refreshRun({ tenantId: "acct_scan", runId: run.runId })).state, "completed");

    releaseFirstBatch();
    await Promise.all([firstFlush, secondFlush]);
    assert.equal(batchCalls, 2);

    const reader = createD1MessageScanStore({ db, storageKey: KEY });
    await reader.hydrate();
    assert.equal(reader.readRun({ tenantId: "acct_scan", runId: run.runId }).state, "completed");
  } finally {
    releaseFirstBatch?.();
    db.close();
  }
});

test("only an abandoned scheduled scan loses its durable active lock", async () => {
  const db = createSqliteD1();
  try {
    db.exec(readMigrationSql());
    const tenantId = "acct_" + "a".repeat(32);
    const old = "2026-09-23T12:00:00.000Z";
    const now = Date.parse("2026-09-23T12:05:00.000Z");
    const future = "2026-09-23T12:10:00.000Z";
    await db.prepare("INSERT INTO accounts (id, unetwork_subject, wallet_address, plan_id, created_at, updated_at) VALUES (?, 'subject', ?, 'pilot', ?, ?)")
      .bind(tenantId, "0x" + "a".repeat(40), old, old).run();
    await db.prepare("INSERT INTO automation_runs (tenant_id, run_id, kind, schedule_key, state, started_by, started_at, updated_at) VALUES (?, 'run-recovery', 'message_triage', 'manual:recovery', 'running', 'subject', ?, ?)")
      .bind(tenantId, old, old).run();
    await db.prepare("INSERT INTO automation_work_items (work_id, tenant_id, run_id, kind, state, claim_token, claim_expires_at, available_at, created_at, updated_at) VALUES ('work-recovery', ?, 'run-recovery', 'message_triage', 'running', 'claim-one', ?, ?, ?, ?)")
      .bind(tenantId, future, old, old, old).run();
    await db.prepare("INSERT INTO message_scan_runs (tenant_id, run_id, started_by, started_at, updated_at, state, mode, coverage_state) VALUES (?, 'scan-recovery', 'subject', ?, ?, 'running', 'scheduled', 'partial')")
      .bind(tenantId, old, old).run();
    const store = createD1MessageScanStore({ db, storageKey: KEY });
    await store.hydrate();
    assert.equal(await store.recoverStaleScheduledRun({ tenantId, now }), false);
    assert.equal(store.activeRun(tenantId), "scan-recovery");
    await db.prepare("UPDATE automation_work_items SET state = 'retry', claim_token = NULL, claim_expires_at = NULL WHERE work_id = 'work-recovery'").run();
    assert.equal(await store.recoverStaleScheduledRun({ tenantId, now }), true);
    assert.equal(store.activeRun(tenantId), null);
    assert.equal(store.readRun({ tenantId, runId: "scan-recovery" }).state, "failed");
    assert.equal((await db.prepare("SELECT coverage_reason FROM message_scan_runs WHERE run_id = 'scan-recovery'").first()).coverage_reason, "MESSAGE_SCAN_INTERRUPTED");
  } finally { db.close(); }
});

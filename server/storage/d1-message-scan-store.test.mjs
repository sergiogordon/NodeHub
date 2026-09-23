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

import assert from "node:assert/strict";
import test from "node:test";
import { createMessageScanService, createMessageScanStore, normalizeMessageScanCandidate } from "./message-scan.mjs";
import { createD1MessageScanStore } from "./storage/d1-message-scan-store.mjs";
import { createSqliteD1 } from "./storage/d1-sqlite-shim.mjs";
import { readMigrationSql } from "./storage/migration-fixtures.mjs";

const NOW = Date.parse("2026-09-17T12:00:00.000Z");
const KEY = "ab".repeat(32);

test("normalizes provider message identity and keeps conversation fallback truthful", () => {
  assert.deepEqual(normalizeMessageScanCandidate({ conversationId: "conversation-1", providerMessageId: "message-1", licenseId: "license-1", unreadCount: 2 }), {
    dedupeKey: "message:message-1",
    providerMessageId: "message-1",
    conversationId: "conversation-1",
    licenseId: "license-1",
    alias: null,
    unreadCount: 2,
    latestActivityAt: null,
    latestMessageId: "message-1",
    candidate: { conversationId: "conversation-1", providerMessageId: "message-1", licenseId: "license-1", unreadCount: 2 },
  });
  assert.throws(() => normalizeMessageScanCandidate({ alias: "orphan" }), /MESSAGE_SCAN_CANDIDATE_ID_MISSING/);
  assert.notEqual(
    normalizeMessageScanCandidate({ conversationId: "conversation-1", licenseId: "license-1", latestActivityAt: "2026-09-23T12:00:00.000Z" }).dedupeKey,
    normalizeMessageScanCandidate({ conversationId: "conversation-1", licenseId: "license-1", latestActivityAt: "2026-09-23T13:00:00.000Z" }).dedupeKey,
  );
});

test("a scan persists progress, deduplicates provider ids, and exposes partial coverage", async () => {
  let clock = NOW;
  const store = createMessageScanStore({ now: () => clock });
  const seen = [];
  const service = createMessageScanService({
    store,
    now: () => clock,
    concurrency: 2,
    discover: async () => ({
      coverage: { state: "partial", source: "messaging.conversations", reason: "provider_summary_partial" },
      candidates: [
        { conversationId: "conversation-1", providerMessageId: "message-1", licenseId: "license-1", unreadCount: 2 },
        { conversationId: "conversation-1", providerMessageId: "message-1", licenseId: "license-1", unreadCount: 2 },
        { conversationId: "conversation-2", providerMessageId: "message-2", licenseId: "license-2", unreadCount: 1 },
      ],
    }),
    triage: async candidate => { seen.push(candidate.providerMessageId); return { state: candidate.providerMessageId === "message-1" ? "drafts_ready" : "needs_you", summary: "prepared" }; },
  });
  const result = await service.scan({ tenantId: "acct-1", startedBy: "operator-1" });
  assert.equal(result.run.state, "partial");
  assert.equal(result.run.coverage.state, "partial");
  assert.equal(result.run.candidateCount, 2);
  assert.equal(result.run.processedCount, 2);
  assert.equal(result.run.draftCount, 1);
  assert.equal(result.run.reviewCount, 1);
  assert.deepEqual(seen.sort(), ["message-1", "message-2"]);
  assert.equal(result.items.length, 2);

  // A reload/status read returns the durable item state and a second run does
  // not invoke triage again for the already-successful provider messages.
  clock += 1_000;
  const repeated = await service.scan({ tenantId: "acct-1", startedBy: "operator-1" });
  assert.deepEqual(seen.sort(), ["message-1", "message-2"]);
  assert.equal(repeated.items.length, 2);
  assert.equal(repeated.run.skippedCount, 2);
  assert.equal(repeated.run.draftCount, 1);
  assert.equal(repeated.run.reviewCount, 1);
});

test("unavailable discovery with no candidates fails instead of reporting a successful scan", async () => {
  const service = createMessageScanService({
    store: createMessageScanStore({ now: () => NOW }),
    discover: async () => ({ coverage: { state: "unavailable", source: "messaging.conversations", reason: "PROVIDER_RESPONSE_TOO_LARGE" }, candidates: [] }),
    triage: async () => { throw new Error("should not triage"); },
  });
  const result = await service.scan({ tenantId: "acct-1", startedBy: "operator-1" });
  assert.equal(result.run.state, "failed");
  assert.equal(result.run.coverage.state, "unavailable");
  assert.equal(result.run.errorCode, "PROVIDER_RESPONSE_TOO_LARGE");
});

test("an invalid candidate downgrades claimed complete coverage", async () => {
  const service = createMessageScanService({
    store: createMessageScanStore({ now: () => NOW }),
    discover: async () => ({ coverage: { state: "complete", source: "fixture" }, candidates: [{ alias: "missing identity" }] }),
    triage: async () => { throw new Error("should not triage"); },
  });
  const result = await service.scan({ tenantId: "acct-1", startedBy: "operator-1" });
  assert.equal(result.run.state, "partial");
  assert.equal(result.run.coverage.reason, "MESSAGE_SCAN_CANDIDATE_INVALID");
});

test("a malformed discovery envelope cannot become a successful empty scan", async () => {
  const service = createMessageScanService({
    store: createMessageScanStore({ now: () => NOW }),
    discover: async () => ({ coverage: { state: "complete", source: "fixture" }, candidates: null }),
    triage: async () => { throw new Error("should not triage"); },
  });
  const result = await service.scan({ tenantId: "acct-1", startedBy: "operator-1" });
  assert.equal(result.run.state, "failed");
  assert.equal(result.run.coverage.state, "unavailable");
  assert.equal(result.run.errorCode, "MESSAGE_SCAN_CANDIDATES_INVALID");
});

test("only one active scan is allowed per account and retry reuses failed identities", async () => {
  const store = createMessageScanStore({ now: () => NOW });
  let release;
  const held = new Promise(resolve => { release = resolve; });
  let calls = 0;
  const service = createMessageScanService({
    store,
    discover: async () => ({ coverage: { state: "complete", source: "fixture" }, candidates: [{ conversationId: "c", providerMessageId: "m", licenseId: "l" }] }),
    triage: async () => { calls += 1; if (calls === 1) { await held; throw Object.assign(new Error("provider"), { code: "PROVIDER_TIMEOUT" }); } return { state: "drafts_ready", draft: "safe" }; },
  });
  const first = service.start({ tenantId: "acct-2", startedBy: "operator" });
  assert.throws(() => service.start({ tenantId: "acct-2", startedBy: "operator" }), /MESSAGE_SCAN_ALREADY_RUNNING/);
  release();
  const failed = await first.result;
  assert.equal(failed.run.state, "failed");
  const retried = await service.retry({ tenantId: "acct-2", startedBy: "operator", runId: failed.run.runId });
  assert.equal(retried.run.state, "completed");
  assert.equal(retried.items[0].state, "drafts_ready");
  assert.equal(calls, 2);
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

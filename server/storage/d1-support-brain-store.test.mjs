import assert from "node:assert/strict";
import { test } from "node:test";
import { createD1SupportBrainStore } from "./d1-support-brain-store.mjs";
import { createSqliteD1 } from "./d1-sqlite-shim.mjs";
import { readMigrationSql } from "./migration-fixtures.mjs";
import { SUPPORT_PILOT } from "../support-pilot-budget.mjs";

const KEY = "ab".repeat(32);
const TENANT = "acct_support_store";
const privateRun = (overrides = {}) => ({ tenantId: TENANT, runId: "encrypted-one", scopeId: "scope-one", idempotencyKey: "key-one", conversationId: "conversation-one", licenseId: "license-one", createdAt: "2026-10-02T10:00:00.000Z", updatedAt: "2026-10-02T10:00:00.000Z", customerDraft: "Private customer draft", finalReply: "Private reviewed reply", dataView: { ownerAccount: { kyc: "verified", withdrawal: "7000000" } }, ...overrides });

test("encrypted terminal completion is atomic across instances and cannot resurrect an expired claim", async t => {
  const db = createSqliteD1(); db.exec(readMigrationSql()); t.after(() => db.close());
  const original = createD1SupportBrainStore({ db, storageKey: KEY }), recovery = createD1SupportBrainStore({ db, storageKey: KEY });
  const claim = privateRun({ reason: "RUN_IN_PROGRESS", customerDraft: null }); await original.claimRun(claim);
  const interrupted = { ...claim, reason: "SUPPORT_RUN_INTERRUPTED", updatedAt: "2026-10-02T10:05:00.000Z" };
  const generated = { ...claim, reason: null, customerDraft: "Private late draft", updatedAt: "2026-10-02T10:05:00.000Z" };
  const [left, right] = await Promise.all([recovery.completeRun(interrupted), original.completeRun(generated)]);
  assert.equal(left.reason, right.reason); assert.equal(left.customerDraft, right.customerDraft);
  const persisted = await createD1SupportBrainStore({ db, storageKey: KEY }).getRun(TENANT, claim.runId);
  assert.deepEqual(await original.completeRun(generated), persisted);
  assert.deepEqual(await recovery.completeRun(interrupted), persisted);
  const raw = await db.prepare("SELECT payload FROM support_runs").bind().first(); assert.match(raw.payload, /^v1\./); assert.doesNotMatch(raw.payload, /Private late draft/);
  assert.equal((await db.prepare("SELECT COUNT(*) AS count FROM support_runs").bind().first()).count, 1);
});

test("support runs are encrypted before D1 bindings and round-trip claims, edits, hydration and idempotency", async () => {
  const db = createSqliteD1();
  try {
    db.exec(readMigrationSql());
    const captured = [];
    const observedDb = { ...db, prepare: sql => ({ bind: (...params) => { if (sql.startsWith("INSERT INTO support_runs")) captured.push(params); return db.prepare(sql).bind(...params); } }) };
    const writer = createD1SupportBrainStore({ db: observedDb, storageKey: KEY });
    const run = privateRun();
    assert.deepEqual(await writer.claimRun(run), run);
    const row = async () => db.prepare("SELECT payload FROM support_runs WHERE tenant_id = ? AND run_id = ?").bind(TENANT, run.runId).first();
    const first = (await row()).payload;
    const edited = { ...run, finalReply: "Private edited final reply", updatedAt: "2026-10-02T10:01:00.000Z" };
    writer.saveRun(edited); await writer.flush();
    const second = (await row()).payload;
    writer.saveRun(edited); await writer.flush();
    const third = (await row()).payload;
    assert.notEqual(first.split(".")[1], second.split(".")[1]);
    assert.notEqual(second.split(".")[1], third.split(".")[1], "identical updates still receive fresh nonces");
    for (const params of captured) {
      assert.match(params[6], /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
      assert.doesNotMatch(JSON.stringify(params), /Private customer|Private reviewed|Private edited|ownerAccount|7000000/);
    }
    const reader = createD1SupportBrainStore({ db, storageKey: KEY }); await reader.hydrate();
    assert.deepEqual(await reader.getRun(TENANT, run.runId), edited);
    assert.deepEqual(await reader.findRunByIdempotency(TENANT, run.scopeId, run.idempotencyKey), edited);
    assert.deepEqual(await reader.claimRun(run), edited);
    assert.equal(await reader.getRun("foreign-tenant", run.runId), null);
    assert.equal((await db.prepare("SELECT COUNT(*) AS count FROM support_runs").bind().first()).count, 1);
    // Six maximum-sized public identifiers exceed the shared AAD character cap
    // unless the adapter bounds their canonical authenticated representation.
    const long = privateRun({ runId: "r".repeat(160), scopeId: "s".repeat(160), idempotencyKey: "k".repeat(160), tenantId: "t".repeat(160), conversationId: "c".repeat(160), licenseId: "l".repeat(160) });
    assert.deepEqual(await reader.claimRun(long), long);
  } finally { db.close(); }
});

test("support run ciphertext cannot be replayed into another tenant, run or altered metadata", async () => {
  const db = createSqliteD1();
  try {
    db.exec(readMigrationSql());
    const store = createD1SupportBrainStore({ db, storageKey: KEY });
    const run = privateRun(); await store.claimRun(run);
    const original = await db.prepare("SELECT * FROM support_runs").bind().first();
    for (const column of ["tenant_id", "run_id", "scope_id", "idempotency_key", "conversation_id", "license_id", "created_at", "updated_at"]) {
      const replacement = column.endsWith("_at") ? "2026-10-02T12:00:00.000Z" : "replayed-value";
      await db.prepare(`UPDATE support_runs SET ${column} = ?`).bind(replacement).run();
      const tenant = column === "tenant_id" ? replacement : run.tenantId;
      const id = column === "run_id" ? replacement : run.runId;
      await assert.rejects(store.getRun(tenant, id), /STORAGE_DECRYPT_FAILED/, column);
      await assert.rejects(createD1SupportBrainStore({ db, storageKey: KEY }).hydrate(), /STORAGE_DECRYPT_FAILED/, column);
      await db.prepare(`UPDATE support_runs SET ${column} = ?`).bind(original[column]).run();
    }
    const other = privateRun({ tenantId: "other-tenant", runId: "other-run", idempotencyKey: "other-key" }); await store.claimRun(other);
    await db.prepare("UPDATE support_runs SET payload = ? WHERE tenant_id = ?").bind(original.payload, other.tenantId).run();
    await assert.rejects(store.getRun(other.tenantId, other.runId), /STORAGE_DECRYPT_FAILED/);
    await assert.rejects(store.findRunByIdempotency(other.tenantId, other.scopeId, other.idempotencyKey), /STORAGE_DECRYPT_FAILED/);
  } finally { db.close(); }
});

test("support run reads fail closed for missing/wrong keys, plaintext and corrupted envelopes", async () => {
  const db = createSqliteD1();
  try {
    db.exec(readMigrationSql());
    assert.throws(() => createD1SupportBrainStore({ db }), /STORAGE_KEY_INVALID/);
    const run = privateRun(); const writer = createD1SupportBrainStore({ db, storageKey: KEY }); await writer.claimRun(run);
    const wrong = createD1SupportBrainStore({ db, storageKey: "cd".repeat(32) });
    await assert.rejects(wrong.getRun(TENANT, run.runId), /STORAGE_DECRYPT_FAILED/);
    await assert.rejects(wrong.hydrate(), /STORAGE_DECRYPT_FAILED/);
    await assert.rejects(wrong.claimRun(run), /STORAGE_DECRYPT_FAILED/);
    const envelope = (await db.prepare("SELECT payload FROM support_runs").bind().first()).payload;
    for (const bad of [JSON.stringify(run), "v1.not-a-valid-iv.truncated", envelope.slice(0, -4)]) {
      await db.prepare("UPDATE support_runs SET payload = ?").bind(bad).run();
      await assert.rejects(writer.getRun(TENANT, run.runId), /STORAGE_(ENVELOPE_INVALID|DECRYPT_FAILED)/);
      await assert.rejects(writer.findRunByIdempotency(TENANT, run.scopeId, run.idempotencyKey), /STORAGE_(ENVELOPE_INVALID|DECRYPT_FAILED)/);
      await assert.rejects(createD1SupportBrainStore({ db, storageKey: KEY }).hydrate(), /STORAGE_(ENVELOPE_INVALID|DECRYPT_FAILED)/);
    }
    assert.equal((await db.prepare("SELECT COUNT(*) AS count FROM support_runs").bind().first()).count, 1, "unreadable reservations are never deleted/refunded");
  } finally { db.close(); }
});

test("support run UTF-8 capacity failures leave no poisoned queue or consumed reservation", async () => {
  const db = createSqliteD1();
  try {
    db.exec(readMigrationSql()); const store = createD1SupportBrainStore({ db, storageKey: KEY });
    const oversized = privateRun({ customerDraft: "\u{1F600}".repeat(16400) });
    assert.throws(() => store.saveRun(oversized), /SUPPORT_RUN_STORAGE_CAPACITY/);
    await assert.rejects(store.claimRun(oversized), /SUPPORT_RUN_STORAGE_CAPACITY/);
    await store.flush(); assert.equal(await store.getRun(TENANT, oversized.runId), null);
    await store.claimRun(privateRun());
    assert.equal((await db.prepare("SELECT COUNT(*) AS count FROM support_runs").bind().first()).count, 1);
  } finally { db.close(); }
});

test("failed encrypted flush is retryable and pending cache is isolated by tenant and run", async () => {
  const db = createSqliteD1();
  try {
    db.exec(readMigrationSql()); let failBatch = true;
    const writer = createD1SupportBrainStore({ db: { ...db, batch: async statements => { if (failBatch) throw new Error("synthetic-write-failure"); return db.batch(statements); } }, storageKey: KEY });
    const run = privateRun(); const other = privateRun({ tenantId: "other-tenant", customerDraft: "Other private draft" });
    await writer.claimRun(run); await writer.claimRun(other);
    writer.saveRun({ ...run, finalReply: "Pending edit" });
    // With only a tenant-A edit pending, tenant B must read its durable row.
    const external = createD1SupportBrainStore({ db, storageKey: KEY }); external.saveRun({ ...other, finalReply: "Other durable edit" }); await external.flush();
    assert.equal((await writer.getRun(other.tenantId, other.runId)).finalReply, "Other durable edit");
    await assert.rejects(writer.flush(), /synthetic-write-failure/);
    assert.equal((await external.getRun(TENANT, run.runId)).finalReply, run.finalReply);
    failBatch = false; await writer.flush();
    assert.equal((await external.getRun(TENANT, run.runId)).finalReply, "Pending edit");
    assert.match((await db.prepare("SELECT payload FROM support_runs WHERE tenant_id = ?").bind(TENANT).first()).payload, /^v1\./);
  } finally { db.close(); }
});

test("overlapping encrypted flushes commit in order and do not drop newly queued review state", async () => {
  const db = createSqliteD1();
  try {
    db.exec(readMigrationSql());
    let release, entered;
    const batchEntered = new Promise(resolve => { entered = resolve; });
    const batchGate = new Promise(resolve => { release = resolve; });
    let batches = 0;
    const store = createD1SupportBrainStore({ db: { ...db, batch: async statements => { if (++batches === 1) { entered(); await batchGate; } return db.batch(statements); } }, storageKey: KEY });
    const run = privateRun(); await store.claimRun(run);
    store.saveRun({ ...run, finalReply: "First review" }); const first = store.flush(); await batchEntered;
    store.saveRun({ ...run, finalReply: "Second review" }); const second = store.flush();
    assert.equal(batches, 1, "second batch cannot overtake the in-flight encrypted write");
    release(); await Promise.all([first, second]); assert.equal(batches, 2);
    const reader = createD1SupportBrainStore({ db, storageKey: KEY }); await reader.hydrate();
    assert.equal((await reader.getRun(TENANT, run.runId)).finalReply, "Second review");
  } finally { db.close(); }
});

test("cumulative pilot counts failures and legacy rows across days, isolates and restart; duplicate at cap is free", async () => {
  const db = createSqliteD1();
  try {
    db.exec(readMigrationSql());
    const run = (index, tenantId = TENANT) => ({ tenantId, runId: `run-${index}`, scopeId: "scope", idempotencyKey: `key-${index}`, conversationId: "conversation", licenseId: "license", reason: "MODEL_TIMEOUT", createdAt: `2026-10-${String(index + 1).padStart(2, "0")}T10:00:00.000Z`, updatedAt: "2026-10-02T10:00:00.000Z" });
    // Pre-pilot persisted rows count as consumed reservations too.
    const legacy = createD1SupportBrainStore({ db, storageKey: KEY }); legacy.saveRun(run(0)); await legacy.flush();
    for (let index = 1; index < SUPPORT_PILOT.maxRuns - 1; index++) await createD1SupportBrainStore({ db, storageKey: KEY }).claimRun(run(index));
    const competitors = await Promise.allSettled([createD1SupportBrainStore({ db, storageKey: KEY }).claimRun(run(9)), createD1SupportBrainStore({ db, storageKey: KEY }).claimRun(run(10))]);
    assert.equal(competitors.filter(item => item.status === "fulfilled").length, 1);
    assert.equal(competitors.find(item => item.status === "rejected").reason.code, "SUPPORT_RUN_PILOT_LIMIT");
    const claimed = competitors.find(item => item.status === "fulfilled").value;
    const restarted = createD1SupportBrainStore({ db, storageKey: KEY }); await restarted.hydrate();
    assert.equal((await restarted.claimRun(claimed)).runId, claimed.runId);
    await assert.rejects(restarted.claimRun(run(20), { maxDailyRuns: 1000 }), { code: "SUPPORT_RUN_PILOT_LIMIT" });
    assert.equal((await restarted.claimRun(run(20, "other-tenant"))).tenantId, "other-tenant");
    assert.equal((await db.prepare("SELECT COUNT(*) AS count FROM support_runs WHERE tenant_id = ?").bind(TENANT).first()).count, 10);
  } finally { db.close(); }
});

test("durable run reservations enforce daily budget across instances without charging duplicate runs", async () => {
  const db = createSqliteD1();
  try {
    db.exec(readMigrationSql());
    const first = createD1SupportBrainStore({ db, storageKey: KEY });
    const second = createD1SupportBrainStore({ db, storageKey: KEY });
    const run = id => ({ tenantId: TENANT, runId: id, scopeId: "scope-one", idempotencyKey: id, conversationId: "conversation-one", licenseId: "license-one", createdAt: "2026-10-02T10:00:00.000Z", updatedAt: "2026-10-02T10:00:00.000Z" });
    const claims = await Promise.allSettled([first.claimRun(run("one"), { maxDailyRuns: 1 }), second.claimRun(run("two"), { maxDailyRuns: 1 })]);
    assert.equal(claims.filter(item => item.status === "fulfilled").length, 1);
    assert.match(claims.find(item => item.status === "rejected").reason.message, /SUPPORT_RUN_DAILY_LIMIT/);
    const claimed = claims.find(item => item.status === "fulfilled").value;
    assert.equal((await second.claimRun(claimed, { maxDailyRuns: 1 })).runId, claimed.runId);
    await first.saveRun({ ...claimed, customerDraft: "Edited reply" }); await first.flush();
    assert.equal((await second.getRun(TENANT, claimed.runId)).customerDraft, "Edited reply");
    assert.equal(await second.getRun("other-tenant", claimed.runId), null);
  } finally { db.close(); }
});

test("support run history ceiling is injectable for monthly-plan accounts without weakening the legacy pilot default", async () => {
  const db = createSqliteD1();
  try {
    db.exec(readMigrationSql());
    const store = createD1SupportBrainStore({ db, storageKey: KEY });
    for (let index = 0; index < 12; index += 1) {
      const day = String(index + 1).padStart(2, "0");
      const value = { tenantId: TENANT, runId: `monthly-plan-${index}`, scopeId: "monthly-plan", idempotencyKey: `monthly-plan-${index}`, conversationId: "conversation", licenseId: "license", createdAt: `2026-10-${day}T10:00:00.000Z`, updatedAt: `2026-10-${day}T10:00:00.000Z` };
      await store.claimRun(value, { maxDailyRuns: 100, maxTenantRuns: 100 });
    }
    assert.equal((await db.prepare("SELECT COUNT(*) AS count FROM support_runs WHERE tenant_id=?").bind(TENANT).first()).count, 12);
    const pilot = { tenantId: "acct_0123456789abcdef0123456789abcdef", runId: "legacy-pilot-11", scopeId: "legacy-pilot", idempotencyKey: "legacy-pilot-11", conversationId: "conversation", licenseId: "license", createdAt: "2026-10-13T10:00:00.000Z", updatedAt: "2026-10-13T10:00:00.000Z" };
    for (let index = 0; index < 10; index += 1) {
      const day = String(index + 1).padStart(2, "0");
      await store.claimRun({ ...pilot, runId: `legacy-pilot-${index}`, idempotencyKey: `legacy-pilot-${index}`, createdAt: `2026-10-${day}T10:00:00.000Z`, updatedAt: `2026-10-${day}T10:00:00.000Z` }, { maxDailyRuns: 100 });
    }
    await assert.rejects(store.claimRun(pilot, { maxDailyRuns: 100 }), { code: "SUPPORT_RUN_PILOT_LIMIT" });
  } finally { db.close(); }
});

test("D1 support brain store round-trips tenant-scoped context, examples, and drafts", async () => {
  const db = createSqliteD1();
  try {
    db.exec(readMigrationSql());
    const writer = createD1SupportBrainStore({ db, storageKey: KEY });
    await writer.hydrate();
    writer.upsertPolicy({ tenantId: TENANT, policyId: "uptime", version: "v1", category: "uptime", effectiveAt: "2026-09-01T00:00:00.000Z", supersedes: null, authority: "test", customerSafe: true, content: "Use verified uptime only.", createdAt: "2026-09-01T00:00:00.000Z", updatedAt: "2026-09-01T00:00:00.000Z" });
    writer.upsertContext({ tenantId: TENANT, threadId: "thread-1", conversationId: "conversation-1", licenseId: "license-1", participantIdentity: "ulo-1", recentMessages: [{ id: "m-1", body: "Can you confirm uptime?", sentAt: "2026-09-17T00:00:00.000Z", isMine: false }], durableSummary: { text: "Latest inbound: uptime" }, unresolvedIssue: "Can you confirm uptime?", previousGuidance: null, supportTicketNumber: null, lastOperatorResponse: null, latestInboundMessageId: "m-1", latestInboundAt: "2026-09-17T00:00:00.000Z", lastProcessedMessageId: "m-1", updatedAt: "2026-09-17T00:00:00.000Z" });
    writer.upsertExample({ tenantId: TENANT, exampleId: "example-1", intent: "uptime_status", issueShape: "uptime", customerTone: "calm", escalationState: "not_detected", sourceConversationId: "conversation-1", approvedReply: "Verified uptime reply", aiEdited: false, editDistance: 0, policyVersion: "v1", sentAt: "2026-09-17T00:00:00.000Z", createdAt: "2026-09-17T00:00:00.000Z" });
    writer.saveDraft({ tenantId: TENANT, draftId: "draft-1", threadId: "thread-1", inputMessageId: "m-1", intent: "uptime_status", summary: "Verified uptime", draft: "Draft reply", confidence: "high", escalationRecommendation: { recommended: false }, missingFacts: [], citedPolicyIds: ["uptime"], citedEvidenceIds: ["acct_support_store:evidence:uptime"], retrievedExampleIds: ["example-1"], provider: "test", modelVersion: "v1", generatedAt: "2026-09-17T00:00:00.000Z", classification: { intent: "uptime_status" }, state: "ready", originalDraft: "Draft reply", finalReply: null, decision: null, safetyDecision: { route: "review", intent: "uptime", risk: 0.2, confidence: "high", deterministicRules: [], jev: {}, policyVersion: "ccv-unetwork-policy-v1", reason: "Jev unavailable", evaluatedAt: "2026-09-17T00:00:00.000Z" }, updatedAt: "2026-09-17T00:00:00.000Z" });
    await writer.flush();

    const reader = createD1SupportBrainStore({ db, storageKey: KEY });
    await reader.hydrate();
    assert.equal((await reader.listPolicies(TENANT)).length, 1);
    assert.equal((await reader.getContext(TENANT, "thread-1")).latestInboundMessageId, "m-1");
    assert.equal((await reader.retrieveExamples(TENANT, { intent: "uptime_status", limit: 4 }))[0].approvedReply, "Verified uptime reply");
    assert.equal((await reader.getDraft(TENANT, "draft-1")).draft, "Draft reply");
    assert.equal((await reader.getDraft(TENANT, "draft-1")).safetyDecision.route, "review");
    assert.equal((await reader.getContext("acct_other", "thread-1")), null);
  } finally {
    db.close();
  }
});

/**
 * Storage key rotation: the dual-key envelope modes, the shared re-key runner,
 * every encrypted store's re-key target against the real migrations, and the
 * operator route.
 *
 * Real SQLite (`node:sqlite`) behind the D1 API is used throughout, so the
 * paging SQL, the compare-and-set updates and every table/column name are the
 * ones D1 parses. Values are written by the stores under the old key, re-keyed,
 * and then read back by the same stores configured with the new key ONLY: a
 * re-key target whose AAD did not match its store would either leave the row
 * unreadable (rewritten 0) or produce a v2 envelope the store cannot open.
 */
import { createD1AgentStore } from "../agent/store.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import {
  STORAGE_DECRYPT_FAILED, STORAGE_ENVELOPE_INVALID, STORAGE_KEY_REQUIRED, STORAGE_KEY_ROTATION_INVALID, STORAGE_V1_KEY_UNAVAILABLE,
  createStorageKeyring, deriveHmacKey, deriveStorageKey, envelopeVersion, openString, parseStorageKey, sealString, storageKeyFromEnv, storageKeyMode,
} from "./cloudflare-crypto.mjs";
import { REKEY_CURSOR_INVALID, REKEY_UNAVAILABLE, createRekeyTarget, rekeyStatus, runRekey } from "./d1-rekey.mjs";
import { createSqliteD1 } from "./d1-sqlite-shim.mjs";
import { readMigrationSql } from "./migration-fixtures.mjs";
import { createD1BroadcastCommunityStore } from "./d1-broadcast-community-store.mjs";
import { createD1LeaseExtensionStore } from "./d1-lease-extension-store.mjs";
import { createD1KnowledgeStore } from "./d1-luna-knowledge.mjs";
import { createD1GuideStore } from "./d1-luna-guides.mjs";
import { createD1MessagingOutbox } from "./d1-messaging-outbox.mjs";
import { createD1SupportAISettingsStore } from "./d1-support-ai-settings.mjs";
import { createD1SupportBrainStore } from "./d1-support-brain-store.mjs";
import { createD1WalletSessionStore } from "./d1-session-store.mjs";
import { createD1LicensePassStore } from "./d1-license-pass-store.mjs";
import { STORAGE_REKEY_ROUTE, handleStorageRekeyRequest, storageRekeyTargets } from "../storage-rekey.mjs";

const OLD = "a1".repeat(32);
const NEXT = "b2".repeat(32);
const LEGACY = OLD;
const ROTATING = createStorageKeyring({ current: OLD, next: NEXT });
const NEXT_ONLY = createStorageKeyring({ next: NEXT });
const AAD = "nodehub.v1|test|row-1|field";

function database(t) {
  const db = createSqliteD1();
  db.exec(readMigrationSql());
  // These tests prove envelopes, not referential integrity: rows are written
  // without their parent account/organization fixtures.
  db.exec("PRAGMA foreign_keys = OFF");
  t.after(() => db.close());
  return db;
}

async function rekeyAll(targets, db, options = {}) {
  let cursor = null;
  const totals = {};
  for (let invocation = 0; invocation < 200; invocation += 1) {
    const result = await runRekey(targets, { db, cursor, ...options });
    for (const [name, counts] of Object.entries(result.tables)) {
      const total = totals[name] ?? { rewritten: 0, unreadable: 0, deferred: 0, raced: 0 };
      for (const field of Object.keys(total)) total[field] += counts[field] ?? 0;
      totals[name] = { ...counts, ...total };
    }
    if (result.done) return totals;
    cursor = result.cursor;
  }
  throw new Error("re-key did not finish");
}

// ---------------------------------------------------------------------------
// Envelope modes
// ---------------------------------------------------------------------------

test("legacy mode is unchanged: the old key string passes through and writes v1", async () => {
  assert.equal(storageKeyFromEnv({ NODEHUB_STORAGE_KEY: OLD }), OLD);
  assert.equal(storageKeyMode(OLD), "legacy");
  const key = await deriveStorageKey(parseStorageKey(OLD), "label");
  const envelope = await sealString(key, "secret", AAD);
  assert.equal(envelopeVersion(envelope), "v1");
  assert.equal(await openString(key, envelope, AAD), "secret");
  // A legacy deployment can never read what a rotating one wrote.
  const v2 = await sealString(await deriveStorageKey(ROTATING, "label"), "secret", AAD);
  await assert.rejects(openString(key, v2, AAD), new RegExp(STORAGE_ENVELOPE_INVALID));
});

test("rotating mode writes v2 under the new key and still opens v1", async () => {
  const legacy = await deriveStorageKey(parseStorageKey(OLD), "label");
  const rotating = await deriveStorageKey(ROTATING, "label");
  const v1 = await sealString(legacy, "old-secret", AAD);
  const v2 = await sealString(rotating, "new-secret", AAD);
  assert.equal(envelopeVersion(v2), "v2");
  assert.equal(await openString(rotating, v1, AAD), "old-secret");
  assert.equal(await openString(rotating, v2, AAD), "new-secret");
  // AAD is still bound in both versions.
  await assert.rejects(openString(rotating, v1, AAD + "x"), new RegExp(STORAGE_DECRYPT_FAILED));
  await assert.rejects(openString(rotating, v2, AAD + "x"), new RegExp(STORAGE_DECRYPT_FAILED));
  // A v2 envelope relabelled as v1 is not opened with the old key.
  await assert.rejects(openString(rotating, "v1" + v2.slice(2), AAD), new RegExp(STORAGE_DECRYPT_FAILED));
});

test("next-only mode reads v2 and rejects v1 with a clear fail-closed error", async () => {
  const legacy = await deriveStorageKey(parseStorageKey(OLD), "label");
  const rotating = await deriveStorageKey(ROTATING, "label");
  const nextOnly = await deriveStorageKey(NEXT_ONLY, "label");
  const v1 = await sealString(legacy, "old-secret", AAD);
  const v2 = await sealString(rotating, "rotated", AAD);
  assert.equal(storageKeyMode(NEXT_ONLY), "next-only");
  assert.equal(await openString(nextOnly, v2, AAD), "rotated");
  assert.equal(envelopeVersion(await sealString(nextOnly, "fresh", AAD)), "v2");
  await assert.rejects(openString(nextOnly, v1, AAD), new RegExp(STORAGE_V1_KEY_UNAVAILABLE));
});

test("the environment selects the mode and refuses an unusable rotation", () => {
  assert.equal(storageKeyMode(storageKeyFromEnv({ NODEHUB_STORAGE_KEY: OLD, NODEHUB_STORAGE_KEY_NEXT: NEXT })), "rotating");
  assert.equal(storageKeyMode(storageKeyFromEnv({ NODEHUB_STORAGE_KEY_NEXT: NEXT })), "next-only");
  assert.throws(() => storageKeyFromEnv({}), new RegExp(STORAGE_KEY_REQUIRED));
  assert.throws(() => storageKeyFromEnv({ NODEHUB_STORAGE_KEY: "short" }), new RegExp(STORAGE_KEY_REQUIRED));
  assert.throws(() => storageKeyFromEnv({ NODEHUB_STORAGE_KEY: OLD, NODEHUB_STORAGE_KEY_NEXT: OLD }), new RegExp(STORAGE_KEY_ROTATION_INVALID));
  assert.throws(() => storageKeyFromEnv({ NODEHUB_STORAGE_KEY: OLD, NODEHUB_STORAGE_KEY_NEXT: OLD.toUpperCase() }), new RegExp(STORAGE_KEY_ROTATION_INVALID));
  assert.throws(() => storageKeyFromEnv({ NODEHUB_STORAGE_KEY: OLD, NODEHUB_STORAGE_KEY_NEXT: "not-hex" }), new RegExp(STORAGE_KEY_ROTATION_INVALID));
  assert.throws(() => storageKeyFromEnv({ NODEHUB_STORAGE_KEY: "short", NODEHUB_STORAGE_KEY_NEXT: NEXT }), new RegExp(STORAGE_KEY_ROTATION_INVALID));
  assert.throws(() => storageKeyFromEnv({ NODEHUB_STORAGE_KEY: OLD, NODEHUB_STORAGE_KEY_NEXT: "" }), new RegExp(STORAGE_KEY_ROTATION_INVALID));
});

test("HMAC pseudonyms keep the old key while it is configured and switch only in next-only mode", async () => {
  const sign = async raw => Buffer.from(await crypto.subtle.sign("HMAC", await deriveHmacKey(raw, "label"), new TextEncoder().encode("subject"))).toString("hex");
  const legacy = await sign(parseStorageKey(OLD));
  assert.equal(await sign(ROTATING), legacy);
  assert.notEqual(await sign(NEXT_ONLY), legacy);
  assert.notEqual(await sign(NEXT_ONLY), await sign(parseStorageKey(NEXT)), "the new key is used under its own salt");
});

// ---------------------------------------------------------------------------
// Shared runner
// ---------------------------------------------------------------------------

async function syntheticTable(t) {
  const db = createSqliteD1();
  t.after(() => db.close());
  db.exec("CREATE TABLE secrets (id TEXT PRIMARY KEY, revision TEXT NOT NULL, payload TEXT, chunks TEXT) STRICT");
  const aad = row => `secrets:${row.id}:${row.revision}`;
  const chunkAad = (row, index) => `secrets-chunks:${row.id}:${index}`;
  const legacyKey = await deriveStorageKey(parseStorageKey(OLD), "secrets");
  const rotatingKey = await deriveStorageKey(ROTATING, "secrets");
  const insert = (id, payload, chunks = null) => db.prepare("INSERT INTO secrets (id, revision, payload, chunks) VALUES (?, ?, ?, ?)").bind(id, "r1", payload, chunks).run();
  const target = (key = ROTATING) => createRekeyTarget({ db, name: "secrets", table: "secrets", key: () => deriveStorageKey(typeof key === "string" ? parseStorageKey(key) : key, "secrets"),
    columns: [{ name: "payload", aad }, { name: "chunks", chunked: true, aad: chunkAad }] });
  const read = async id => db.prepare("SELECT * FROM secrets WHERE id = ?").bind(id).first();
  return { db, aad, chunkAad, legacyKey, rotatingKey, insert, target, read };
}

test("mixed v1/v2 rows: v1 is rewritten, v2 and empty rows are skipped, an AAD mismatch stays unreadable", async t => {
  const { db, legacyKey, rotatingKey, insert, target, read } = await syntheticTable(t);
  await insert("a", await sealString(legacyKey, "alpha", "secrets:a:r1"));
  await insert("b", await sealString(rotatingKey, "bravo", "secrets:b:r1"));
  await insert("c", null);
  // Sealed for another row: the record identity check must refuse it.
  const moved = await sealString(legacyKey, "charlie", "secrets:somewhere-else:r1");
  await insert("d", moved);
  const chunks = JSON.stringify([await sealString(legacyKey, "part-0|", "secrets-chunks:e:0"), await sealString(legacyKey, "part-1", "secrets-chunks:e:1")]);
  await insert("e", await sealString(legacyKey, "echo", "secrets:e:r1"), chunks);

  const before = await target().count();
  assert.deepEqual(before, { total: 5, remaining: 3, alreadyV2: 1 });

  const result = await runRekey([target()], { db });
  assert.equal(result.done, true);
  assert.equal(result.cursor, null);
  const counts = result.tables.secrets;
  assert.equal(counts.rewritten, 2);
  assert.equal(counts.unreadable, 1);
  assert.equal(counts.alreadyV2, 3);
  assert.equal(counts.remaining, 1, "only the unreadable row is still v1");

  assert.equal((await read("d")).payload, moved, "an unreadable row is left byte-for-byte untouched");
  assert.equal(envelopeVersion((await read("a")).payload), "v2");
  assert.equal(await openString(rotatingKey, (await read("a")).payload, "secrets:a:r1"), "alpha");
  const rotatedChunks = JSON.parse((await read("e")).chunks);
  assert.deepEqual(rotatedChunks.map(envelopeVersion), ["v2", "v2"]);
  const nextOnly = await deriveStorageKey(NEXT_ONLY, "secrets");
  assert.equal((await openString(nextOnly, rotatedChunks[0], "secrets-chunks:e:0")) + (await openString(nextOnly, rotatedChunks[1], "secrets-chunks:e:1")), "part-0|part-1");
  assert.equal((await read("a")).revision, "r1", "nothing but the envelope changes");

  // Idempotent: a second run rewrites nothing and reports the same remainder.
  const again = await runRekey([target()], { db });
  assert.equal(again.tables.secrets.rewritten, 0);
  assert.equal(again.tables.secrets.unreadable, 1);
  assert.equal(again.tables.secrets.remaining, 1);
});

test("a partial batch resumes from its cursor and finishes with the same result", async t => {
  const { db, legacyKey, insert, target } = await syntheticTable(t);
  for (let index = 0; index < 7; index += 1) await insert(`row-${index}`, await sealString(legacyKey, `value-${index}`, `secrets:row-${index}:r1`));

  const first = await runRekey([target()], { db, pageSize: 2, maxPages: 1 });
  assert.equal(first.done, false);
  assert.equal(first.pages, 1);
  assert.equal(first.tables.secrets.rewritten, 2);
  assert.equal(first.tables.secrets.remaining, 5);
  assert.deepEqual(Object.keys(first.cursor).sort(), ["after", "target"]);
  assert.equal(first.cursor.target, "secrets");
  assert.equal(typeof first.cursor.after, "number", "the cursor is a rowid, never a key value");

  // Resume. The cursor survives a JSON round trip (it is what an operator holds).
  const second = await runRekey([target()], { db, pageSize: 2, maxPages: 2, cursor: JSON.parse(JSON.stringify(first.cursor)) });
  assert.equal(second.done, false);
  assert.equal(second.tables.secrets.rewritten, 4);
  const third = await runRekey([target()], { db, pageSize: 2, maxPages: 5, cursor: second.cursor });
  assert.equal(third.done, true);
  assert.equal(third.tables.secrets.rewritten, 1);
  assert.equal(third.tables.secrets.remaining, 0);
  assert.equal((await rekeyStatus([target()], { db })).remaining, 0);
});

test("a row a request changes mid-step is counted as raced and never overwritten", async t => {
  const { db, legacyKey, rotatingKey, insert, target, read } = await syntheticTable(t);
  await insert("a", await sealString(legacyKey, "alpha", "secrets:a:r1"));
  const concurrent = await sealString(rotatingKey, "written by a request", "secrets:a:r1");
  const racing = { ...db, prepare: sql => db.prepare(sql), batch: async statements => {
    await db.prepare("UPDATE secrets SET payload = ? WHERE id = 'a'").bind(concurrent).run();
    return db.batch(statements);
  } };
  const raceTarget = createRekeyTarget({ db: racing, name: "secrets", table: "secrets", key: () => deriveStorageKey(ROTATING, "secrets"), columns: [{ name: "payload", aad: row => `secrets:${row.id}:${row.revision}` }] });
  const result = await runRekey([raceTarget], { db: racing });
  assert.equal(result.tables.secrets.raced, 1);
  assert.equal(result.tables.secrets.rewritten, 0);
  assert.equal((await read("a")).payload, concurrent);
  void target;
});

test("re-key refuses without both keys and rejects a forged cursor", async t => {
  const { db, insert, legacyKey, target } = await syntheticTable(t);
  await insert("a", await sealString(legacyKey, "alpha", "secrets:a:r1"));
  await assert.rejects(runRekey([target(LEGACY)], { db }), new RegExp(REKEY_UNAVAILABLE));
  await assert.rejects(runRekey([target(NEXT_ONLY)], { db }), new RegExp(REKEY_UNAVAILABLE));
  await assert.rejects(runRekey([target()], { db, cursor: { target: "other", after: 1 } }), new RegExp(REKEY_CURSOR_INVALID));
  await assert.rejects(runRekey([target()], { db, cursor: { target: "secrets", after: -1 } }), new RegExp(REKEY_CURSOR_INVALID));
  await assert.rejects(runRekey([target()], { db, cursor: { target: "secrets", after: "1 OR 1=1" } }), new RegExp(REKEY_CURSOR_INVALID));
  await assert.rejects(runRekey([target()], { db, pageSize: 1000 }), /STORAGE_REKEY_REQUEST_INVALID/);
});

// ---------------------------------------------------------------------------
// Every encrypted store, end to end
// ---------------------------------------------------------------------------

const TENANT = `acct_${"1".repeat(32)}`;
const SUBJECT = "subject-rekey";
const WALLET = "0x" + "1".repeat(40);
const sha = value => createHash("sha256").update(value).digest("hex");

async function seedEveryStore(db, storageKey) {
  // NodeHub agent: a sealed conversation title and a sealed action.
  await db.prepare("INSERT OR IGNORE INTO accounts (id, unetwork_subject, wallet_address, plan_id, created_at, updated_at) VALUES (?, ?, ?, 'free', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z')").bind(TENANT, SUBJECT, WALLET).run();
  await db.prepare("INSERT OR IGNORE INTO organizations (id, account_id, name, created_at) VALUES (?, ?, 'Synthetic', '2026-11-01T00:00:00.000Z')").bind(`org_${"2".repeat(32)}`, TENANT).run();
  await db.prepare("INSERT OR IGNORE INTO organization_members (organization_id, account_id, subject_id, wallet_address, role, created_at) VALUES (?, ?, ?, ?, 'owner', '2026-11-01T00:00:00.000Z')").bind(`org_${"2".repeat(32)}`, TENANT, SUBJECT, WALLET).run();
  await db.prepare("INSERT OR IGNORE INTO subscriptions (account_id, plan_id, status, updated_at) VALUES (?, 'free', 'active', '2026-11-01T00:00:00.000Z')").bind(TENANT).run();
  const agent = createD1AgentStore({ db, storageKey });
  await agent.bindConversation({ sessionId: "wrun_rekey_one", accountId: TENANT, subjectId: SUBJECT, title: "agent title" });
  await agent.insertAction({ id: "agent-action-one", accountId: TENANT, subjectId: SUBJECT, sessionId: "wrun_rekey_one", kind: "message_reply", digest: "a".repeat(64), payload: { body: "agent reply" }, expiresAt: 4_000_000_000_000, openLimit: 5, hourlyLimit: 5 });

  // Wallet sessions and SIWE challenges.
  const sessions = createD1WalletSessionStore({ db, storageKey });
  await sessions.hydrate();
  sessions.challenges.set("c".repeat(43), { origin: "http://localhost:5173", walletAddress: WALLET, chainId: 8453, message: "sign in please", expires: 4_000_000_000_000 });
  sessions.sessions.set("s".repeat(43), { accessToken: "access-secret", refreshToken: "refresh-secret", accessExpires: 4_000_000_000_000, origin: "http://localhost:5173",
    subjectId: SUBJECT, walletAddress: WALLET, chainId: 8453, tenantId: TENANT, organizationId: `org_${"2".repeat(32)}`, expires: 4_000_000_600_000, refreshing: null });
  sessions.persist();
  await sessions.flush();

  // Lease extension preview (three ciphertext columns).
  const lease = createD1LeaseExtensionStore({ db, storageKey });
  await lease.createPreview({ confirmationId: "A".repeat(43), session: { subjectId: SUBJECT, walletAddress: WALLET },
    selection: { action: "extend", licenseId: "license-1", page: 1, durationMonths: 3 },
    before: { isLeased: true, leaseEndAt: "2099-01-01T00:00:00.000Z" }, proposed: { operation: "extend-lease", additionalDurationMonths: 3 },
    expiresAt: 4_000_000_000_000, now: 1_000 });

  // Luna settings and knowledge.
  await createD1SupportAISettingsStore({ db, storageKey }).save(TENANT, SUBJECT, null, { revision: "settings-r1", enabled: true, apiKey: "sk-test-secret", updatedAt: "2026-11-01T00:00:00.000Z" });
  await createD1KnowledgeStore({ db, storageKey }).save(TENANT, null, { revision: "knowledge-r1", jobs: [], text: "k".repeat(30_000) });

  // Guides: a job row.
  await createD1GuideStore({ db, storageKey }).create(TENANT, { id: "guide-1", revision: "guide-r1", fileBytes: 10, pageCount: 1, expiresAt: "2099-01-01T00:00:00.000Z", createdAt: "2026-11-01T00:00:00.000Z", state: "queued" });

  // Messaging outbox preview.
  const outbox = createD1MessagingOutbox({ db, storageKey });
  await outbox.put("confirmation-1", { tenantId: TENANT, subjectId: SUBJECT }, sha("session"), { scopeHash: sha("scope"), inputHash: sha("input"), expiresAt: 4_000_000_000_000, text: "hello" });

  // Community records and a community job (its AAD binds fifteen columns,
  // including NULL contact revision and lease).
  const community = createD1BroadcastCommunityStore({ db, storageKey, now: () => 1_000 });
  const policy = await community.saveRecord(TENANT, "policy", "owner", null, { enabled: true });
  await community.putJob(TENANT, { jobId: "f".repeat(64), recipientHash: sha("recipient"), inputHash: sha("job-input"), policyRevision: policy.revision,
    contactRevision: null, state: "review", reason: "COMMUNITY_REVIEW", dayKey: "2026-11-01", draft: "community draft" }, { dailyLimit: 10, cumulativeLimit: 100 });

  // Guide page and section rows, sealed the way the guide store seals them.
  const guideKey = await deriveStorageKey(parseStorageKey(OLD), "luna-guides-v1");
  const guideSeal = async (kind, id, value) => JSON.stringify([await sealString(guideKey, JSON.stringify(value), JSON.stringify(["luna-guides-v1", TENANT, kind, id]) + ":0")]);
  await db.prepare("INSERT INTO luna_guide_pages (tenant_id, revision, job_id, page_number, payload, source_bytes) VALUES (?, 'page-r1', 'guide-1', 1, ?, 10)")
    .bind(TENANT, await guideSeal("page", "page-r1", { revision: "page-r1", text: "page text" })).run();
  await db.prepare("INSERT INTO luna_guide_sections (tenant_id, page_revision, ordinal, payload, source_bytes) VALUES (?, 'page-r1', 0, ?, 10)")
    .bind(TENANT, await guideSeal("section", "page-r1:0", { text: "section text" })).run();

  // Support runs: one terminal, one recently in progress (deferred), one
  // community budget reservation (the other key domain in the same table).
  const brain = createD1SupportBrainStore({ db, storageKey });
  const run = overrides => ({ tenantId: TENANT, runId: "run-1", scopeId: "scope-1", idempotencyKey: "key-1", conversationId: "conversation-1", licenseId: "license-1",
    createdAt: "2026-11-01T00:00:00.000Z", updatedAt: "2026-11-01T00:00:00.000Z", reason: "MODEL_TIMEOUT", customerDraft: "draft", ...overrides });
  await brain.claimRun(run());
  const now = new Date().toISOString();
  await brain.claimRun(run({ runId: "run-2", idempotencyKey: "key-2", reason: "RUN_IN_PROGRESS", createdAt: now, updatedAt: now }), { maxDailyRuns: 100 });
  const budgetKey = await deriveStorageKey(parseStorageKey(OLD), "community-generation-reservations-v1");
  const budgetRow = [TENANT, "run-budget", "community-budget-" + "f".repeat(64), "community-generation-v1", "conversation-1", "license-1", "2026-11-01T00:00:00.000Z", "2026-11-01T00:00:00.000Z"];
  const budgetPayload = await sealString(budgetKey, JSON.stringify({ purpose: "community_generation" }), JSON.stringify(["community-generation-v1", ...budgetRow]));
  await db.prepare("INSERT INTO support_runs (tenant_id,run_id,scope_id,idempotency_key,conversation_id,license_id,payload,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .bind(...budgetRow.slice(0, 6), budgetPayload, budgetRow[6], budgetRow[7]).run();

  // License Pass: an assigned reservation's lease code.
  const passKey = await deriveStorageKey(parseStorageKey(OLD), "license-pass");
  const reservation = "reservation-0001";
  await db.prepare(`INSERT INTO license_pass_reservations (tenant_id, reservation_id, widget_id, entry_id, license_id, claim_hash, state, lease_code, created_at, expires_at, updated_at)
    VALUES (?, ?, 'widget-0001', 'entry-00001', 'license-1', ?, 'assigned', ?, '2026-11-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z')`)
    .bind(TENANT, reservation, "a".repeat(64), await sealString(passKey, "LEASE-CODE-1", `license-pass:lease-code:${TENANT}:${reservation}`)).run();
  // ...and a verified ready lease, bound to its entry instead of a reservation.
  await db.prepare(`INSERT INTO license_pass_ready_leases (tenant_id, widget_id, entry_id, license_id, lease_code, lease_start_at, lease_end_at, share_percentage,
    min_uptime_percentage, duration_months, marketplace_on, state, verified_at, created_at, updated_at)
    VALUES (?, 'widget-0001', 'entry-00002', 'license-2', ?, '2026-11-01T00:00:00.000Z', '2027-11-01T00:00:00.000Z', 45, 90, 12, 0, 'ready',
      '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z')`)
    .bind(TENANT, await sealString(passKey, "READY-CODE-2", `license-pass:ready-lease:${TENANT}:entry-00002`)).run();
}

async function readEveryStore(db, storageKey) {
  const sessions = createD1WalletSessionStore({ db, storageKey });
  await sessions.hydrate();
  const challenge = await sessions.loadChallenge("c".repeat(43));
  const session = await sessions.loadSession("s".repeat(43));
  const lease = await createD1LeaseExtensionStore({ db, storageKey }).claim({ confirmationId: "A".repeat(43), session: { subjectId: SUBJECT, walletAddress: WALLET }, now: 2_000 });
  const settings = await createD1SupportAISettingsStore({ db, storageKey }).load(TENANT, SUBJECT);
  const knowledge = await createD1KnowledgeStore({ db, storageKey }).load(TENANT);
  const guide = await createD1GuideStore({ db, storageKey }).load(TENANT, "guide-1");
  const outbox = await createD1MessagingOutbox({ db, storageKey }).load("confirmation-1", { tenantId: TENANT, subjectId: SUBJECT }, sha("session"));
  const record = await createD1BroadcastCommunityStore({ db, storageKey }).loadRecord(TENANT, "policy", "owner");
  const run = await createD1SupportBrainStore({ db, storageKey }).getRun(TENANT, "run-1");
  const pass = createD1LicensePassStore({ db, storageKey });
  const reservation = await pass.readReservationById("reservation-0001");
  const ready = await pass.listReadyLeasesForReview({ tenantId: TENANT, widgetId: "widget-0001", verifiedBefore: "2026-12-01T00:00:00.000Z", limit: 5 });
  const job = await createD1BroadcastCommunityStore({ db, storageKey }).loadJob(TENANT, "f".repeat(64));
  const guides = createD1GuideStore({ db, storageKey });
  const page = await guides.page(TENANT, "page-r1");
  const sections = await guides.sections(TENANT, [{ revision: "page-r1", sectionCount: 1 }]);
  const agent = createD1AgentStore({ db, storageKey });
  const [conversation] = await agent.listConversations({ accountId: TENANT, subjectId: SUBJECT });
  const action = await agent.getAction({ id: "agent-action-one", accountId: TENANT, subjectId: SUBJECT });
  return {
    agentTitle: conversation.title, agentReply: action.payload.body,
    readyCode: ready.map(entry => entry.leaseCode).join(","), job: job.value.draft, page: page.text, section: sections.map(section => section.text).join(","),
    challenge: challenge?.message, accessToken: session?.accessToken, refreshToken: session?.refreshToken,
    lease: lease.state, leaseSelection: lease.selection?.licenseId, apiKey: settings.apiKey, knowledge: knowledge.text.length, guide: guide.revision,
    outbox: outbox.value.text, record: record.value.enabled, run: run.customerDraft, leaseCode: reservation.leaseCode,
  };
}

test("every encrypted store re-keys with its own AAD and is readable with the new key alone", async t => {
  const db = database(t);
  await seedEveryStore(db, LEGACY);
  const targets = storageRekeyTargets({ db, storageKey: ROTATING });
  assert.deepEqual(targets.map(target => target.name), [
    "auth_challenges", "sessions", "license_pass_reservations", "license_pass_ready_leases", "lease_extension_actions", "support_ai_settings",
    "support_runs", "support_runs.community_budget", "messaging_outbox", "community_records", "community_jobs", "luna_knowledge",
    "luna_guide_jobs", "luna_guide_files", "luna_guide_pages", "luna_guide_sections", "agent_conversations", "agent_actions",
  ]);
  const before = await rekeyStatus(targets, { db });
  assert.equal(before.remaining, 18);

  const totals = await rekeyAll(targets, db, { pageSize: 1, maxPages: 3 });
  for (const [name, counts] of Object.entries(totals)) assert.equal(counts.unreadable, 0, `${name} opened every v1 row with its own AAD`);
  assert.equal(totals.sessions.rewritten, 1);
  assert.equal(totals.support_runs.rewritten, 1);
  assert.equal(totals.support_runs.deferred, 1, "a run still in progress keeps its compare-and-set envelope");
  assert.equal(totals["support_runs.community_budget"].rewritten, 1);
  for (const name of ["community_jobs", "license_pass_ready_leases", "luna_guide_pages", "luna_guide_sections", "luna_knowledge"]) assert.equal(totals[name].rewritten, 1, name);

  const after = await rekeyStatus(targets, { db });
  assert.equal(after.remaining, 1, "only the deferred in-progress run is still v1");
  assert.equal(after.tables.support_runs.remaining, 1);

  // A second full run is a no-op.
  const again = await rekeyAll(targets, db);
  assert.ok(Object.values(again).every(counts => counts.rewritten === 0));

  const expected = { agentTitle: "agent title", agentReply: "agent reply", readyCode: "READY-CODE-2", job: "community draft", page: "page text", section: "section text", challenge: "sign in please", accessToken: "access-secret", refreshToken: "refresh-secret", lease: "claimed", leaseSelection: "license-1",
    apiKey: "sk-test-secret", knowledge: 30_000, guide: "guide-r1", outbox: "hello", record: true, run: "draft", leaseCode: "LEASE-CODE-1" };
  assert.deepEqual(await readEveryStore(db, NEXT_ONLY), expected);
});

test("next-only stores fail closed on rows that were never re-keyed", async t => {
  const db = database(t);
  await seedEveryStore(db, LEGACY);
  await assert.rejects(createD1SupportAISettingsStore({ db, storageKey: NEXT_ONLY }).load(TENANT, SUBJECT), new RegExp(STORAGE_V1_KEY_UNAVAILABLE));
  await assert.rejects(createD1LicensePassStore({ db, storageKey: NEXT_ONLY }).readReservationById("reservation-0001"), new RegExp(STORAGE_V1_KEY_UNAVAILABLE));
  // The session probe sees every sampled row unreadable and refuses to serve.
  await assert.rejects(createD1WalletSessionStore({ db, storageKey: NEXT_ONLY }).hydrate());
});

test("a rotating deployment keeps serving old rows and writes new ones as v2", async t => {
  const db = database(t);
  await seedEveryStore(db, LEGACY);
  assert.deepEqual(await readEveryStore(db, ROTATING), {
    agentTitle: "agent title", agentReply: "agent reply", readyCode: "READY-CODE-2", job: "community draft", page: "page text", section: "section text", challenge: "sign in please", accessToken: "access-secret", refreshToken: "refresh-secret", lease: "claimed", leaseSelection: "license-1",
    apiKey: "sk-test-secret", knowledge: 30_000, guide: "guide-r1", outbox: "hello", record: true, run: "draft", leaseCode: "LEASE-CODE-1" });
  const settings = createD1SupportAISettingsStore({ db, storageKey: ROTATING });
  await settings.save(TENANT, SUBJECT, "settings-r1", { revision: "settings-r2", enabled: false, apiKey: null, updatedAt: "2026-11-02T00:00:00.000Z" });
  const row = await db.prepare("SELECT payload FROM support_ai_settings WHERE tenant_id = ?").bind(TENANT).first();
  assert.equal(envelopeVersion(row.payload), "v2");
});

// ---------------------------------------------------------------------------
// Operator route
// ---------------------------------------------------------------------------

const TOKEN = "operator-rekey-token-".padEnd(48, "x");
const TOKEN_SHA256 = sha(TOKEN);

function operatorEnv(db, overrides = {}) {
  return { DB: db, NODEHUB_STORAGE_KEY: OLD, NODEHUB_STORAGE_KEY_NEXT: NEXT, NODEHUB_OPERATOR_REKEY_TOKEN_SHA256: TOKEN_SHA256, ...overrides };
}

const call = (env, { method = "POST", body = {}, authorization = `Bearer ${TOKEN}`, contentType = "application/json", hasQuery = false } = {}) =>
  handleStorageRekeyRequest({ method, authorization, contentType, hasQuery, readBody: async () => body, env });

test("the operator route is bearer-only, refuses without a real rotation, and reports names and counts only", async t => {
  const db = database(t);
  await seedEveryStore(db, LEGACY);
  assert.equal(STORAGE_REKEY_ROUTE, "/api/operator/storage/rekey");

  assert.equal((await call(operatorEnv(db, { NODEHUB_OPERATOR_REKEY_TOKEN_SHA256: undefined }))).status, 503);
  assert.equal((await call(operatorEnv(db), { authorization: null })).status, 401);
  assert.equal((await call(operatorEnv(db), { authorization: "Bearer " + "y".repeat(48) })).status, 401);
  assert.equal((await call(operatorEnv(db), { method: "DELETE" })).status, 405);

  const legacyOnly = await call(operatorEnv(db, { NODEHUB_STORAGE_KEY_NEXT: undefined }));
  assert.equal(legacyOnly.status, 409);
  assert.equal(legacyOnly.body.error.code, "STORAGE_REKEY_REQUIRES_BOTH_KEYS");
  const sameKey = await call(operatorEnv(db, { NODEHUB_STORAGE_KEY_NEXT: OLD }));
  assert.equal(sameKey.status, 503);
  assert.equal(sameKey.body.error.code, "STORAGE_KEY_ROTATION_INVALID");
  const nextOnly = await call(operatorEnv(db, { NODEHUB_STORAGE_KEY: undefined }));
  assert.equal(nextOnly.body.error.code, "STORAGE_REKEY_REQUIRES_BOTH_KEYS");
  assert.equal((await call(operatorEnv(db), { body: { unexpected: true } })).status, 400);
  assert.equal((await call(operatorEnv(db), { contentType: "text/plain" })).status, 400);
  assert.equal((await call(operatorEnv(db), { body: { cursor: { target: "nope", after: 0 } } })).status, 400);

  const status = await call(operatorEnv(db), { method: "GET" });
  assert.equal(status.status, 200);
  assert.equal(status.body.mode, "rotating");
  assert.equal(status.body.remaining, 18);

  let cursor = null;
  let steps = 0;
  do {
    const step = await call(operatorEnv(db), { body: { ...(cursor ? { cursor } : {}), pageSize: 2, maxPages: 3 } });
    assert.equal(step.status, 200, JSON.stringify(step.body));
    cursor = step.body.cursor;
    steps += 1;
    const serialized = JSON.stringify(step.body);
    for (const secret of ["access-secret", "refresh-secret", "sk-test-secret", "LEASE-CODE-1", TENANT, "s".repeat(43), OLD, NEXT]) assert.ok(!serialized.includes(secret), `step response never carries ${secret.slice(0, 12)}`);
  } while (cursor && steps < 50);
  assert.equal(cursor, null);

  // The new host runs next-only and can still prove what is left.
  const finalStatus = await call(operatorEnv(db, { NODEHUB_STORAGE_KEY: undefined }), { method: "GET" });
  assert.equal(finalStatus.status, 200);
  assert.equal(finalStatus.body.mode, "next-only");
  assert.equal(finalStatus.body.remaining, 1);
  assert.equal(finalStatus.body.tables.support_runs.remaining, 1);
  assert.ok(!JSON.stringify(finalStatus.body).includes(TENANT));
});

test("the BFF serves the route bearer-only through the request boundary", async t => {
  const { createBffRequestHandler } = await import("../bff.mjs");
  const { runNodeHandler } = await import("../runtime/http-bridge.mjs");
  t.mock.method(console, "log", () => {});
  const db = database(t);
  await seedEveryStore(db, LEGACY);
  const handler = createBffRequestHandler({
    env: { DB: db, NODEHUB_STORAGE_KEY: OLD, NODEHUB_STORAGE_KEY_NEXT: NEXT, NODEHUB_OPERATOR_REKEY_TOKEN_SHA256: TOKEN_SHA256,
      NODE_ENV: "development", BFF_MODE: "live", UNETWORK_ALLOWED_ORIGINS: "http://localhost:5173" },
    upstreamFetch: async () => { throw new Error("no upstream permitted"); },
  });
  const request = (method, { authorization = `Bearer ${TOKEN}`, body, origin } = {}) => runNodeHandler(handler, new Request("http://localhost:5173" + STORAGE_REKEY_ROUTE, {
    method, headers: { host: "localhost:5173", ...(origin ? { origin } : {}), ...(authorization ? { authorization } : {}), ...(body ? { "content-type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }));
  assert.equal((await request("GET", { authorization: null })).status, 401);
  assert.equal((await request("OPTIONS", { authorization: null })).status, 405);
  assert.equal((await request("GET", { origin: "https://elsewhere.example" })).status, 403, "a browser origin outside the allowlist never reaches it");
  const status = await request("GET");
  assert.equal(status.status, 200);
  assert.equal((await status.json()).remaining, 18);
  const step = await request("POST", { body: { maxPages: 20, pageSize: 100 } });
  assert.equal(step.status, 200);
  const result = await step.json();
  assert.equal(result.done, true);
  assert.equal(result.remainingInTouchedTables, 1);
});

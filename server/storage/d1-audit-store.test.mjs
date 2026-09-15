/**
 * The D1 audit adapter, against a real SQLite engine as well as a fake.
 *
 * The rows are read back through the committed migration's own columns, because
 * the thing being proven is not "the adapter called `batch`" but "an event that
 * reached the adapter is a row an operator can query, and a credential that
 * reached the adapter is not".
 *
 * `node:sqlite` is required for the schema-backed half; the suite skips itself
 * when the runtime does not provide it rather than failing for an unrelated
 * reason, exactly like `d1-sqlite-integration.test.mjs`.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { MAX_PENDING_EVENTS, createD1AuditStore } from "./d1-audit-store.mjs";
import { readMigrationSql } from "./migration-fixtures.mjs";

// Every migration, in order: the BFF hydrates every durable adapter before the
// handler runs, so the fleet-scan table has to exist in the fixture too.
const MIGRATION = readMigrationSql();
const ACCOUNT_A = `acct_${"1".repeat(32)}`;

// Credential-shaped values. They are assembled rather than written literally so
// the repository's own secret scanners do not have to reason about a fixture.
const JWT = `eyJ${"a".repeat(20)}.${"b".repeat(24)}.${"c".repeat(20)}`;
const SIGNATURE = `0x${"ab".repeat(65)}`;
const WALLET = `0x${"cd".repeat(20)}`;
const SIWE = `unitynodes.io wants you to sign in with your Ethereum account:\n${WALLET}\n\nSign in to NodeHub.`;

let createSqliteD1 = null;
let sqliteUnavailable = false;
try {
  ({ createSqliteD1 } = await import("./d1-sqlite-shim.mjs"));
} catch (error) {
  // Only a genuinely missing `node:sqlite` builtin may skip this suite; anything
  // else wrong inside the shim has to fail loudly instead of silently no-op.
  const missingSqlite = error?.code === "ERR_UNKNOWN_BUILTIN_MODULE" && /node:sqlite\b/.test(String(error?.message));
  if (!missingSqlite) throw error;
  sqliteUnavailable = true;
}

/** A D1-shaped fake that records statements and can be made to fail a write. */
function fakeDb({ failWrites = 0, onBatch = null } = {}) {
  const db = {
    statements: [],
    batches: [],
    failWrites,
    onBatch,
    prepare(sql) {
      const normalized = String(sql).replace(/\s+/g, " ").trim();
      const statement = {
        sql: normalized,
        params: [],
        bind: (...params) => { statement.params = params; return statement; },
        all: async () => ({ results: [] }),
        run: async () => ({ success: true }),
        __execute: () => ({ success: true }),
      };
      db.statements.push(normalized);
      return statement;
    },
    async batch(statements) {
      db.batches.push(statements.map(statement => ({ sql: statement.sql, params: statement.params })));
      if (db.onBatch) await db.onBatch(db);
      if (db.failWrites > 0) {
        db.failWrites -= 1;
        throw new Error("D1_AUDIT_WRITE_ERROR");
      }
      return statements.map(() => ({ success: true }));
    },
  };
  return db;
}

describe("D1 audit store against real SQLite", { skip: sqliteUnavailable ? "node:sqlite unavailable" : false }, () => {
  let db;
  let store;

  beforeEach(() => {
    db = createSqliteD1({});
    db.exec(MIGRATION);
    // `audit_events.account_id` is a real reference now, so a row that names an
    // account needs that account row to exist first — the same order the request
    // boundary uses, where the tenant directory flushes ahead of the audit
    // store. Without this the foreign key rejects the whole batch and the
    // fixture would be asserting against an empty table.
    db.exec(`INSERT INTO accounts (id, unetwork_subject, wallet_address, status, plan_id, created_at, updated_at)
      VALUES ('${ACCOUNT_A}', 'subject-audit-fixture', '0x${"1".repeat(40)}', 'active', 'pilot', '2026-04-01T09:30:00.000Z', '2026-04-01T09:30:00.000Z');`);
    store = createD1AuditStore({ db });
  });

  afterEach(() => { db?.close?.(); });

  async function auditRows() {
    // Ordered by rowid, not by the audit columns: two events inside one request
    // share a millisecond and the id is random, so insertion order is the only
    // ordering that means anything here.
    const result = await db.prepare("SELECT id, account_id, event_type, metadata, created_at FROM audit_events ORDER BY rowid").all();
    return result.results;
  }

  it("writes one queryable row per event, with the account scope the event had", async () => {
    const clocked = createD1AuditStore({ db, now: () => Date.parse("2026-04-01T09:30:00.000Z") });
    const events = [
      { eventType: "account_created", accountId: ACCOUNT_A, metadata: { planId: "pilot" } },
      { eventType: "login_success", accountId: ACCOUNT_A, metadata: { chainId: 8453, origin: "http://localhost:5173", planId: "pilot" } },
      { eventType: "login_failed", accountId: null, metadata: { reason: "WALLET_SIGNATURE_INVALID" } },
      { eventType: "logout", accountId: null, metadata: { upstreamRevoked: true } },
      { eventType: "subscription_changed", accountId: ACCOUNT_A, metadata: { eventId: "evt_1", planId: "operator", status: "active" } },
      { eventType: "billing_event_processed", accountId: ACCOUNT_A, metadata: { eventId: "evt_1", state: "applied" } },
      { eventType: "message_assist_used", accountId: ACCOUNT_A, metadata: { route: "draft", quantity: 1 } },
      { eventType: "authorization_denied", accountId: ACCOUNT_A, metadata: { capability: "account.read", reason: "SUBSCRIPTION_INACTIVE" } },
    ];
    for (const event of events) clocked.record(event);
    await clocked.flush();

    const rows = await auditRows();
    assert.equal(rows.length, events.length);
    assert.deepEqual(rows.map(row => row.event_type), events.map(event => event.eventType));
    assert.deepEqual(rows.map(row => JSON.parse(row.metadata)), events.map(event => event.metadata));
    assert.equal(rows[2].account_id, null, "a failed sign-in has no account to name");
    assert.equal(rows[3].account_id, null);
    assert.equal(rows[1].account_id, ACCOUNT_A);
    for (const row of rows) {
      assert.match(row.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
      assert.equal(row.created_at, "2026-04-01T09:30:00.000Z");
    }
    assert.deepEqual(clocked.stats(), { written: events.length, dropped: 0, failures: 0 });
    assert.equal(clocked.pending(), 0);
  });

  it("cannot store a token, a signature, a wallet address, a SIWE message or a key", async () => {
    // A hostile caller reaching the adapter directly, with every shape the trail
    // must never hold — in an unknown field and in an allowlisted one.
    store.record({
      eventType: "login_failed",
      accountId: WALLET,
      metadata: {
        reason: "WALLET_SIGNATURE_INVALID",
        accessToken: JWT,
        refresh_token: JWT,
        signature: SIGNATURE,
        walletAddress: WALLET,
        message: SIWE,
        secret: "a".repeat(64),
        body: JSON.stringify({ password: "hunter2" }),
      },
    });
    store.record({ eventType: "login_failed", accountId: null, metadata: { reason: SIGNATURE } });
    store.record({ eventType: "authorization_denied", accountId: null, metadata: { capability: "account.read", reason: JWT } });
    await store.flush();

    const rows = await auditRows();
    assert.deepEqual(rows.map(row => JSON.parse(row.metadata)), [
      { reason: "WALLET_SIGNATURE_INVALID" },
      {},
      { capability: "account.read" },
    ]);
    // The whole table, serialized: no field, no column and no id can carry a
    // credential, not merely the columns this test thought to check.
    const serialized = JSON.stringify(rows);
    for (const secret of [JWT, SIGNATURE, WALLET, SIWE, "hunter2", "a".repeat(64)]) {
      assert.equal(serialized.includes(secret), false, `the table must not contain ${secret.slice(0, 12)}…`);
    }
    // An account scope that is not an account id is dropped rather than stored.
    assert.equal(rows[0].account_id, null);
  });

  it("issues no read on hydrate, and one insert per event on flush", async () => {
    const fake = fakeDb();
    const isolated = createD1AuditStore({ db: fake });
    await isolated.hydrate();
    assert.deepEqual(fake.statements, [], "hydrate must not query a table nothing reads");

    isolated.record({ eventType: "logout", accountId: null, metadata: { upstreamRevoked: false } });
    await isolated.flush();
    assert.equal(fake.batches.length, 1);
    assert.match(fake.batches[0][0].sql, /^INSERT INTO audit_events \(id, account_id, event_type, metadata, created_at\) VALUES/);
    assert.equal(fake.batches[0][0].params[1], null);
    assert.equal(fake.batches[0][0].params[2], "logout");
    assert.equal(fake.batches[0][0].params[3], JSON.stringify({ upstreamRevoked: false }));
  });

  it("swallows a failed delivery, counts it, and retries the same events", async (t) => {
    const errors = [];
    t.mock.method(console, "error", (line) => { errors.push(line); });
    const fake = fakeDb({ failWrites: 1 });
    const isolated = createD1AuditStore({ db: fake });
    isolated.record({ eventType: "login_failed", accountId: null, metadata: { reason: "WALLET_SIGNATURE_MISMATCH" } });

    // The contract every other adapter would fail the request on; here it must
    // resolve, because an audit write may never fail the request it describes.
    await isolated.flush();
    assert.deepEqual(isolated.stats(), { written: 0, dropped: 0, failures: 1 });
    assert.equal(isolated.pending(), 1, "a transient failure leaves the event queued for the next request");
    assert.equal(errors.length, 1);
    const reported = JSON.parse(errors[0]);
    assert.equal(reported.event, "audit_delivery_failed");
    assert.equal(reported.requeued, 1);
    assert.deepEqual(Object.keys(reported).sort(), ["code", "dropped", "event", "requeued"]);
    assert.equal(JSON.stringify(reported).includes("WALLET_SIGNATURE_MISMATCH"), false, "the log line is counters and a code only");

    await isolated.flush();
    assert.deepEqual(isolated.stats(), { written: 1, dropped: 0, failures: 1 });
    assert.equal(isolated.pending(), 0);
  });

  it("keeps a permanently failing queue bounded instead of growing without limit", async (t) => {
    t.mock.method(console, "error", () => {});
    const fake = fakeDb();
    fake.failWrites = Number.MAX_SAFE_INTEGER;
    const isolated = createD1AuditStore({ db: fake });
    let insertWhileWriting = true;
    fake.onBatch = () => {
      // Events that arrive while a write is suspended belong to a later drain:
      // they must not be discarded, and they must not make the queue unbounded.
      if (!insertWhileWriting) return;
      insertWhileWriting = false;
      for (let index = 0; index < 10; index += 1) {
        isolated.record({ eventType: "logout", accountId: null, metadata: { upstreamRevoked: index % 2 === 0 } });
      }
    };
    for (let index = 0; index < MAX_PENDING_EVENTS; index += 1) {
      isolated.record({ eventType: "logout", accountId: null, metadata: { upstreamRevoked: true } });
    }
    assert.throws(
      () => isolated.record({ eventType: "logout", accountId: null, metadata: {} }),
      /AUDIT_STORE_CAPACITY_EXCEEDED/,
    );

    await isolated.flush();
    assert.equal(isolated.stats().failures, 1);
    assert.equal(isolated.pending(), MAX_PENDING_EVENTS, "the newest events are kept");
    assert.equal(isolated.stats().dropped, 10, "what does not fit is dropped and counted, never silently lost");
  });

  it("rejects an unusable configuration and freezes its surface", () => {
    assert.throws(() => createD1AuditStore({}), /AUDIT_STORE_CONFIG_INVALID/);
    assert.throws(() => createD1AuditStore({ db: {} }), /AUDIT_STORE_CONFIG_INVALID/);
    assert.throws(() => createD1AuditStore({ db: { prepare() {} } }), /AUDIT_STORE_CONFIG_INVALID/);
    assert.equal(typeof store.record, "function");
    assert.equal(typeof store.hydrate, "function");
    assert.equal(typeof store.flush, "function");
    assert.equal(Object.isFrozen(store), true);
  });
});

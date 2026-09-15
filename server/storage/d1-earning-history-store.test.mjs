import test from "node:test";
import assert from "node:assert/strict";
import { assertEarningHistoryStore } from "./contract.mjs";
import { createD1EarningLicenseSnapshotStore, DEFAULT_MAX_SNAPSHOTS, MAX_SNAPSHOT_AGE_DAYS } from "./d1-earning-history-store.mjs";

const SUBJECT = "unity-subject-1";
const OTHER_SUBJECT = "unity-subject-2";
const WALLET = `0x${"ab".repeat(20)}`;
const MIXED_WALLET = `0x${"AB".repeat(20)}`;
const OTHER_WALLET = `0x${"cd".repeat(20)}`;
const STORAGE_KEY = "7f".repeat(32);
const DAY_MS = 86_400_000;
const NOW = Date.parse("2026-09-13T12:00:00.000Z");

const session = { subjectId: SUBJECT, walletAddress: WALLET };
const otherSubjectSession = { subjectId: OTHER_SUBJECT, walletAddress: WALLET };
const otherWalletSession = { subjectId: SUBJECT, walletAddress: OTHER_WALLET };

function normalize(sql) {
  return String(sql).replace(/\s+/g, " ").trim();
}

function rowKey(subject, wallet, date) {
  return [subject, wallet, date].join("\u0000");
}

class FakeStatement {
  constructor(db, sql, params = []) {
    this.db = db;
    this.sql = sql;
    this.params = params;
  }

  bind(...params) {
    return new FakeStatement(this.db, this.sql, params);
  }

  async all() {
    if (this.db.failReads > 0) {
      this.db.failReads -= 1;
      throw new Error("D1_READ_ERROR");
    }
    this.db.statements.push(this.sql);
    return this.db.select(this.sql, this.params);
  }

  async first() {
    const result = await this.all();
    return result.results[0] ?? null;
  }

  async run() {
    this.db.statements.push(this.sql);
    return this.db.execute(this.sql, this.params);
  }
}

class FakeD1 {
  constructor() {
    this.rows = new Map();
    this.statements = [];
    this.failWrites = 0;
    this.failReads = 0;
    this.batchCalls = 0;
  }

  prepare(sql) {
    return new FakeStatement(this, normalize(sql));
  }

  /** Insert a row the way an older or foreign writer would, bypassing the adapter. */
  seed(row) {
    this.rows.set(rowKey(row.unetwork_subject, row.wallet_address, row.observed_date), {
      account_id: null,
      created_at: "2026-09-13T09:00:00.000Z",
      updated_at: "2026-09-13T09:00:00.000Z",
      ...row,
    });
  }

  select(sql, params = []) {
    if (sql.startsWith("SELECT") && sql.includes("FROM earning_history")) {
      // The adapter bounds the read by age, and ISO-8601 UTC strings compare
      // lexicographically in the same order as in time.
      return { results: [...this.rows.values()].filter(row => String(row.observed_at) >= String(params[0])).map(row => ({ ...row })) };
    }
    throw new Error(`UNEXPECTED_SELECT: ${sql}`);
  }

  execute(sql, params) {
    if (sql.startsWith("INSERT INTO earning_history")) {
      const [subject, wallet, observedAt, observedDate, totalLicenses, last24h, last7d, last30d, createdAt, updatedAt] = params;
      const key = rowKey(subject, wallet, observedDate);
      const previous = this.rows.get(key);
      this.rows.set(key, {
        account_id: previous?.account_id ?? null,
        unetwork_subject: subject,
        wallet_address: wallet,
        observed_at: observedAt,
        observed_date: observedDate,
        total_licenses: totalLicenses,
        last_24h: last24h,
        last_7d: last7d,
        last_30d: last30d,
        created_at: previous?.created_at ?? createdAt,
        updated_at: updatedAt,
      });
      return { success: true };
    }
    if (sql.startsWith("DELETE FROM earning_history")) {
      if (sql.includes("WHERE observed_at < ?")) {
        for (const [key, row] of this.rows) if (String(row.observed_at) < String(params[0])) this.rows.delete(key);
      } else {
        this.rows.delete(rowKey(params[0], params[1], params[2]));
      }
      return { success: true };
    }
    throw new Error(`UNEXPECTED_WRITE: ${sql}`);
  }

  async batch(statements) {
    if (this.failWrites > 0) {
      this.failWrites -= 1;
      throw new Error("D1_ERROR");
    }
    this.batchCalls += 1;
    for (const statement of statements) await statement.run();
  }
}

function storeOn(db, options = {}) {
  return createD1EarningLicenseSnapshotStore({ db, storageKey: STORAGE_KEY, now: () => NOW, ...options });
}

function scan(fetchedAt, overrides = {}) {
  return { coverage: "complete", totalLicenses: 10, last24h: 2, last7Days: 4, last30Days: 7, fetchedAt, ...overrides };
}

test("an observed scan survives a fresh isolate through D1", async () => {
  const db = new FakeD1();
  const writer = storeOn(db);
  await writer.hydrate();
  assert.deepEqual(writer.read(session), []);

  writer.record(session, scan("2026-09-13T11:00:00.000Z"));
  await writer.flush();

  assert.deepEqual([...db.rows.values()], [{
    account_id: null,
    unetwork_subject: SUBJECT,
    wallet_address: WALLET,
    observed_at: "2026-09-13T11:00:00.000Z",
    observed_date: "2026-09-13",
    total_licenses: 10,
    last_24h: 2,
    last_7d: 4,
    last_30d: 7,
    created_at: "2026-09-13T12:00:00.000Z",
    updated_at: "2026-09-13T12:00:00.000Z",
  }]);

  // A new store object is what a Worker isolate recycle looks like.
  const reader = storeOn(db);
  await reader.hydrate();
  assert.deepEqual(reader.read(session), [
    { date: "2026-09-13", observedAt: "2026-09-13T11:00:00.000Z", totalLicenses: 10, last24h: 2, last7Days: 4, last30Days: 7 },
  ]);
});

test("a second scan of the same UTC day replaces the row instead of adding one", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  store.record(session, scan("2026-09-13T08:00:00.000Z"));
  store.record(session, scan("2026-09-13T19:00:00.000Z", { last24h: 3, last7Days: 5, last30Days: 8 }));
  await store.flush();

  assert.equal(db.rows.size, 1);
  assert.deepEqual(store.read(session), [
    { date: "2026-09-13", observedAt: "2026-09-13T19:00:00.000Z", totalLicenses: 10, last24h: 3, last7Days: 5, last30Days: 8 },
  ]);

  const reader = storeOn(db);
  await reader.hydrate();
  assert.equal(reader.read(session).length, 1);
});

test("a read window returns exactly the observed days and never fills a gap with zero", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  store.record(session, scan("2026-09-04T09:00:00.000Z", { last24h: 1, last7Days: 2, last30Days: 3 }));
  store.record(session, scan("2026-09-08T09:00:00.000Z", { last24h: 2, last7Days: 4, last30Days: 6 }));
  store.record(session, scan("2026-09-13T09:00:00.000Z", { last24h: 3, last7Days: 5, last30Days: 7 }));
  await store.flush();

  const reader = storeOn(db);
  await reader.hydrate();
  assert.deepEqual(reader.read(session).map(row => row.date), ["2026-09-04", "2026-09-08", "2026-09-13"]);
  assert.deepEqual(reader.read(session, 7).map(row => row.date), ["2026-09-08", "2026-09-13"]);
  assert.deepEqual(reader.read(session, 1).map(row => row.date), ["2026-09-13"]);

  const week = reader.read(session, 7);
  // Days inside the window with no scan are absent, not zero rows.
  assert.equal(week.some(row => row.date === "2026-09-07"), false);
  assert.equal(week.some(row => row.date === "2026-09-09"), false);
  assert.deepEqual(week.find(row => row.date === "2026-09-13"), {
    date: "2026-09-13", observedAt: "2026-09-13T09:00:00.000Z", totalLicenses: 10, last24h: 3, last7Days: 5, last30Days: 7,
  });

  // Rows are clones: a caller cannot rewrite the working set through a read.
  const mutated = reader.read(session, 1)[0];
  mutated.date = "1999-01-01";
  mutated.last30Days = 999;
  assert.deepEqual(reader.read(session, 1), [
    { date: "2026-09-13", observedAt: "2026-09-13T09:00:00.000Z", totalLicenses: 10, last24h: 3, last7Days: 5, last30Days: 7 },
  ]);
});

test("the read window only accepts 1..365 whole days", () => {
  const store = storeOn(new FakeD1());
  assert.throws(() => store.read(session, 0), /EARNING_SNAPSHOT_RANGE_INVALID/);
  assert.throws(() => store.read(session, 366), /EARNING_SNAPSHOT_RANGE_INVALID/);
  assert.throws(() => store.read(session, 1.5), /EARNING_SNAPSHOT_RANGE_INVALID/);
  assert.throws(() => store.read(session, "30"), /EARNING_SNAPSHOT_RANGE_INVALID/);
  assert.deepEqual(store.read(session, 365), []);
});

test("the per-key snapshot bound keeps only the newest observations", async () => {
  const db = new FakeD1();
  const store = storeOn(db, { maxSnapshots: 3 });
  for (const day of ["2026-09-09", "2026-09-10", "2026-09-11", "2026-09-12", "2026-09-13"]) {
    store.record(session, scan(`${day}T09:00:00.000Z`));
    await store.flush();
  }

  assert.deepEqual(store.read(session).map(row => row.date), ["2026-09-11", "2026-09-12", "2026-09-13"]);
  assert.equal(db.rows.size, 3);
  assert.equal(db.rows.has(rowKey(SUBJECT, WALLET, "2026-09-09")), false, "a pruned day is deleted from D1, not just from memory");
  assert.equal(db.rows.has(rowKey(SUBJECT, WALLET, "2026-09-10")), false);

  const reader = storeOn(db);
  await reader.hydrate();
  assert.deepEqual(reader.read(session).map(row => row.date), ["2026-09-11", "2026-09-12", "2026-09-13"]);
});

test("a failed durable write leaves the working set at its previous value", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  store.record(session, scan("2026-09-12T09:00:00.000Z"));
  await store.flush();
  assert.deepEqual(store.read(session).map(row => row.date), ["2026-09-12"]);

  store.record(session, scan("2026-09-13T09:00:00.000Z", { last24h: 4 }));
  db.failWrites = 1;
  const failure = await store.flush().then(() => null, (error) => error);
  assert.equal(failure?.message, "EARNING_SNAPSHOT_STORAGE_UNAVAILABLE");
  assert.equal(failure?.cause?.message, "D1_ERROR");
  assert.equal(db.rows.size, 1, "no row landed");
  assert.deepEqual(store.read(session), [
    { date: "2026-09-12", observedAt: "2026-09-12T09:00:00.000Z", totalLicenses: 10, last24h: 2, last7Days: 4, last30Days: 7 },
  ]);

  // A fresh isolate sees only what the database actually holds.
  const reader = storeOn(db);
  await reader.hydrate();
  assert.deepEqual(reader.read(session).map(row => row.date), ["2026-09-12"]);

  // The adapter is usable again once the transient failure is over.
  store.record(session, scan("2026-09-13T09:00:00.000Z", { last24h: 4 }));
  await store.flush();
  assert.deepEqual(store.read(session).map(row => row.date), ["2026-09-12", "2026-09-13"]);
});

test("two subjects or two wallets never share observed rows", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  store.record(session, scan("2026-09-13T09:00:00.000Z", { last24h: 2 }));
  store.record(otherSubjectSession, scan("2026-09-13T09:00:00.000Z", { last24h: 5 }));
  store.record(otherWalletSession, scan("2026-09-13T09:00:00.000Z", { last24h: 6 }));
  await store.flush();
  assert.equal(db.rows.size, 3);

  const reader = storeOn(db);
  await reader.hydrate();
  assert.deepEqual(reader.read(session).map(row => row.last24h), [2]);
  assert.deepEqual(reader.read(otherSubjectSession).map(row => row.last24h), [5]);
  assert.deepEqual(reader.read(otherWalletSession).map(row => row.last24h), [6]);
  assert.deepEqual(reader.read({ subjectId: OTHER_SUBJECT, walletAddress: OTHER_WALLET }), []);
});

test("a mixed-case wallet folds onto the same lowercase row for the day", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  store.record(session, scan("2026-09-13T09:00:00.000Z"));
  store.record({ subjectId: SUBJECT, walletAddress: MIXED_WALLET }, scan("2026-09-13T10:00:00.000Z", { last30Days: 9 }));
  await store.flush();

  assert.equal(db.rows.size, 1);
  assert.equal([...db.rows.values()][0].wallet_address, WALLET);

  const reader = storeOn(db);
  await reader.hydrate();
  assert.deepEqual(reader.read({ subjectId: SUBJECT, walletAddress: MIXED_WALLET }).map(row => row.last30Days), [9]);
});

test("only a complete server-observed scan is recordable", () => {
  const db = new FakeD1();
  const store = storeOn(db);
  assert.throws(() => store.record(session, { ...scan("2026-09-13T09:00:00.000Z"), coverage: "partial" }), /EARNING_SNAPSHOT_INCOMPLETE/);
  assert.throws(() => store.record(session, { ...scan("2026-09-13T09:00:00.000Z"), last7Days: -1 }), /EARNING_SNAPSHOT_LAST7_DAYS_INVALID/);
  assert.throws(() => store.record(session, { ...scan("2026-09-13T09:00:00.000Z"), totalLicenses: 1.5 }), /EARNING_SNAPSHOT_TOTAL_LICENSES_INVALID/);
  assert.throws(() => store.record(session, scan("not-a-date")), /EARNING_SNAPSHOT_TIMESTAMP_INVALID/);
  assert.throws(() => store.record({ subjectId: "", walletAddress: WALLET }, scan("2026-09-13T09:00:00.000Z")), /EARNING_SNAPSHOT_SUBJECT_INVALID/);
  assert.throws(() => store.record({ subjectId: SUBJECT }, scan("2026-09-13T09:00:00.000Z")), /EARNING_SNAPSHOT_SUBJECT_INVALID/);
  assert.deepEqual(store.read(session), []);
  assert.equal(db.batchCalls, 0);
});

test("hydrate reads the table once per isolate", async () => {
  const db = new FakeD1();
  const store = storeOn(db);

  await Promise.all([store.hydrate(), store.hydrate()]);
  await store.hydrate();

  assert.equal(db.statements.filter(sql => sql.startsWith("SELECT")).length, 1);
});

test("a transient read failure is retryable instead of poisoning the isolate", async () => {
  const db = new FakeD1();
  const store = storeOn(db);

  db.failReads = 1;
  await assert.rejects(store.hydrate(), /D1_READ_ERROR/);

  // The rejected memo must not be cached for the isolate's lifetime.
  await store.hydrate();
  assert.deepEqual(store.read(session), []);
});

test("a table whose rows are all unreadable fails closed instead of looking empty", async () => {
  const db = new FakeD1();
  // A mixed-case wallet cannot rebuild the application key or satisfy the
  // migration's canonical check, so it is a key-shape failure.
  db.seed({ unetwork_subject: SUBJECT, wallet_address: MIXED_WALLET, observed_at: "2026-09-13T09:00:00.000Z", observed_date: "2026-09-13", total_licenses: 10, last_24h: 2, last_7d: 4, last_30d: 7 });
  await assert.rejects(storeOn(db).hydrate(), /EARNING_SNAPSHOT_STORAGE_INVALID/);

  // The same posture for a row whose date disagrees with its timestamp.
  const second = new FakeD1();
  second.seed({ unetwork_subject: SUBJECT, wallet_address: WALLET, observed_at: "2026-09-13T09:00:00.000Z", observed_date: "2026-09-12", total_licenses: 10, last_24h: 2, last_7d: 4, last_30d: 7 });
  await assert.rejects(storeOn(second).hydrate(), /EARNING_SNAPSHOT_STORAGE_INVALID/);
});

test("one unreadable row is scoped to itself, logged redacted, and left in place", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  store.record(session, scan("2026-09-13T09:00:00.000Z"));
  await store.flush();
  db.seed({ unetwork_subject: OTHER_SUBJECT, wallet_address: OTHER_WALLET, observed_at: "2026-09-13T09:00:00.000Z", observed_date: "2026-09-12", total_licenses: 10, last_24h: 2, last_7d: 4, last_30d: 7 });

  const events = [];
  const original = console.error;
  console.error = (line) => events.push(String(line));
  try {
    const reader = storeOn(db);
    await reader.hydrate();
    assert.deepEqual(reader.read(session).map(row => row.date), ["2026-09-13"]);
    assert.deepEqual(reader.read(otherWalletSession), []);
    assert.deepEqual(reader.unreadable(), { rows: 1, truncated: 0 });
  } finally {
    console.error = original;
  }

  assert.equal(events.length, 1);
  assert.deepEqual(JSON.parse(events[0]), { event: "earning_history_storage_rows_unreadable", rows: 1, truncated: 0 });
  assert.equal(events[0].includes(OTHER_WALLET), false);
  assert.equal(events[0].includes(OTHER_SUBJECT), false);
  assert.equal(db.rows.size, 2, "the unreadable row is kept for investigation");
});

test("rows outside the retention window are dropped and purged", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  const aged = new Date(NOW - (MAX_SNAPSHOT_AGE_DAYS + 1) * DAY_MS).toISOString();
  store.record(session, scan(aged));
  await store.flush();
  assert.equal(db.rows.size, 1);

  // A later observation prunes the aged day and deletes its row.
  store.record(session, scan("2026-09-13T09:00:00.000Z"));
  await store.flush();
  assert.deepEqual([...db.rows.values()].map(row => row.observed_date), ["2026-09-13"]);

  // A fresh isolate purges anything older than the window before loading it.
  db.seed({ unetwork_subject: OTHER_SUBJECT, wallet_address: OTHER_WALLET, observed_at: aged, observed_date: aged.slice(0, 10), total_licenses: 1, last_24h: 1, last_7d: 1, last_30d: 1 });
  const reader = storeOn(db);
  await reader.hydrate();
  assert.equal(db.rows.size, 1);
  assert.deepEqual(reader.read(otherWalletSession), []);
});

test("a converged state performs no write", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  store.record(session, scan("2026-09-13T09:00:00.000Z"));
  await store.flush();

  const before = db.batchCalls;
  await store.flush();
  assert.equal(db.batchCalls, before);
});

test("the store satisfies the earning-history contract and is frozen", () => {
  const store = storeOn(new FakeD1());
  assert.equal(assertEarningHistoryStore(store), store);
  assert.equal(Object.isFrozen(store), true);
  assert.throws(() => { store.record = () => {}; }, TypeError);
});

test("the adapter accepts the wired configuration and rejects unusable options", () => {
  assert.throws(() => createD1EarningLicenseSnapshotStore(), /EARNING_SNAPSHOT_STORAGE_CONFIG_INVALID/);
  assert.throws(() => createD1EarningLicenseSnapshotStore({ db: {} }), /EARNING_SNAPSHOT_STORAGE_CONFIG_INVALID/);
  assert.throws(() => createD1EarningLicenseSnapshotStore({ db: new FakeD1(), storageKey: "not-hex" }), /STORAGE_KEY_INVALID/);
  assert.throws(() => createD1EarningLicenseSnapshotStore({ db: new FakeD1(), storageKey: new Uint8Array(31) }), /EARNING_SNAPSHOT_STORAGE_CONFIG_INVALID/);
  assert.throws(() => createD1EarningLicenseSnapshotStore({ db: new FakeD1(), maxSnapshots: 0 }), /EARNING_SNAPSHOT_LIMIT_INVALID/);
  assert.throws(() => createD1EarningLicenseSnapshotStore({ db: new FakeD1(), maxSnapshots: DEFAULT_MAX_SNAPSHOTS + 1 }), /EARNING_SNAPSHOT_LIMIT_INVALID/);
  // The Worker Secret is optional here because nothing is encrypted, so the
  // store also constructs from a bare D1 binding.
  assert.equal(assertEarningHistoryStore(createD1EarningLicenseSnapshotStore({ db: new FakeD1() })) !== null, true);
});

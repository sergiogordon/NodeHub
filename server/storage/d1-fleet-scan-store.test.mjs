/**
 * The durable fleet-scan job store.
 *
 * Two layers, for the reason the other adapter suites give:
 *
 *   - a hand-written D1 stand-in drives the behaviour that is the store's own
 *     (account scoping, the ceiling, the retention sweep, first-writer-wins, and
 *     a failing database that must not be reported as a delivered write);
 *   - the real-SQLite shim hands the *real* statements to a real engine, so the
 *     migration's constraints, the guarded insert's count inside the statement,
 *     and the text comparison the retention window relies on are exercised the
 *     way D1 exercises them.
 *
 * `node:sqlite` is required for the second layer; it skips itself when the
 * runtime does not provide it rather than failing for an unrelated reason.
 */
import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";
import { createFleetScanService } from "../fleet-scan-service.mjs";
import { MAX_OUTCOME_CHARS, createD1FleetScanJobStore } from "./d1-fleet-scan-store.mjs";
import { readMigrations } from "./migration-fixtures.mjs";

const STORAGE_KEY = "3b".repeat(32);
const CLOCK = Date.parse("2026-09-15T00:00:00.000Z");
const RETENTION_MS = 60_000;
const OWNER = "uno-user:0x" + "a".repeat(40);
const FOREIGN = "uno-user:0x" + "b".repeat(40);
const TERMINAL = new Set(["succeeded", "failed"]);

let createSqliteD1 = null;
let sqliteUnavailable = false;
try {
  ({ createSqliteD1 } = await import("./d1-sqlite-shim.mjs"));
} catch (error) {
  // Only a genuinely missing `node:sqlite` builtin may skip the SQL layer. A
  // syntax error or a broken specifier inside the shim has to fail loudly
  // rather than turning the layer into a silent no-op.
  const missingSqlite = error?.code === "ERR_UNKNOWN_BUILTIN_MODULE" && /node:sqlite\b/.test(String(error?.message));
  if (!missingSqlite) throw error;
  sqliteUnavailable = true;
}

// Every committed migration, in filename order. The whole list is applied so a
// new migration is not a change to this fixture; `0002` is still looked up on
// its own because this suite asserts against its text.
const MIGRATIONS = readMigrations();
const FLEET_MIGRATION_FILE = MIGRATIONS.find(({ name }) => name === "0002_fleet_scan_jobs.sql");
if (!FLEET_MIGRATION_FILE) throw new Error("migrations/0002_fleet_scan_jobs.sql is missing");
const FLEET_MIGRATION = FLEET_MIGRATION_FILE.sql;

function normalize(sql) {
  return String(sql).replace(/\s+/g, " ").trim();
}

function isRetained(row, cutoff) {
  return !(TERMINAL.has(row.status) && row.finished_at !== null && row.finished_at <= cutoff);
}

/**
 * A D1 stand-in with exactly the six statements this adapter issues, and with
 * the behaviours the tests turn on: `meta.changes` for every write (the guarded
 * insert's refusal is only observable through it), a write budget, and a read
 * budget.
 */
class FakeD1 {
  constructor() {
    this.rows = new Map();
    this.failWrites = 0;
    this.failReads = 0;
    this.reads = 0;
  }

  prepare(sql) {
    const text = normalize(sql);
    const handle = (params) => ({
      text,
      params,
      bind: (...more) => handle([...params, ...more]),
      all: async () => {
        if (this.failReads > 0) {
          if (this.failReads !== Infinity) this.failReads -= 1;
          throw new Error("D1_READ_ERROR");
        }
        this.reads += 1;
        const selected = [...this.rows.values()]
          .filter(row => (text.includes("WHERE NOT (") ? isRetained(row, params[0]) : row.job_id === params[0]))
          .sort((left, right) => (left.started_at === right.started_at ? left.job_id.localeCompare(right.job_id) : left.started_at.localeCompare(right.started_at)));
        const limit = /LIMIT (\d+)$/.exec(text);
        return { success: true, results: limit ? selected.slice(0, Number(limit[1])) : selected };
      },
      run: async () => {
        if (this.failWrites > 0) {
          if (this.failWrites !== Infinity) this.failWrites -= 1;
          throw new Error("D1_WRITE_ERROR");
        }
        return this.execute(text, params);
      },
    });
    return handle([]);
  }

  async batch(statements) {
    for (const statement of statements) await statement.run();
    return statements.map(() => ({ success: true }));
  }

  execute(sql, params) {
    if (sql.startsWith("INSERT INTO fleet_scan_jobs")) {
      const [jobId, accountId, executor, status, startedAt, updatedAt, finishedAt, outcome, cutoff, maxJobs] = params;
      const retained = [...this.rows.values()].filter(row => isRetained(row, cutoff)).length;
      if (retained >= maxJobs) return { success: true, meta: { changes: 0 } };
      if (this.rows.has(jobId)) throw new Error("UNIQUE constraint failed: fleet_scan_jobs.job_id");
      this.rows.set(jobId, { job_id: jobId, account_id: accountId, executor, status, started_at: startedAt, updated_at: updatedAt, finished_at: finishedAt, outcome });
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.startsWith("UPDATE fleet_scan_jobs")) {
      const [status, updatedAt, finishedAt, outcome, jobId, accountId] = params;
      const row = this.rows.get(jobId);
      if (!row || row.account_id !== accountId || TERMINAL.has(row.status)) return { success: true, meta: { changes: 0 } };
      this.rows.set(jobId, { ...row, status, updated_at: updatedAt, finished_at: finishedAt, outcome });
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.startsWith("DELETE FROM fleet_scan_jobs WHERE job_id")) {
      return { success: true, meta: { changes: this.rows.delete(params[0]) ? 1 : 0 } };
    }
    if (sql.startsWith("DELETE FROM fleet_scan_jobs WHERE status IN")) {
      let changes = 0;
      for (const [id, row] of [...this.rows]) {
        if (TERMINAL.has(row.status) && !isRetained(row, params[0])) {
          this.rows.delete(id);
          changes += 1;
        }
      }
      return { success: true, meta: { changes } };
    }
    throw new Error(`UNEXPECTED_WRITE: ${sql}`);
  }
}

let clock = CLOCK;

function storeOn(db, options = {}) {
  return createD1FleetScanJobStore({ db, storageKey: STORAGE_KEY, now: () => clock, maxJobs: 2, retentionMs: RETENTION_MS, ...options });
}

function jobId(index) {
  return `job-${String(index).padStart(8, "0")}`;
}

/** The record `start()` builds, as it hands it to the store. */
function record({ id = jobId(1), accountId = OWNER, status = "running", executor = "synchronousFleetScanExecutor" } = {}) {
  const stamp = new Date(clock).toISOString();
  return { jobId: id, accountId, status, executor, startedAt: stamp, updatedAt: stamp, finishedAt: null, outcome: null };
}

/** The terminal mutation the service's `complete()` performs on that record. */
function completeIn(value, outcome = successOutcome()) {
  value.status = "succeeded";
  value.updatedAt = new Date(clock).toISOString();
  value.finishedAt = new Date(clock).toISOString();
  value.outcome = outcome;
  return value;
}

function successOutcome(overrides = {}) {
  return {
    state: "ok",
    source: "upstream",
    coverage: "complete",
    totalLicenses: 3,
    rowCount: 3,
    startedAt: "2026-09-15T00:00:00.000Z",
    fetchedAt: "2026-09-15T00:00:05.000Z",
    ...overrides,
  };
}

function thrown(run) {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("expected the call to throw");
}

beforeEach(() => {
  clock = CLOCK;
});

test("a job round-trips through D1, and a fresh isolate reads it back", async () => {
  const db = new FakeD1();
  const writer = storeOn(db);
  await writer.hydrate();
  writer.insert(record());
  await writer.flush();

  const stored = db.rows.get(jobId(1));
  assert.equal(stored.account_id, OWNER);
  assert.equal(stored.status, "running");
  assert.equal(stored.finished_at, null);
  assert.equal(stored.outcome, null);

  // A new store object is what an isolate recycle looks like: its working set
  // starts empty and the row is still there.
  const reader = storeOn(db);
  await reader.hydrate();
  const loaded = reader.read({ accountId: OWNER, jobId: jobId(1) });
  assert.equal(loaded.status, "running");
  assert.equal(loaded.executor, "synchronousFleetScanExecutor");
  assert.equal(loaded.startedAt, new Date(CLOCK).toISOString());
});

test("the terminal outcome is written through the record the service keeps mutating", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  await store.hydrate();
  const live = record();
  store.insert(live);
  await store.flush();
  assert.equal(db.rows.get(jobId(1)).status, "running");

  // This is what `complete()` does to the record the store was handed. The store
  // holds that exact object, which is why the delta is computed at flush time
  // rather than at the mutation site.
  completeIn(live);
  await store.flush();

  const stored = db.rows.get(jobId(1));
  assert.equal(stored.status, "succeeded");
  assert.equal(stored.finished_at, new Date(CLOCK).toISOString());
  assert.deepEqual(JSON.parse(stored.outcome), successOutcome());
});

test("the stored outcome is the bounded summary, never the scan payload", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  await store.hydrate();
  const live = record();
  store.insert(live);
  live.status = "failed";
  live.updatedAt = new Date(clock).toISOString();
  live.finishedAt = new Date(clock).toISOString();
  live.outcome = { state: "error", code: "FLEET_COVERAGE_UNAVAILABLE", status: 502, message: "offline: wallet 0xabc", rows: [{ licenseId: "license-1" }] };
  await store.flush();

  const stored = db.rows.get(jobId(1)).outcome;
  assert.deepEqual(JSON.parse(stored), { state: "error", code: "FLEET_COVERAGE_UNAVAILABLE", status: 502 });
  assert.equal(stored.includes("license-"), false);
  assert.equal(stored.includes("0xabc"), false);
  assert.equal(stored.includes("rows"), false);
});

test("a foreign account's job and an unknown job are the same 404", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  await store.hydrate();
  store.insert(record());
  store.insert(record({ id: jobId(2), accountId: FOREIGN }));
  await store.flush();

  assert.equal(store.read({ accountId: OWNER, jobId: jobId(1) }).accountId, OWNER);
  assert.equal(store.read({ accountId: FOREIGN, jobId: jobId(2) }).accountId, FOREIGN);

  // The scope is the authorization, not the caller-supplied id: the foreign job
  // and one that was never issued are indistinguishable, so the store is not an
  // existence oracle across tenants.
  const foreign = thrown(() => store.read({ accountId: FOREIGN, jobId: jobId(1) }));
  const unknown = thrown(() => store.read({ accountId: FOREIGN, jobId: jobId(9) }));
  const expected = { code: "FLEET_SCAN_JOB_NOT_FOUND", status: 404, message: "FLEET_SCAN_JOB_NOT_FOUND" };
  assert.deepEqual({ code: foreign.code, status: foreign.status, message: foreign.message }, expected);
  assert.deepEqual({ code: unknown.code, status: unknown.status, message: unknown.message }, expected);
});

test("the ceiling is refused at the mutation site, before the scan starts", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  await store.hydrate();
  store.insert(record());
  store.insert(record({ id: jobId(2) }));
  await store.flush();

  // A refused job has not issued a provider read yet, which is the promise the
  // in-memory store made and the reason this check is synchronous.
  assert.throws(() => store.insert(record({ id: jobId(3) })), { code: "FLEET_SCAN_CAPACITY", status: 503 });
  assert.equal(db.rows.size, 2);
});

test("a concurrent start cannot exceed the ceiling the database enforces", async () => {
  const db = new FakeD1();
  // This isolate hydrated while the table was empty, so its own count cannot be
  // what keeps the ceiling.
  const stale = storeOn(db);
  await stale.hydrate();

  // Another isolate fills the table.
  const other = storeOn(db);
  await other.hydrate();
  other.insert(record({ id: jobId(1) }));
  await other.flush();
  other.insert(record({ id: jobId(2) }));
  await other.flush();
  assert.equal(db.rows.size, 2);

  // The stale isolate's own count is 1, so the fast check passes and the guarded
  // insert is what refuses: the count is evaluated inside the writing statement.
  stale.insert(record({ id: jobId(3) }));
  const failure = await stale.flush().then(() => null, error => error);
  assert.equal(failure?.code, "FLEET_SCAN_CAPACITY");
  assert.equal(failure?.status, 503);

  // Nothing was recorded for that job, so it is not readable, and the next flush
  // in this isolate is clean rather than failing on the same record forever.
  assert.equal(db.rows.has(jobId(3)), false);
  assert.throws(() => stale.read({ accountId: OWNER, jobId: jobId(3) }), { code: "FLEET_SCAN_JOB_NOT_FOUND" });
  await stale.flush();
  assert.equal(db.rows.size, 2);
  assert.equal(stale.stats().refusals, 1);
});

test("a refusal mid-delta does not leave a job that already landed re-insertable", async () => {
  const db = new FakeD1();
  // Two starts in this isolate before either flush, so one delta carries both
  // inserts — which is what two concurrent requests in one isolate produce.
  const stale = storeOn(db);
  await stale.hydrate();

  // Another isolate takes one of the two slots while this one still holds none.
  const other = storeOn(db);
  await other.hydrate();
  other.insert(record({ id: jobId(1) }));
  await other.flush();

  stale.insert(record({ id: jobId(2) }));
  stale.insert(record({ id: jobId(3) }));
  const failure = await stale.flush().then(() => null, error => error);
  assert.equal(failure?.code, "FLEET_SCAN_CAPACITY");
  assert.equal(db.rows.has(jobId(2)), true, "the job that fit was written");
  assert.equal(db.rows.has(jobId(3)), false, "the refused job was not");

  // The accepted baseline has to include the write that landed. If it does not,
  // the next flush re-inserts that id, the primary key rejects it, and a
  // capacity refusal becomes an isolate that can never flush again.
  db.rows.delete(jobId(1));
  await stale.flush();
  assert.equal(db.rows.size, 1);
  assert.equal(db.rows.get(jobId(2)).status, "running");
  assert.equal(stale.read({ accountId: OWNER, jobId: jobId(2) }).jobId, jobId(2));
  // The refused job is gone for this caller, exactly as if it had never been
  // accepted, and the isolate is clean rather than stuck on it.
  assert.throws(() => stale.read({ accountId: OWNER, jobId: jobId(3) }), { code: "FLEET_SCAN_JOB_NOT_FOUND" });
  assert.equal(stale.stats().refusals, 1);
});

test("the retention sweep deletes only expired terminal jobs", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  await store.hydrate();
  store.insert(completeIn(record({ id: jobId(1) })));
  store.insert(record({ id: jobId(2) }));
  await store.flush();
  assert.equal(db.rows.size, 2);

  // Inside the window nothing is dropped, and the ceiling still counts both.
  clock += RETENTION_MS - 1;
  assert.equal(store.purge(), 2);
  await store.flush();
  assert.equal(db.rows.size, 2);

  // Past the window the terminal job goes and the unfinished one stays: it still
  // owns an outcome a caller may be waiting for.
  clock += 2;
  assert.equal(store.purge(), 1);
  await store.flush();
  assert.equal(db.rows.has(jobId(1)), false);
  assert.equal(db.rows.get(jobId(2)).status, "running");
  assert.equal(store.read({ accountId: OWNER, jobId: jobId(2) }).status, "running");
  assert.throws(() => store.read({ accountId: OWNER, jobId: jobId(1) }), { code: "FLEET_SCAN_JOB_NOT_FOUND" });
});

test("expiry frees the ceiling for the next job", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  await store.hydrate();
  store.insert(completeIn(record({ id: jobId(1) })));
  store.insert(completeIn(record({ id: jobId(2) })));
  await store.flush();
  assert.throws(() => store.insert(record({ id: jobId(3) })), { code: "FLEET_SCAN_CAPACITY" });

  clock += RETENTION_MS;
  // The sweep has freed both rows, so the ceiling is available again — and the
  // queued deletions land before the insert that needs them.
  store.insert(record({ id: jobId(3) }));
  await store.flush();
  assert.equal(db.rows.has(jobId(1)), false);
  assert.equal(db.rows.has(jobId(2)), false);
  assert.equal(db.rows.get(jobId(3)).status, "running");
});

test("a failing database is reported by flush(), not by the mutation or the read", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  await store.hydrate();
  db.failWrites = Infinity;

  // The mutation must not throw, and the record must stay resolvable: collapsing
  // a failed write into "job not found" would hide a job its own caller started.
  store.insert(record());
  assert.equal(store.read({ accountId: OWNER, jobId: jobId(1) }).status, "running");
  await assert.rejects(store.flush(), { message: "FLEET_SCAN_JOB_STORAGE_UNAVAILABLE" });
  assert.equal(db.rows.size, 0);
  assert.equal(store.read({ accountId: OWNER, jobId: jobId(1) }).status, "running");

  // A healthy retry lands the write that failed, so the failure is not also a
  // lost job.
  db.failWrites = 0;
  await store.flush();
  assert.equal(db.rows.get(jobId(1)).status, "running");
});

test("a reader that cannot read fails closed, and the rejected memo does not stick", async () => {
  const db = new FakeD1();
  const seed = storeOn(db);
  await seed.hydrate();
  seed.insert(record());
  await seed.flush();

  const blinded = storeOn(db);
  db.failReads = 1;
  await assert.rejects(blinded.hydrate(), /D1_READ_ERROR/);
  await blinded.hydrate();
  assert.equal(blinded.read({ accountId: OWNER, jobId: jobId(1) }).status, "running");
});

test("hydrate fails closed when every retained row is unreadable", async () => {
  const db = new FakeD1();
  // A row that cannot be a job at all, written by something other than this
  // adapter: an unknown status, and a terminal row with no outcome.
  db.rows.set(jobId(1), { job_id: jobId(1), account_id: OWNER, executor: "custom", status: "partial", started_at: new Date(CLOCK).toISOString(), updated_at: new Date(CLOCK).toISOString(), finished_at: null, outcome: null });
  await assert.rejects(storeOn(db).hydrate(), /FLEET_SCAN_JOB_STORAGE_INVALID/);
});

test("one unreadable row is excluded and counted rather than thrown", async () => {
  const db = new FakeD1();
  const seed = storeOn(db);
  await seed.hydrate();
  seed.insert(record());
  await seed.flush();
  db.rows.set(jobId(2), { job_id: jobId(2), account_id: OWNER, executor: "custom", status: "succeeded", started_at: new Date(CLOCK).toISOString(), updated_at: new Date(CLOCK).toISOString(), finished_at: null, outcome: null });

  const store = storeOn(db);
  await store.hydrate();
  assert.equal(store.unreadable(), 1);
  assert.equal(store.read({ accountId: OWNER, jobId: jobId(1) }).status, "running");
  assert.throws(() => store.read({ accountId: OWNER, jobId: jobId(2) }), { code: "FLEET_SCAN_JOB_NOT_FOUND" });
});

test("a record that cannot be encoded is refused at the mutation site, before any write", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  await store.hydrate();
  const live = record();
  live.outcome = successOutcome(); // a live job may not carry an outcome
  assert.throws(() => store.insert(live), /FLEET_SCAN_JOB_STORAGE_INVALID/);
  assert.equal(db.rows.size, 0);

  const unencodable = record({ id: jobId(2) });
  completeIn(unencodable, { state: "partial" });
  assert.throws(() => store.insert(unencodable), /FLEET_SCAN_JOB_STORAGE_INVALID/);
  assert.equal(db.rows.size, 0);
});

test("the service runs through this store unchanged, and only the summary is recorded", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  await store.hydrate();
  const service = createFleetScanService({ store, jobId: () => jobId(1), now: () => clock });
  const payload = Object.freeze({
    source: "upstream",
    coverage: "complete",
    totalLicenses: 2,
    startedAt: "2026-09-15T00:00:00.000Z",
    fetchedAt: "2026-09-15T00:00:05.000Z",
    rows: Object.freeze([{ licenseId: "license-1" }, { licenseId: "license-2" }]),
  });

  const job = service.start({ accountId: OWNER, scan: async () => payload });
  assert.equal(job.status, "running");
  assert.equal(job.executor, "synchronousFleetScanExecutor");
  assert.equal(await job.result, payload);
  const record = service.status({ accountId: OWNER, jobId: jobId(1) });
  assert.equal(record.status, "succeeded");
  assert.equal(record.outcome.rowCount, 2);
  await store.flush();

  const stored = db.rows.get(jobId(1));
  assert.equal(stored.status, "succeeded");
  assert.equal(JSON.parse(stored.outcome).rowCount, 2);
  assert.equal(stored.outcome.includes("license-"), false);
  assert.equal(stored.outcome.includes("rows"), false);
  assert.throws(() => service.status({ accountId: FOREIGN, jobId: jobId(1) }), { code: "FLEET_SCAN_JOB_NOT_FOUND", status: 404 });
});

test("a job another isolate started is reachable here, which is what makes it settleable", async () => {
  const db = new FakeD1();
  // An isolate whose hydrate ran before the job existed, which is the case
  // `hydrate()` alone cannot answer for.
  const consumer = storeOn(db);
  await consumer.hydrate();
  assert.equal(consumer.jobs.size, 0);

  const starter = storeOn(db);
  await starter.hydrate();
  starter.insert(record());
  await starter.flush();
  assert.equal(consumer.jobs.size, 0);

  const loaded = await consumer.loadJob(jobId(1));
  assert.equal(loaded.status, "running");
  assert.equal(consumer.jobs.size, 1);
  // A missed id still reads as absent, and a value that is not a job id is never
  // sent to the database at all.
  assert.equal(await consumer.loadJob(jobId(9)), null);
  assert.equal(await consumer.loadJob("bad!"), null);

  // And that is what lets the consumer finish a job it did not start.
  assert.equal(createFleetScanService({ store: consumer }).settle({ accountId: OWNER, jobId: jobId(1), outcome: { state: "ok", payload: { coverage: "complete", totalLicenses: 1, rows: [] } } }).status, "succeeded");
  await consumer.flush();
  assert.equal(db.rows.get(jobId(1)).status, "succeeded");
  assert.equal(JSON.parse(db.rows.get(jobId(1)).outcome).totalLicenses, 1);
});

test("settle keeps first-writer-wins in the database, and the loser converges on the winner", async () => {
  const db = new FakeD1();
  const starter = storeOn(db);
  await starter.hydrate();
  starter.insert(record());
  await starter.flush();

  // Another isolate settles the running job successfully, so the row is terminal.
  const winner = storeOn(db);
  await winner.hydrate();
  const settled = createFleetScanService({ store: winner });
  assert.equal(settled.settle({ accountId: OWNER, jobId: jobId(1), outcome: { state: "ok", payload: { coverage: "complete", totalLicenses: 1, rows: [] } } }).status, "succeeded");
  await winner.flush();
  assert.equal(JSON.parse(db.rows.get(jobId(1)).outcome).state, "ok");

  // The service refuses a second settle against a terminal job.
  assert.throws(() => settled.settle({ accountId: OWNER, jobId: jobId(1), outcome: { state: "error", code: "FLEET_SCAN_TIMEOUT", status: 504 } }), { code: "FLEET_SCAN_JOB_SETTLED", status: 409 });

  // The starting isolate still holds the stale running record, so its own settle
  // reaches the write and the durable guard refuses it: no statement here can
  // move a terminal row. The row keeps the winner's outcome, and the isolate
  // adopts it instead of keeping a stale copy.
  assert.equal(starter.read({ accountId: OWNER, jobId: jobId(1) }).status, "running");
  assert.equal(createFleetScanService({ store: starter }).settle({ accountId: OWNER, jobId: jobId(1), outcome: { state: "error", code: "FLEET_SCAN_TIMEOUT", status: 504 } }).status, "failed");
  await starter.flush();
  assert.equal(JSON.parse(db.rows.get(jobId(1)).outcome).state, "ok");
  assert.equal(starter.stats().converged, 1);
  assert.equal(starter.read({ accountId: OWNER, jobId: jobId(1) }).status, "succeeded");
});

test("a settle for a job that does not exist is the same 404 the store reports", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  await store.hydrate();
  assert.throws(
    () => createFleetScanService({ store }).settle({ accountId: OWNER, jobId: jobId(1), outcome: { state: "ok" } }),
    { code: "FLEET_SCAN_JOB_NOT_FOUND", status: 404 },
  );
});

describe("real SQL against a real engine", { skip: sqliteUnavailable ? "node:sqlite unavailable" : false }, () => {
  const setup = () => {
    const db = createSqliteD1({ filePath: ":memory:" });
    for (const migration of MIGRATIONS) db.exec(migration.sql);
    return db;
  };

  const insertRaw = (db, values) => db
    .prepare("INSERT INTO fleet_scan_jobs (job_id, account_id, executor, status, started_at, updated_at, finished_at, outcome) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(...values)
    .run();

  const storeFor = (db, maxJobs) => createD1FleetScanJobStore({ db, storageKey: STORAGE_KEY, now: () => clock, maxJobs, retentionMs: RETENTION_MS });

  test("both migrations apply together, and the record's shape is the database's constraint", async () => {
    const db = setup();
    const tables = (await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all()).results
      .map(row => row.name)
      .filter(name => !name.startsWith("sqlite_") && !name.startsWith("_cf"));
    assert.ok(tables.includes("fleet_scan_jobs"), `fleet_scan_jobs must exist: ${tables.join(", ")}`);
    const sql = (await db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'fleet_scan_jobs'").first()).sql;
    assert.match(sql, /\)\s*STRICT\s*$/i);
    // The adapter's own bound and the schema's must be the same number, or a
    // record the store accepts is refused by the table (and the reverse).
    assert.ok(FLEET_MIGRATION.includes(`length(outcome) <= ${MAX_OUTCOME_CHARS}`), "the outcome bound must match the adapter's");
    const indexes = (await db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'fleet_scan_jobs'").all()).results.map(row => row.name);
    assert.ok(indexes.includes("fleet_scan_jobs_retention"), `retention index missing: ${indexes.join(", ")}`);
    assert.ok(indexes.includes("fleet_scan_jobs_account"), `account index missing: ${indexes.join(", ")}`);

    const stamp = new Date(CLOCK).toISOString();
    // A live job may not carry an outcome, and a terminal one may not omit it.
    await assert.rejects(async () => { await insertRaw(db, [jobId(1), OWNER, "custom", "running", stamp, stamp, stamp, JSON.stringify(successOutcome())]); }, /CHECK|constraint/i);
    await assert.rejects(async () => { await insertRaw(db, [jobId(2), OWNER, "custom", "succeeded", stamp, stamp, null, null]); }, /CHECK|constraint/i);
    // An unknown status is not a job this store can resolve.
    await assert.rejects(async () => { await insertRaw(db, [jobId(3), OWNER, "custom", "partial", stamp, stamp, null, null]); }, /CHECK|constraint/i);
    // A timestamp that is not the fixed-width UTC form would break the text
    // comparison the retention window relies on.
    await assert.rejects(async () => { await insertRaw(db, [jobId(4), OWNER, "custom", "running", "2026-09-15 00:00:00", stamp, null, null]); }, /CHECK|constraint/i);
    // An outcome that is not a bounded object is refused by the schema too.
    await assert.rejects(async () => { await insertRaw(db, [jobId(5), OWNER, "custom", "failed", stamp, stamp, stamp, "not json"]); }, /CHECK|constraint/i);
    // And `STRICT` makes "this column is text" the table's own rule.
    await assert.rejects(async () => { await insertRaw(db, [jobId(6), OWNER, "custom", "running", stamp, stamp, 1, null]); }, /datatype mismatch|CHECK|constraint/i);
    await insertRaw(db, [jobId(7), OWNER, "custom", "running", stamp, stamp, null, null]);
    assert.equal((await db.prepare("SELECT count(*) AS n FROM fleet_scan_jobs").first()).n, 1);
    db.close();
  });

  test("the adapter's real statements round-trip, and the sweep is a real text comparison", async () => {
    const db = setup();
    const stamp = new Date(CLOCK).toISOString();
    await insertRaw(db, ["job-00000009", OWNER, "custom", "succeeded", stamp, stamp, stamp, JSON.stringify(successOutcome())]);

    const store = storeFor(db, 3);
    await store.hydrate();
    assert.equal(store.read({ accountId: OWNER, jobId: "job-00000009" }).status, "succeeded");
    assert.deepEqual(store.read({ accountId: OWNER, jobId: "job-00000009" }).outcome, successOutcome());

    store.insert(record({ id: "job-00000010" }));
    await store.flush();
    const row = await db.prepare("SELECT account_id, status, outcome FROM fleet_scan_jobs WHERE job_id = ?").bind("job-00000010").first();
    assert.equal(row.account_id, OWNER);
    assert.equal(row.status, "running");
    assert.equal(row.outcome, null);

    // Past the window the terminal row is swept by real SQL; the live one stays,
    // because it still owns an outcome a caller may be waiting for.
    clock += RETENTION_MS;
    assert.equal(store.purge(), 1);
    await store.flush();
    assert.deepEqual((await db.prepare("SELECT job_id FROM fleet_scan_jobs").all()).results.map(item => item.job_id), ["job-00000010"]);

    store.insert(record({ id: "job-00000011" }));
    await store.flush();
    assert.equal((await db.prepare("SELECT count(*) AS n FROM fleet_scan_jobs").first()).n, 2);

    // A fresh adapter over the same database reads the retained set back, and the
    // account scope is still what authorizes the read.
    const rebuilt = storeFor(db, 3);
    await rebuilt.hydrate();
    assert.equal(rebuilt.jobs.size, 2);
    assert.equal(rebuilt.read({ accountId: OWNER, jobId: "job-00000011" }).status, "running");
    assert.throws(() => rebuilt.read({ accountId: FOREIGN, jobId: "job-00000011" }), { code: "FLEET_SCAN_JOB_NOT_FOUND" });
    db.close();
  });

  test("the guarded insert refuses at the ceiling in real SQL", async () => {
    const db = setup();
    const stamp = new Date(CLOCK).toISOString();
    const stale = storeFor(db, 3);
    await stale.hydrate(); // the table is empty here
    for (const id of ["job-00000020", "job-00000021", "job-00000022"]) {
      await insertRaw(db, [id, OWNER, "custom", "running", stamp, stamp, null, null]);
    }

    // The local count is 1, so only the statement's own count can refuse this.
    stale.insert(record({ id: "job-00000023" }));
    await assert.rejects(stale.flush(), { code: "FLEET_SCAN_CAPACITY", status: 503 });
    assert.equal((await db.prepare("SELECT count(*) AS n FROM fleet_scan_jobs").first()).n, 3);
    assert.equal((await db.prepare("SELECT count(*) AS n FROM fleet_scan_jobs WHERE job_id = ?").bind("job-00000023").first()).n, 0);
    // The refusal does not leave the record queued: the next flush is clean, and
    // the job is not readable as if it had been accepted.
    await stale.flush();
    assert.throws(() => stale.read({ accountId: OWNER, jobId: "job-00000023" }), { code: "FLEET_SCAN_JOB_NOT_FOUND" });
    db.close();
  });

  test("an over-full table is reported rather than truncated", async () => {
    const db = setup();
    const stamp = new Date(CLOCK).toISOString();
    for (const id of ["job-00000030", "job-00000031", "job-00000032"]) {
      await insertRaw(db, [id, OWNER, "custom", "running", stamp, stamp, null, null]);
    }
    await assert.rejects(storeFor(db, 2).hydrate(), /FLEET_SCAN_JOB_STORAGE_CAPACITY_EXCEEDED/);
    // Three rows load fine against a ceiling of three, which is what makes the
    // overflow a real report rather than a truncation.
    const exact = storeFor(db, 3);
    await exact.hydrate();
    assert.equal(exact.jobs.size, 3);
    db.close();
  });
});

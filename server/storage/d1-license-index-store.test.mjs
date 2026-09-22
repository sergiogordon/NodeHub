/**
 * The durable license index against a real SQLite engine behind the D1 API.
 *
 * What this covers:
 *   - migration `0004_license_index.sql` applies to a real engine, so the tables,
 *     CHECK constraints and primary keys this adapter writes against are the ones
 *     the database actually parses (the whole migration set is replayed, the same
 *     way `d1-sqlite-integration.test.mjs` does it, so a later migration cannot
 *     silently drop these tables);
 *   - projected records round-trip through bounded chunks, in order, and a fresh
 *     adapter over the same database reads back exactly what was written;
 *   - a build that stopped at its provider-read budget is persisted as an
 *     incomplete index, a fresh isolate resumes it from the rows it can read
 *     back, and only the invocation that reaches the provider's total marks it
 *     complete;
 *   - an index inside its TTL is served from the store with no upstream read at
 *     all, and one past its TTL is still served - its rows are the answer, and the
 *     replacement index is built behind them rather than in front of them;
 *   - one account's index is never served to another;
 *   - the ceilings are loud: too many records is a capacity failure, and a row
 *     set that cannot be read is dropped rather than served. Every refusal carries
 *     its code as a property as well as its message, because the directory's
 *     fail-closed reset branches on `error.code` rather than on the text.
 *
 * `node:sqlite` is required; the suite skips itself when the runtime does not
 * provide it rather than failing for an unrelated reason.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createLicenseDirectory, LICENSE_INDEX_MAX_RECORDS } from "../license-directory.mjs";
import { createD1LicenseIndexStore, MAX_CHUNK_CHARS, MAX_INDEX_AGE_MS, RECORDS_PER_CHUNK } from "./d1-license-index-store.mjs";
import { readMigrationSql, readMigrations } from "./migration-fixtures.mjs";

const MIGRATION = readMigrationSql();
const STORAGE_KEY = "7c".repeat(32);
const ownerA = { subjectId: "subject-a", walletAddress: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" };
const ownerB = { subjectId: "subject-b", walletAddress: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" };
const accountKey = session => `${session.subjectId}:${session.walletAddress.toLocaleLowerCase()}`;
const STAMP = "2026-09-15T00:00:00.000Z";
const LOG_KEYS = ["complete", "event", "indexed", "owned", "pageSize", "pages", "probes", "source"];

let createSqliteD1 = null;
let sqliteUnavailable = false;
try {
  ({ createSqliteD1 } = await import("./d1-sqlite-shim.mjs"));
} catch (error) {
  // Only a genuinely missing `node:sqlite` builtin may skip this suite: a syntax
  // error or a broken specifier inside the shim has to fail loudly instead of
  // turning the whole file into a silent no-op.
  const missingSqlite = error?.code === "ERR_UNKNOWN_BUILTIN_MODULE" && /node:sqlite\b/.test(String(error?.message));
  if (!missingSqlite) throw error;
  sqliteUnavailable = true;
}

function rows(prefix, count) {
  return Array.from({ length: count }, (_, index) => ({
    id: `0x${index.toString(16).padStart(40, "0")}`,
    alias: index === 4_459 ? `${prefix}-Serg-work` : `${prefix}-node-${index.toString().padStart(4, "0")}`,
    nodeId: `${prefix}-node-id-${index}`,
    deviceName: index % 2 ? "Pixel 8" : "Galaxy A10",
    isLeased: index % 2 === 0,
    isBound: index % 3 === 0,
    flagged: index % 97 === 0,
    totalCount: count,
  }));
}

function record(index, prefix = "a") {
  return { id: `0x${index.toString(16).padStart(40, "0")}`, alias: `${prefix}-node-${index}`, sourcePage: Math.floor(index / 20) + 1 };
}

/**
 * One projected record with every field `projectLicense` emits, and provider
 * strings at the generous end of what the projection copies through untouched
 * (`assertLicenseList` bounds their shape but not their length). This is the
 * shape the chunk-size ceiling is measured against.
 */
function fullRecord(index) {
  return {
    id: `0x${index.toString(16).padStart(40, "0")}`,
    alias: "a".repeat(100),
    isBound: index % 3 === 0,
    isLeased: index % 2 === 0,
    flagged: false,
    attested: true,
    nodeId: "n".repeat(64),
    deviceName: "d".repeat(64),
    isOnline: true,
    uptime: 0.9987,
    chainId: 8453,
    inTransit: false,
    activationStartAt: "2026-09-15T00:00:00.000Z",
    activationEndAt: "2026-09-15T00:00:00.000Z",
    leaseFrom: "2026-09-15T00:00:00.000Z",
    leaseTo: "2026-09-15T00:00:00.000Z",
    validationLastSuccessAt: "2026-09-15T00:00:00.000Z",
    attestationTier: "t".repeat(32),
    flagReason: "f".repeat(200),
    distribution: { unoPercentage: 60, uloPercentage: 40, source: "active-lease" },
    sourcePage: 25_003,
  };
}

function database(filePath = ":memory:") {
  const db = createSqliteD1({ filePath });
  db.exec(MIGRATION);
  return db;
}

async function rowsOf(db, sql, ...params) {
  // `node:sqlite` hands back null-prototype rows, so they are copied into plain
  // objects before any assertion compares them with a literal.
  return (await db.prepare(sql).bind(...params).all()).results.map(row => ({ ...row }));
}

function storeOver(db, options = {}) {
  return createD1LicenseIndexStore({ db, storageKey: STORAGE_KEY, ...options });
}

/**
 * One "isolate": a store and the directory over it, sharing the database but
 * sharing no memory with any other call to this helper.
 */
function isolateOver(db, datasets, calls, options = {}) {
  const rowsFor = session => datasets[session.subjectId === ownerA.subjectId ? "a" : "b"];
  // A provider that caps a page below the requested size is what production does
  // (a probed 100-row page), and it is what makes a build stop inside a chunk.
  const pageCap = options.pageCap ?? Number.POSITIVE_INFINITY;
  // A gate a test can hold every provider read on, so a replacement the request
  // boundary was handed can be checked to have read nothing yet. Resolved by
  // default, which is every isolate that is not testing that handoff.
  const gate = options.gate ?? Promise.resolve();
  const store = storeOver(db, options.store ?? {});
  const directory = createLicenseDirectory({
    readPage: async (session, { offset, pageSize }) => {
      await gate;
      calls.push({ kind: "page", subjectId: session.subjectId, offset, pageSize });
      return rowsFor(session).slice(offset, offset + Math.min(pageSize, pageCap));
    },
    readMembership: async session => {
      await gate;
      calls.push({ kind: "membership", subjectId: session.subjectId });
      return rowsFor(session).map(({ id, alias, isLeased, isBound }) => ({ id, alias, isLeased, isBound }));
    },
    readGroups: async () => [],
    projectLicense: (row, identity) => ({ id: row.id, alias: identity?.alias ?? row.alias, nodeId: row.nodeId, deviceName: row.deviceName, isLeased: identity?.isLeased ?? row.isLeased, isBound: identity?.isBound ?? row.isBound, flagged: row.flagged }),
    store,
    log: options.log ?? (() => {}),
    ...(options.directory ?? {}),
  });
  return { store, directory, calls };
}

/**
 * A provider gate a test can hold closed, so a replacement the request boundary
 * was handed can be proven not to have read anything while the answer that handed
 * it off was composed.
 */
function deferredGate() {
  let release;
  const promise = new Promise(resolve => { release = resolve; });
  return { promise, release };
}

/**
 * The request boundary's handle on detached work, in the shape the directory
 * calls it: the replacement behind a stale snapshot's answer outlives that
 * answer, so the boundary owns it - the Worker's `waitUntil` and flush, and this
 * collector so a test can await the walk the way that boundary does.
 */
function handoff() {
  const pending = [];
  return {
    background: work => { pending.push(work); },
    settle: () => Promise.all(pending.splice(0)),
  };
}

describe("D1 license index against real SQLite", { skip: sqliteUnavailable ? "node:sqlite unavailable" : undefined }, () => {
  it("writes only changed chunks and persists state-only progress without rewriting inventory", async () => {
    const db = database();
    const store = storeOver(db);
    const key = accountKey(ownerA);
    await store.load(key);
    store.append(key, { records: Array.from({ length: 405 }, (_, i) => record(i)), pageSize: 100, providerTotal: 410 });
    await store.flush();
    const initialWrites = Math.ceil(405 / RECORDS_PER_CHUNK);
    assert.equal(store.stats().written, initialWrites);
    store.append(key, { records: Array.from({ length: 5 }, (_, i) => record(405 + i)), pageSize: 100, providerTotal: 410 });
    await store.flush();
    assert.equal(store.stats().written, initialWrites + 1, "the complete chunks are not rewritten");
    store.complete(key);
    await store.flush();
    assert.equal(store.stats().written, initialWrites + 1, "packing the remainder does not change its persisted JSON");
    store.complete(key, { updatedAt: new Date(Date.now() + 1).toISOString() });
    await store.flush();
    assert.equal(store.stats().written, initialWrites + 1, "refresh bookkeeping writes only state");
    const loaded = await storeOver(db).load(key);
    assert.equal(loaded.state.complete, true);
    assert.equal(loaded.records.length, 410);
    db.close();
  });

  it("retains a reset arriving during a flush and removes chunks from the older generation", async () => {
    const db = database();
    const gate = deferredGate();
    let writing;
    const started = new Promise(resolve => { writing = resolve; });
    let hold = false;
    const store = storeOver({ ...db, async batch(statements) {
      if (hold) { hold = false; writing(); await gate.promise; }
      return db.batch(statements);
    } });
    const key = accountKey(ownerA);
    await store.load(key);
    store.append(key, { records: Array.from({ length: 805 }, (_, i) => record(i)), pageSize: 100, providerTotal: 805 });
    store.complete(key);
    hold = true;
    const flushing = store.flush();
    await started;
    store.reset(key);
    store.append(key, { records: [record(900)], pageSize: 100, providerTotal: 1 });
    store.complete(key);
    gate.release();
    await flushing;
    const loaded = await storeOver(db).load(key);
    assert.deepEqual(loaded.records.map(row => row.id), [record(900).id]);
    assert.equal(loaded.state.complete, true);
    db.close();
  });

  it("retries a failed delta without accepting it as the persisted baseline", async () => {
    const db = database();
    let fail = false;
    const store = storeOver({ ...db, async batch(statements) {
      if (fail) { fail = false; throw new Error("temporary outage"); }
      return db.batch(statements);
    } });
    const key = accountKey(ownerA);
    await store.load(key);
    store.append(key, { records: [record(0)], pageSize: 100, providerTotal: 2 });
    await store.flush();
    store.append(key, { records: [record(1)], pageSize: 100, providerTotal: 2 });
    store.complete(key);
    fail = true;
    await assert.rejects(store.flush(), { code: "LICENSE_INDEX_STORAGE_UNAVAILABLE" });
    await store.flush();
    assert.equal((await storeOver(db).load(key)).records.length, 2);
    db.close();
  });

  it("round-trips projected records through bounded chunks, in order", async () => {
    const db = database();
    const store = storeOver(db);
    const records = Array.from({ length: 1_001 }, (_, index) => record(index));
    await store.load(accountKey(ownerA));
    store.append(accountKey(ownerA), { records, pageSize: 100, providerTotal: 1_001, startedAt: STAMP, updatedAt: STAMP });
    store.complete(accountKey(ownerA), { indexedAt: STAMP, updatedAt: STAMP });
    await store.flush();

    const chunkRows = await rowsOf(db, "SELECT chunk_index, records FROM license_index_records WHERE account_id = ? ORDER BY chunk_index", accountKey(ownerA));
    assert.equal(chunkRows.length, Math.ceil(1_001 / RECORDS_PER_CHUNK));
    assert.deepEqual(
      chunkRows.map(row => JSON.parse(row.records).length),
      Array.from({ length: Math.ceil(1_001 / RECORDS_PER_CHUNK) }, (_, index) => Math.min(RECORDS_PER_CHUNK, 1_001 - index * RECORDS_PER_CHUNK)),
    );
    for (const [index, row] of chunkRows.entries()) assert.equal(row.chunk_index, index);

    // A fresh adapter over the same database is the read path a new isolate takes.
    const reopened = storeOver(db);
    const loaded = await reopened.load(accountKey(ownerA));
    assert.equal(loaded.state.complete, true);
    assert.equal(loaded.state.indexedCount, 1_001);
    assert.equal(loaded.state.providerTotal, 1_001);
    assert.equal(loaded.records.length, 1_001);
    assert.deepEqual(loaded.records, records.map((row, index) => ({
      id: row.id,
      alias: row.alias,
      sourcePage: Math.floor(index / 20) + 1,
    })));
  });

  it("resumes a half-built index in a fresh isolate and only completes on the provider total", async () => {
    const db = database();
    const datasets = { a: rows("a", 5_005), b: rows("b", 5_005) };
    const logs = [];
    const firstCalls = [];
    // A budget of 14 leaves the durable build two provider reads: one membership
    // read and one page, which is exactly the "stopped at the budget" state the
    // production account reached.
    const first = isolateOver(db, datasets, firstCalls, { store: { now: () => Date.parse(STAMP) }, directory: { subrequestBudget: 14, log: line => logs.push(line) } });
    const partial = await first.directory.search(ownerA, new URLSearchParams({ q: "Serg-work" }));
    assert.equal(partial.coverage.state, "building");
    assert.equal(partial.coverage.providerTotal, 5_005);
    assert.equal(partial.coverage.indexedCount, 1_000);
    assert.deepEqual(partial.licenses, []);
    assert.equal(partial.pagination.totalCount, 0);
    assert.deepEqual(partial.counts, { all: 0, reporting: 0, leased: 0, bound: 0, flagged: 0, transit: 0 });
    const indexedAfterFirst = partial.coverage.indexedCount;
    await first.store.flush();

    const storedBefore = await rowsOf(db, "SELECT next_offset, indexed_count, complete, provider_total FROM license_index_state WHERE account_id = ?", accountKey(ownerA));
    assert.deepEqual(storedBefore, [{ next_offset: indexedAfterFirst, indexed_count: indexedAfterFirst, complete: 0, provider_total: 5_005 }]);

    // The shared key: this "isolate" shares the database and nothing else.
    const secondCalls = [];
    const second = isolateOver(db, datasets, secondCalls, { directory: { subrequestBudget: 200, log: line => logs.push(line) } });
    const done = await second.directory.search(ownerA, new URLSearchParams({ q: "Serg-work" }));
    assert.equal(done.coverage.state, "complete");
    assert.equal(done.coverage.indexedCount, 5_005);
    assert.equal(done.coverage.providerTotal, 5_005);
    assert.equal(done.licenses.length, 1);
    await second.store.flush();

    // No page was read twice and none was skipped: the resumed walk starts at the
    // first invocation's record count and steps by the page size it adopted.
    assert.deepEqual(firstCalls.filter(call => call.kind === "page").map(call => call.offset), [0]);
    const secondOffsets = secondCalls.filter(call => call.kind === "page").map(call => call.offset);
    assert.equal(secondOffsets[0], indexedAfterFirst);
    assert.deepEqual(secondOffsets, Array.from({ length: 5 }, (_, index) => indexedAfterFirst + index * 1_000));
    assert.equal(secondCalls.filter(call => call.kind === "membership").length, 1);

    // The completed row is the only one that claims completeness, in D1 as well
    // as in the response.
    const storedAfter = await rowsOf(db, "SELECT next_offset, indexed_count, complete, provider_total, indexed_at FROM license_index_state WHERE account_id = ?", accountKey(ownerA));
    assert.equal(storedAfter[0].complete, 1);
    assert.equal(storedAfter[0].indexed_count, 5_005);
    assert.equal(storedAfter[0].next_offset, 5_005);
    assert.equal(storedAfter[0].provider_total, 5_005);

    // One line per invocation, and neither names an account or a license.
    assert.equal(logs.length, 2);
    for (const line of logs) {
      assert.deepEqual(Object.keys(JSON.parse(line)).sort(), LOG_KEYS);
      assert.equal(/0x|subject-|wallet|Serg-work/i.test(line), false);
    }
    assert.equal(JSON.parse(logs[0]).complete, false);
    assert.equal(JSON.parse(logs[0]).indexed, 1_000);
    assert.equal(JSON.parse(logs[1]).complete, true);
    assert.equal(JSON.parse(logs[1]).indexed, 5_005);
    assert.equal(JSON.parse(logs[1]).owned, 5_005);
  });

  it("round-trips a fast membership seed before promoting detailed list metadata", async () => {
    const db = database();
    const datasets = { a: rows("a", 5_005), b: rows("b", 5_005) };
    const seedCalls = [];
    const first = isolateOver(db, datasets, seedCalls);
    const seeded = await first.directory.snapshot(ownerA, new URLSearchParams());
    assert.equal(seeded.state, "ready");
    assert.equal(seeded.licenses.length, 5_005);
    assert.equal(seeded.coverage.detailsComplete, false);
    assert.deepEqual(seeded.coverage.indexing, { indexedCount: 0, providerTotal: 5_005 });
    await first.store.flush();
    assert.deepEqual(await rowsOf(db, "SELECT page_size, indexed_count, complete, provider_total FROM license_index_state WHERE account_id = ?", accountKey(ownerA)), [{ page_size: null, indexed_count: 5_005, complete: 1, provider_total: 5_005 }]);

    // A fresh isolate answers the follow-up request from the seeded rows at once -
    // the operator never waits on the detailed projection just to see the
    // account's IDs - and the detailed walk is handed to the boundary beside that
    // answer rather than run in front of it.
    const detailCalls = [];
    const detached = handoff();
    const detailed = isolateOver(db, datasets, detailCalls);
    const shown = await detailed.directory.snapshot(ownerA, new URLSearchParams(), { background: detached.background });
    assert.equal(shown.state, "ready");
    assert.equal(shown.coverage.detailsComplete, false);
    assert.deepEqual(shown.coverage.indexing, { indexedCount: 0, providerTotal: 5_005 });
    // The detailed walk behind the answer is the one that reads the list pages.
    await detached.settle();
    assert.equal(detailCalls.filter(call => call.kind === "page").length, Math.ceil(5_005 / 1_000));
    await detailed.store.flush();
    assert.equal((await rowsOf(db, "SELECT page_size, indexed_count, complete, provider_total FROM license_index_state WHERE account_id = ?", accountKey(ownerA)))[0].page_size, 1_000);

    // The promoted replacement carries the detailed projection: a fresh isolate's
    // read is the complete catalog, with no refresh left beside it.
    const warmCalls = [];
    const warm = isolateOver(db, datasets, warmCalls);
    const complete = await warm.directory.snapshot(ownerA, new URLSearchParams());
    assert.equal(complete.coverage.detailsComplete, undefined);
    assert.equal(complete.licenses[0].nodeId, "a-node-id-0");
  });

  it("stores a trailing partial chunk on every flush, so the state row never counts records it did not write", async () => {
    const db = database();
    const key = accountKey(ownerA);
    const store = storeOver(db);
    // Fewer records than one chunk, which is the shape a build that stops inside
    // a chunk leaves behind: production stopped at 300 of 5,005 with a 100-row
    // page, and the state row counted 300 records with no chunk rows at all.
    const short = RECORDS_PER_CHUNK - 3;
    const records = Array.from({ length: short }, (_, index) => record(index));
    await store.load(key);
    store.append(key, { records, pageSize: 100, providerTotal: 5_005, startedAt: STAMP, updatedAt: STAMP });
    await store.flush();

    assert.deepEqual(await rowsOf(db, "SELECT next_offset, indexed_count FROM license_index_state WHERE account_id = ?", key), [{ next_offset: short, indexed_count: short }]);
    const stored = await rowsOf(db, "SELECT chunk_index, records FROM license_index_records WHERE account_id = ? ORDER BY chunk_index", key);
    assert.equal(stored.length, 1);
    assert.equal(stored[0].chunk_index, 0);
    assert.equal(JSON.parse(stored[0].records).length, short);

    // A fresh adapter over the same database is the read path a new isolate takes:
    // the records come back, and the count matches the state row.
    const reopened = storeOver(db);
    const loaded = await reopened.load(key);
    assert.equal(loaded.state.indexedCount, short);
    assert.equal(loaded.state.complete, false);
    assert.deepEqual(loaded.records.map(row => row.id), records.map(row => row.id));
    assert.equal(reopened.stats().resets, 0);
  });

  it("resumes a build that stopped inside a chunk from the stored prefix, without resetting or re-reading", async () => {
    const db = database();
    const datasets = { a: rows("a", 5_005), b: rows("b", 5_005) };
    const key = accountKey(ownerA);
    // A provider that caps a page at 100 rows with a budget of four provider
    // reads stops the build 300 records in: one full chunk and the trailing
    // partial one, which is past a flush boundary and inside a chunk.
    const firstCalls = [];
    const first = isolateOver(db, datasets, firstCalls, {
      pageCap: 100,
      store: { now: () => Date.parse(STAMP) },
      directory: { subrequestBudget: 20, now: () => Date.parse(STAMP), log: () => {} },
    });
    const partial = await first.directory.search(ownerA, new URLSearchParams());
    assert.equal(partial.coverage.state, "building");
    assert.equal(partial.coverage.indexedCount, 300);
    assert.equal(partial.coverage.providerTotal, 5_005);
    await first.store.flush();

    // What is stored is the prefix the state row counts, trailing partial chunk
    // included, so the count and the rows agree.
    const storedBefore = await rowsOf(db, "SELECT chunk_index, records FROM license_index_records WHERE account_id = ? ORDER BY chunk_index", key);
    assert.deepEqual(storedBefore.map(row => JSON.parse(row.records).length), [RECORDS_PER_CHUNK, 300 - RECORDS_PER_CHUNK]);
    assert.deepEqual(await rowsOf(db, "SELECT next_offset, indexed_count, page_size, complete FROM license_index_state WHERE account_id = ?", key), [
      { next_offset: 300, indexed_count: 300, page_size: 100, complete: 0 },
    ]);

    // The shared key: the second isolate shares the database and nothing else. Its
    // clock is a minute later, so a reset would show up in `started_at`.
    const secondCalls = [];
    const second = isolateOver(db, datasets, secondCalls, {
      pageCap: 100,
      store: { now: () => Date.parse(STAMP) + 60_000 },
      directory: { subrequestBudget: 200, now: () => Date.parse(STAMP) + 60_000, log: () => {} },
    });
    const done = await second.directory.search(ownerA, new URLSearchParams({ q: "Serg-work" }));
    assert.equal(second.store.stats().resets, 0);
    assert.equal(second.store.stats().unreadable, 0);
    assert.equal(done.coverage.state, "complete");
    assert.equal(done.coverage.indexedCount, 5_005);
    assert.equal(done.licenses.length, 1);
    await second.store.flush();

    // Forward progress from the stored prefix: the first page the resumed build
    // reads is the first record it did not already hold, and no offset is read
    // twice, so nothing is re-read and nothing is skipped.
    const secondOffsets = secondCalls.filter(call => call.kind === "page").map(call => call.offset);
    assert.equal(secondOffsets[0], 300);
    assert.deepEqual(secondOffsets.slice(0, 3), [300, 400, 500]);
    assert.equal(secondOffsets.every(offset => offset >= 300), true);
    assert.equal(new Set(secondOffsets).size, secondOffsets.length);

    // The invocation that started the build keeps its `started_at`, and the stored
    // rows hold exactly the provider's total: no double-counting across the resume.
    assert.deepEqual(await rowsOf(db, "SELECT next_offset, indexed_count, complete, started_at FROM license_index_state WHERE account_id = ?", key), [
      { next_offset: 5_005, indexed_count: 5_005, complete: 1, started_at: STAMP },
    ]);
    const storedAfter = await rowsOf(db, "SELECT records FROM license_index_records WHERE account_id = ? ORDER BY chunk_index", key);
    assert.equal(storedAfter.reduce((total, row) => total + JSON.parse(row.records).length, 0), 5_005);
  });

  it("refuses a state row whose count disagrees with the chunks beside it", async () => {
    const db = database();
    const key = accountKey(ownerA);
    const store = storeOver(db);
    await store.load(key);
    store.append(key, { records: [record(0), record(1)], pageSize: 100, providerTotal: 2, startedAt: STAMP, updatedAt: STAMP });
    store.complete(key, { indexedAt: STAMP, updatedAt: STAMP });
    await store.flush();
    // A count no longer backed by the stored rows is not an index this adapter
    // serves or resumes from: the invariant catches it and the rows are dropped
    // for the next build rather than half-served.
    await db.prepare("UPDATE license_index_state SET indexed_count = 5, next_offset = 5, complete = 0, indexed_at = NULL WHERE account_id = ?").bind(key).run();
    const reopened = storeOver(db);
    assert.equal(await reopened.load(key), null);
    await reopened.withBuildLease(key, () => reopened.load(key));
    assert.deepEqual(await rowsOf(db, "SELECT COUNT(*) AS rows FROM license_index_records WHERE account_id = ?", key), [{ rows: 0 }]);
    assert.deepEqual(await rowsOf(db, "SELECT COUNT(*) AS rows FROM license_index_state WHERE account_id = ?", key), [{ rows: 0 }]);
  });

  it("keeps a stored chunk inside the migration's row ceiling, and the chunk-index bound in step with it", async () => {
    // The measured worst case a projected record can reach: one chunk of records
    // whose provider strings are generous. `assertLicenseList` bounds the shape of
    // those strings, not their length, so this is the bound the store can state.
    const chars = JSON.stringify(Array.from({ length: RECORDS_PER_CHUNK }, (_, index) => fullRecord(index))).length;
    assert.ok(chars <= MAX_CHUNK_CHARS, `${chars} chars exceeds the ${MAX_CHUNK_CHARS}-char row ceiling`);
    // Measured margin: the worst shape leaves more than a sixth of the ceiling
    // unused, so a record that grows fails here rather than in production.
    assert.ok(chars <= MAX_CHUNK_CHARS * 0.85, `${chars} chars leaves no headroom`);

    // The migration states that same record ceiling in chunks, derived from the
    // one constant the adapter chunks by, so the two cannot drift apart.
    const definitions = readMigrations().filter(migration => migration.sql.includes("license_index_records_chunk_domain"));
    assert.ok(definitions.length > 0, "no migration states the chunk-index ceiling");
    const bound = Number(/chunk_index >= 0 AND chunk_index <= (\d+)/.exec(definitions.at(-1).sql)?.[1]);
    assert.equal(bound, Math.ceil(LICENSE_INDEX_MAX_RECORDS / RECORDS_PER_CHUNK) - 1);
  });

  it("serves a complete index inside its refresh interval with no upstream read, and refreshes one past it behind the answer", async () => {
    const db = database();
    let clock = Date.parse(STAMP);
    const options = { store: { now: () => clock }, directory: { ttlMs: 1_000, subrequestBudget: 200, now: () => clock } };
    const datasets = { a: rows("a", 300), b: rows("b", 300) };
    const key = accountKey(ownerA);

    const buildCalls = [];
    const build = isolateOver(db, datasets, buildCalls, options);
    const built = await build.directory.search(ownerA, new URLSearchParams());
    assert.equal(built.coverage.state, "complete");
    assert.equal(built.coverage.indexedCount, 300);
    await build.store.flush();
    assert.ok(buildCalls.length > 0);

    // A fresh isolate inside the refresh interval: every record comes from D1.
    const warmCalls = [];
    const warm = isolateOver(db, datasets, warmCalls, options);
    const served = await warm.directory.search(ownerA, new URLSearchParams());
    assert.equal(served.coverage.state, "complete");
    assert.equal(served.coverage.indexedCount, 300);
    assert.equal(served.coverage.indexedAt, STAMP);
    assert.equal(served.licenses.length, 100);
    assert.equal(served.pagination.totalCount, 300);
    assert.deepEqual(warmCalls, []);

    // Past it the stored snapshot is still the answer: this response is composed
    // without a single provider read, the rows on screen are the snapshot's, and
    // the replacement is announced beside them rather than waited for. The gate
    // holds every provider read, so "composed without one" is proven rather than
    // inferred from timing.
    clock += 2_000;
    datasets.a = datasets.a.map(row => ({ ...row, alias: "renamed" }));
    const dustyCalls = [];
    const hold = deferredGate();
    const detached = handoff();
    const dusty = isolateOver(db, datasets, dustyCalls, { ...options, gate: hold.promise });
    const shown = await dusty.directory.search(ownerA, new URLSearchParams(), { background: detached.background });
    assert.equal(shown.coverage.state, "complete");
    assert.equal(shown.coverage.indexedCount, 300);
    assert.equal(shown.coverage.indexedAt, STAMP);
    assert.equal(shown.licenses[0].alias, "a-node-0000");
    assert.deepEqual(shown.coverage.indexing, { indexedCount: 0, providerTotal: 300 });
    assert.deepEqual(dustyCalls, []);
    // The owed refresh is durable: the stored row keeps its `indexed_at` and takes
    // an `updated_at` no completion writes.
    await dusty.store.flush();
    const stamped = await rowsOf(db, "SELECT indexed_at, updated_at FROM license_index_state WHERE account_id = ?", key);
    assert.equal(stamped[0].indexed_at, STAMP);
    assert.ok(Date.parse(stamped[0].updated_at) > Date.parse(stamped[0].indexed_at));

    // The replacement the boundary was handed is the one that rebuilds: it was
    // held at the gate while the answer was composed, and once released it reads
    // the renamed rows, promotes them, and empties its own slot.
    hold.release();
    await detached.settle();
    assert.ok(dustyCalls.some(call => call.kind === "page"));
    await dusty.store.flush();

    // The next isolate answers from the promoted replacement: the renamed alias is
    // what the search now finds, and there is no refresh left beside it.
    const refreshCalls = [];
    const refresh = isolateOver(db, datasets, refreshCalls, options);
    const refreshed = await refresh.directory.search(ownerA, new URLSearchParams({ q: "renamed" }));
    assert.equal(refreshed.coverage.state, "complete");
    assert.equal(refreshed.coverage.indexedCount, 300);
    assert.equal(refreshed.pagination.totalCount, 300);
    assert.equal("indexing" in refreshed.coverage, false);
    assert.equal(refreshed.licenses[0].alias, "renamed");
    await refresh.store.flush();
    // One row set at the account's key, at the provider's own total, with the
    // refresh slot emptied behind it: a replacement never doubles the index.
    const stored = await rowsOf(db, "SELECT indexed_at, complete FROM license_index_state WHERE account_id = ?", key);
    assert.equal(stored[0].complete, 1);
    assert.notEqual(stored[0].indexed_at, STAMP);
    assert.ok(Date.parse(stored[0].indexed_at) > Date.parse(STAMP));
    const rowsHeld = await rowsOf(db, "SELECT records FROM license_index_records WHERE account_id = ? ORDER BY chunk_index", key);
    assert.equal(rowsHeld.reduce((total, row) => total + JSON.parse(row.records).length, 0), 300);
    assert.deepEqual(await rowsOf(db, "SELECT COUNT(*) AS rows FROM license_index_state WHERE account_id = ?", `${key}:refresh`), [{ rows: 0 }]);
    assert.deepEqual(await rowsOf(db, "SELECT COUNT(*) AS rows FROM license_index_records WHERE account_id = ?", `${key}:refresh`), [{ rows: 0 }]);
  });

  it("never serves one account's index to another", async () => {
    const db = database();
    const datasets = { a: rows("a", 300), b: rows("b", 300) };
    const first = isolateOver(db, datasets, [], { directory: { subrequestBudget: 200 } });
    const mine = await first.directory.search(ownerA, new URLSearchParams());
    await first.store.flush();

    // A fresh isolate that asks for the other account reads the other account's
    // pages; the first account's rows are still the first account's.
    const secondCalls = [];
    const second = isolateOver(db, datasets, secondCalls, { directory: { subrequestBudget: 200 } });
    const other = await second.directory.search(ownerB, new URLSearchParams());
    assert.equal(mine.licenses[0].alias.startsWith("a-"), true);
    assert.equal(other.licenses[0].alias.startsWith("b-"), true);
    assert.deepEqual(other.licenses.filter(license => license.alias.startsWith("a-")), []);
    assert.ok(secondCalls.some(call => call.kind === "page" && call.subjectId === ownerB.subjectId));
    await second.store.flush();

    const rowsForAccount = await rowsOf(db, "SELECT account_id, COUNT(*) AS rows FROM license_index_records GROUP BY account_id ORDER BY account_id");
    // Each account's rows are its own, and its 300 records are stored in the
    // chunks that size implies.
    const chunksPerAccount = Math.ceil(300 / RECORDS_PER_CHUNK);
    assert.deepEqual(rowsForAccount, [
      { account_id: accountKey(ownerA), rows: chunksPerAccount },
      { account_id: accountKey(ownerB), rows: chunksPerAccount },
    ]);
    // And the store reports the other account's absence before its build.
    const empty = storeOver(db);
    assert.equal(await empty.load("subject-c:0xcccccccccccccccccccccccccccccccccccccccc"), null);
  });

  it("evicts an entry with nothing to hold, and never one a build is writing to", async () => {
    const db = database();
    const bounded = storeOver(db, { maxLoadedAccounts: 1 });
    // The shape a promoted refresh slot leaves behind: rows that were read, then
    // removed, with nothing queued afterwards. It re-reads on demand, so it is
    // what yields when the next account needs the working set.
    assert.equal(await bounded.load(accountKey(ownerA)), null);
    bounded.reset(accountKey(ownerA));
    await bounded.flush();
    assert.equal(await bounded.load(accountKey(ownerB)), null);
    assert.equal(bounded.stats().evictions, 1);

    // A build in flight is a different thing: its rows are what the request that
    // is mid-build is writing to, so the bound never takes them, even when every
    // other entry is empty.
    const inFlight = storeOver(db, { maxLoadedAccounts: 1 });
    await inFlight.load(accountKey(ownerA));
    inFlight.append(accountKey(ownerA), { records: [record(0)], pageSize: 100, providerTotal: 5_005, startedAt: STAMP, updatedAt: STAMP });
    await inFlight.load(accountKey(ownerB));
    assert.equal(inFlight.stats().evictions, 0);
  });

  it("refuses a complete state for a partial build, and refuses the record ceiling", async () => {
    const db = database();
    const store = storeOver(db);
    await store.load(accountKey(ownerA));
    store.append(accountKey(ownerA), { records: [record(0), record(1)], pageSize: 100, providerTotal: 5_005, startedAt: STAMP, updatedAt: STAMP });
    // The build has not reached the provider's total, so it cannot be completed.
    assert.throws(() => store.complete(accountKey(ownerA), { indexedAt: STAMP, updatedAt: STAMP }), { message: "LICENSE_INDEX_STORAGE_INVALID" });
    await store.flush();
    const stored = await rowsOf(db, "SELECT complete, indexed_count, provider_total FROM license_index_state WHERE account_id = ?", accountKey(ownerA));
    assert.deepEqual(stored, [{ complete: 0, indexed_count: 2, provider_total: 5_005 }]);

    const small = storeOver(db, { maxRecords: RECORDS_PER_CHUNK });
    await small.load(accountKey(ownerB));
    assert.throws(
      () => small.append(accountKey(ownerB), { records: Array.from({ length: RECORDS_PER_CHUNK + 1 }, (_, index) => record(index, "b")), pageSize: 100, providerTotal: 401 }),
      { message: "LICENSE_INDEX_STORAGE_CAPACITY" },
    );
  });

  it("records an empty fleet's index, and refuses every other zero-record append", async () => {
    const db = database();
    const store = storeOver(db);
    await store.load(accountKey(ownerA));
    // An account the provider reports as empty. The empty page is the whole index,
    // and the slot says so with a zero total rather than a nil one; the real
    // migration accepts it because `0 = 0` satisfies the complete-state coupling.
    store.append(accountKey(ownerA), { records: [], pageSize: 100, providerTotal: 0, startedAt: STAMP, updatedAt: STAMP });
    store.complete(accountKey(ownerA), { indexedAt: STAMP, updatedAt: STAMP });
    await store.flush();
    assert.deepEqual(
      await rowsOf(db, "SELECT next_offset, page_size, provider_total, indexed_count, complete, indexed_at FROM license_index_state WHERE account_id = ?", accountKey(ownerA)),
      [{ next_offset: 0, page_size: 100, provider_total: 0, indexed_count: 0, complete: 1, indexed_at: STAMP }],
    );
    assert.deepEqual(await rowsOf(db, "SELECT COUNT(*) AS rows FROM license_index_records WHERE account_id = ?", accountKey(ownerA)), [{ rows: 0 }]);

    // A fresh adapter over the same database is the read path a new isolate takes,
    // and a complete index with no chunks is a row set it can still serve.
    const reopened = storeOver(db);
    const loaded = await reopened.load(accountKey(ownerA));
    assert.equal(loaded.state.complete, true);
    assert.equal(loaded.state.indexedCount, 0);
    assert.equal(loaded.state.providerTotal, 0);
    assert.deepEqual(loaded.records, []);

    // Every other zero-record append stays refused. An empty page that is not the
    // provider's own zero total is a partial read, and it cannot become the
    // statement above: omitted, nil and non-zero totals are all refused.
    const other = storeOver(db);
    await other.load(accountKey(ownerB));
    assert.throws(() => other.append(accountKey(ownerB), { records: [], pageSize: 100, startedAt: STAMP, updatedAt: STAMP }), { message: "LICENSE_INDEX_STORAGE_INVALID" });
    assert.throws(() => other.append(accountKey(ownerB), { records: [], pageSize: 100, providerTotal: null, startedAt: STAMP, updatedAt: STAMP }), { message: "LICENSE_INDEX_STORAGE_INVALID" });
    assert.throws(() => other.append(accountKey(ownerB), { records: [], pageSize: 100, providerTotal: 5_005, startedAt: STAMP, updatedAt: STAMP }), { message: "LICENSE_INDEX_STORAGE_INVALID" });
    await other.flush();
    assert.deepEqual(await rowsOf(db, "SELECT COUNT(*) AS rows FROM license_index_state WHERE account_id = ?", accountKey(ownerB)), [{ rows: 0 }]);
  });

  it("completes a zero-count slot only when the slot itself says the provider total is zero", async () => {
    const db = database();
    const store = storeOver(db);
    // A slot that was loaded and never appended to holds no provider total at all,
    // so it cannot be completed however empty it is.
    await store.load(accountKey(ownerA));
    assert.throws(() => store.complete(accountKey(ownerA), { indexedAt: STAMP, updatedAt: STAMP }), { message: "LICENSE_INDEX_STORAGE_INVALID" });
    await store.flush();
    assert.deepEqual(await rowsOf(db, "SELECT COUNT(*) AS rows FROM license_index_state"), [{ rows: 0 }]);
    assert.equal(await store.load(accountKey(ownerA)), null);

    // A non-zero provider total beside no records cannot be queued either, so a
    // slot with `indexed_count = 0` and `provider_total = 5005` never exists to be
    // completed - the completeness recomputation is what would refuse it.
    const drifted = storeOver(db);
    await drifted.load(accountKey(ownerB));
    assert.throws(() => drifted.append(accountKey(ownerB), { records: [], pageSize: 100, providerTotal: 5_005, startedAt: STAMP, updatedAt: STAMP }), { message: "LICENSE_INDEX_STORAGE_INVALID" });
    assert.throws(() => drifted.complete(accountKey(ownerB), { indexedAt: STAMP, updatedAt: STAMP }), { message: "LICENSE_INDEX_STORAGE_INVALID" });
    await drifted.flush();
    assert.deepEqual(await rowsOf(db, "SELECT COUNT(*) AS rows FROM license_index_state WHERE account_id = ?", accountKey(ownerB)), [{ rows: 0 }]);
  });

  it("raises every storage failure with the code as a property, not only in the message", async () => {
    const db = database();
    // The message is what this suite matched on before, and the property is what
    // `server/license-directory.mjs` branches on: its fail-closed reset tests
    // `error.code`, and its refresh log names `error.code` beside the counts. A
    // code that lives only in the message reads as `undefined` there, which is how
    // a mid-build refusal leaves a durable prefix no later attempt can get past.
    const assertCoded = (code, expectedCause) => error => {
      assert.equal(error.message, code);
      assert.equal(error.code, code);
      if (expectedCause !== undefined) assert.equal(error.cause, expectedCause);
      return true;
    };

    // Invalid, driven through the public API: a build that has not reached the
    // provider's total cannot be completed.
    const store = storeOver(db);
    await store.load(accountKey(ownerA));
    store.append(accountKey(ownerA), { records: [record(0)], pageSize: 100, providerTotal: 5_005, startedAt: STAMP, updatedAt: STAMP });
    assert.throws(
      () => store.complete(accountKey(ownerA), { indexedAt: STAMP, updatedAt: STAMP }),
      assertCoded("LICENSE_INDEX_STORAGE_INVALID"),
    );

    // Capacity, driven through the public API: the record set past the store's own
    // ceiling, which is the refusal a durable build reaches mid-walk.
    const small = storeOver(db, { maxRecords: RECORDS_PER_CHUNK });
    await small.load(accountKey(ownerB));
    assert.throws(
      () => small.append(accountKey(ownerB), { records: Array.from({ length: RECORDS_PER_CHUNK + 1 }, (_, index) => record(index, "b")), pageSize: 100, providerTotal: 401 }),
      assertCoded("LICENSE_INDEX_STORAGE_CAPACITY"),
    );

    // Unavailable, driven through the public API: the write itself failing. The
    // cause is kept, because the caller surfaces its own error rather than this
    // one, and whoever reads the log needs to know what D1 refused.
    const refusal = new Error("D1_WRITE_REFUSED");
    const unwritable = { prepare: sql => db.prepare(sql), batch: async statements => {
      if (statements.some(statement => !statement.__sql.startsWith("SELECT"))) throw refusal;
      return db.batch(statements);
    } };
    const offline = storeOver(unwritable);
    await offline.load(accountKey(ownerB));
    offline.append(accountKey(ownerB), { records: [record(0, "b")], pageSize: 100, providerTotal: 1, startedAt: STAMP, updatedAt: STAMP });
    await assert.rejects(offline.flush(), assertCoded("LICENSE_INDEX_STORAGE_UNAVAILABLE", refusal));
  });

  it("drops an unreadable row set instead of serving it, and sweeps rows past the retention window", async () => {
    const db = database();
    const store = storeOver(db);
    await store.load(accountKey(ownerA));
    store.append(accountKey(ownerA), { records: [record(0), record(1)], pageSize: 100, providerTotal: 2, startedAt: STAMP, updatedAt: STAMP });
    store.complete(accountKey(ownerA), { indexedAt: STAMP, updatedAt: STAMP });
    await store.flush();
    // A row nothing wrote - a hand-edited or truncated chunk - is not index data.
    await db.prepare("UPDATE license_index_records SET records = ? WHERE account_id = ?").bind('[{"alias":"not a license"}]', accountKey(ownerA)).run();
    const reopened = storeOver(db);
    assert.equal(await reopened.load(accountKey(ownerA)), null);
    await reopened.withBuildLease(accountKey(ownerA), () => reopened.load(accountKey(ownerA)));
    assert.deepEqual(await rowsOf(db, "SELECT COUNT(*) AS rows FROM license_index_records WHERE account_id = ?", accountKey(ownerA)), [{ rows: 0 }]);
    assert.deepEqual(await rowsOf(db, "SELECT COUNT(*) AS rows FROM license_index_state WHERE account_id = ?", accountKey(ownerA)), [{ rows: 0 }]);

    // The retention sweep is what keeps a long-lived table from accumulating
    // every account that ever searched.
    const survivor = storeOver(db);
    await survivor.load(accountKey(ownerB));
    survivor.append(accountKey(ownerB), { records: [record(0, "b")], pageSize: 100, providerTotal: 1, startedAt: STAMP, updatedAt: STAMP });
    survivor.complete(accountKey(ownerB), { indexedAt: STAMP, updatedAt: STAMP });
    await survivor.flush();
    const later = storeOver(db, { now: () => Date.parse(STAMP) + MAX_INDEX_AGE_MS + 60_000 });
    await later.hydrate();
    assert.deepEqual(await rowsOf(db, "SELECT COUNT(*) AS rows FROM license_index_state"), [{ rows: 0 }]);
    assert.deepEqual(await rowsOf(db, "SELECT COUNT(*) AS rows FROM license_index_records"), [{ rows: 0 }]);
  });
});

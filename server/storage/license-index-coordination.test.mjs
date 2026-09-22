import assert from "node:assert/strict";
import { test } from "node:test";
import { createSqliteD1 } from "./d1-sqlite-shim.mjs";
import { readMigrationSql } from "./migration-fixtures.mjs";
import { createD1LicenseIndexStore } from "./d1-license-index-store.mjs";
import { createLicenseDirectory } from "../license-directory.mjs";

const session = { subjectId: "coordination", walletAddress: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" };
const key = `${session.subjectId}:${session.walletAddress}`;
function database() { const db = createSqliteD1(); db.exec(readMigrationSql()); return db; }
function gate() { let release; const promise = new Promise(resolve => { release = resolve; }); return { promise, release }; }
function background() { const jobs = []; return { run: job => jobs.push(job), settle: () => Promise.all(jobs.splice(0)) }; }
function append(store, alias, count = 1) {
  store.reset(key);
  store.append(key, { records: Array.from({ length: count }, (_, i) => ({ id: `license-${i}`, alias })), pageSize: 100, providerTotal: count });
  store.complete(key);
}

test("a database lease deduplicates independent builders and a new isolate resumes the exact prefix", async () => {
  const db = database();
  const held = gate();
  const calls = [];
  const rows = Array.from({ length: 60 }, (_, i) => ({ id: `license-${i}`, alias: `License ${i}`, totalCount: 60 }));
  const isolate = (name, wait = Promise.resolve()) => {
    const store = createD1LicenseIndexStore({ db });
    const directory = createLicenseDirectory({ store, subrequestBudget: 19, log: () => {},
      readMembership: async () => rows.map(({ id, alias }) => ({ id, alias })), readGroups: async () => [],
      projectLicense: row => row,
      readPage: async (_session, { offset, pageSize }) => { calls.push({ name, offset }); await wait; return rows.slice(offset, offset + Math.min(20, pageSize)); },
    });
    return { directory, store };
  };
  const a = isolate("a", held.promise);
  const b = isolate("b");
  await a.directory.snapshot(session);
  const workA = background();
  const workB = background();
  await a.directory.progress(session, new URLSearchParams(), { background: workA.run });
  await b.directory.progress(session, new URLSearchParams(), { background: workB.run });
  await workB.settle();
  assert.equal(calls.filter(call => call.name === "b").length, 0);
  held.release();
  await workA.settle();
  const c = isolate("c");
  const workC = background();
  await c.directory.progress(session, new URLSearchParams(), { background: workC.run });
  await workC.settle();
  assert.deepEqual(calls.map(call => call.offset), [0, 20, 40]);
  assert.equal((await c.directory.progress(session)).phase, "ready");
  assert.equal((await a.directory.progress(session)).phase, "ready", "the first isolate observes another isolate's promotion");
  assert.equal((await a.directory.snapshot(session)).licenses.length, 60);
  db.close();
});

test("an expired builder cannot overwrite a newer owner even if its provider response arrives late", async () => {
  const db = database();
  let clock = Date.now();
  const a = createD1LicenseIndexStore({ db, now: () => clock });
  const b = createD1LicenseIndexStore({ db, now: () => clock });
  const held = gate();
  const started = gate();
  const obsolete = a.withBuildLease(key, async () => {
    await a.load(key);
    started.release();
    await held.promise;
    append(a, "obsolete");
  });
  const rejected = assert.rejects(obsolete, { code: "LICENSE_INDEX_STORAGE_UNAVAILABLE" });
  await started.promise;
  clock += 46_000;
  await b.withBuildLease(key, async () => { await b.load(key); append(b, "current"); });
  held.release();
  await rejected;
  const persisted = await createD1LicenseIndexStore({ db }).load(key);
  assert.equal(persisted.records[0].alias, "current");
  assert.equal((await a.loadFresh(key)).records[0].alias, "current");
  db.close();
});

test("invalidation atomically revokes a different isolate's builder", async () => {
  const db = database();
  const a = createD1LicenseIndexStore({ db });
  const b = createD1LicenseIndexStore({ db });
  const held = gate();
  const started = gate();
  const old = a.withBuildLease(key, async () => {
    await a.load(key); started.release(); await held.promise; append(a, "old alias");
  });
  const rejected = assert.rejects(old, { code: "LICENSE_INDEX_STORAGE_UNAVAILABLE" });
  await started.promise;
  await b.invalidateAccount(key);
  await b.withBuildLease(key, async () => { await b.load(key); append(b, "new alias"); });
  held.release();
  await rejected;
  assert.equal((await b.loadFresh(key)).records[0].alias, "new alias");
  db.close();
});

test("fresh reads reuse unchanged records and observe a replacement with the same timestamp and count", async () => {
  const db = database();
  const clock = () => Date.parse("2026-09-22T00:00:00.000Z");
  const a = createD1LicenseIndexStore({ db, now: clock });
  const b = createD1LicenseIndexStore({ db, now: clock });
  await a.withBuildLease(key, async () => { await a.load(key); append(a, "first"); });
  const first = await b.loadFresh(key);
  assert.equal((await b.loadFresh(key)).records, first.records);
  await a.withBuildLease(key, async () => { await a.load(key); append(a, "second"); });
  assert.equal((await b.loadFresh(key)).records[0].alias, "second");
  db.close();
});

test("ordinary navigation retains the catalog and forced refresh is durably pending before answering", async () => {
  const db = database();
  let clock = Date.now();
  const rows = Array.from({ length: 60 }, (_, i) => ({ id: `license-${i}`, alias: `License ${i}`, totalCount: 60 }));
  const held = gate();
  let wait = Promise.resolve();
  let pageReads = 0;
  const isolate = () => createLicenseDirectory({
    store: createD1LicenseIndexStore({ db, now: () => clock }), now: () => clock, log: () => {},
    readMembership: async () => rows, readGroups: async () => [], projectLicense: row => row,
    readPage: async (_session, { offset, pageSize }) => { pageReads++; await wait; return rows.slice(offset, offset + pageSize); },
  });
  await isolate().search(session, new URLSearchParams());
  clock += 3 * 60_000;
  const before = pageReads;
  const a = isolate();
  const b = isolate();
  assert.equal((await a.snapshot(session)).coverage.indexing, undefined);
  assert.equal(pageReads, before, "navigation after the old two-minute TTL does not rebuild unchanged inventory");
  wait = held.promise;
  const workA = background();
  const workB = background();
  const refreshing = await a.snapshot(session, new URLSearchParams({ refresh: "1" }), { background: workA.run });
  assert.ok(refreshing.coverage.indexing);
  assert.equal(refreshing.licenses.length, 60);
  const other = await b.progress(session, new URLSearchParams(), { background: workB.run });
  assert.equal(other.phase, "indexing", "another isolate must not call the old snapshot ready");
  await workB.settle();
  assert.equal(pageReads, before + 1, "only one isolate started the replacement");
  held.release();
  await workA.settle();
  assert.equal((await b.progress(session)).phase, "ready");
  db.close();
});

test("5,005 licenses with refused probes stay within the invocation request budget including coordination", async () => {
  const raw = database();
  let spent = 0;
  const wrap = statement => ({ ...statement,
    bind: (...params) => wrap(statement.bind(...params)),
    all: async () => { spent++; return statement.all(); },
    first: async () => { spent++; return statement.first(); },
    run: async () => { spent++; return statement.run(); },
  });
  const db = { ...raw, prepare: sql => wrap(raw.prepare(sql)), batch: async statements => { spent++; return raw.batch(statements); } };
  const rows = Array.from({ length: 5005 }, (_, i) => ({ id: `license-${i}`, alias: `License ${i}`, totalCount: 5005 }));
  const offsets = [];
  const costs = [];
  let phase = "indexing";
  for (let invocation = 0; invocation < 10 && phase !== "ready"; invocation++) {
    spent = 0;
    // Each invocation deliberately gets a fresh isolate and its cold storage
    // reads, making the budget stricter than the warm production polling path.
    const store = createD1LicenseIndexStore({ db });
    await store.hydrate();
    const directory = createLicenseDirectory({ store, log: () => {},
      readMembership: async () => { spent++; return rows.map(({ id, alias }) => ({ id, alias })); },
      readGroups: async () => { spent++; return []; }, projectLicense: row => row,
      readPage: async (_session, { offset, pageSize }) => {
        spent++;
        if (pageSize > 100) throw new Error("provider refuses oversized pages");
        offsets.push(offset);
        return rows.slice(offset, offset + pageSize);
      },
    });
    const jobs = background();
    const status = await directory.progress(session, new URLSearchParams(), { background: jobs.run });
    await jobs.settle();
    await store.flush();
    phase = status.phase;
    costs.push(spent);
    assert.ok(spent + 5 <= 50, `invocation ${invocation} used ${spent} index requests plus five boundary requests`);
  }
  assert.equal(phase, "ready");
  assert.deepEqual(offsets, Array.from({ length: 51 }, (_, i) => i * 100));
  assert.ok(costs.length > 1);
  raw.close();
});

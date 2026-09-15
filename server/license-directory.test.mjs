import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { test } from "node:test";
import { createLicenseDirectory, LICENSE_DIRECTORY_SUBREQUEST_BUDGET, PROBE_PAGE_SIZE, PROBE_PAGE_SIZES, parseLicenseDirectoryGroupsQuery, parseLicenseDirectoryQuery } from "./license-directory.mjs";
import { getAuthenticatedReadContract } from "./read-contracts.mjs";

const ownerA = { subjectId: "subject-a", walletAddress: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" };
const ownerB = { subjectId: "subject-b", walletAddress: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" };

// The build's log line names the decision and nothing account-specific. The
// fixture's own identifiers all contain one of these substrings, so any of them
// reaching the line fails here instead of relying on a reader to notice.
const LOG_KEYS = ["complete", "event", "owned", "pageSize", "pages", "probeFellBack", "probeHonored", "probes", "source"];
function assertNoAccountIdentifiers(line) {
  assert.deepEqual(Object.keys(JSON.parse(line)).sort(), LOG_KEYS);
  assert.equal(/0x|serg|node-|subject-|wallet/i.test(line), false);
}

function makeRows(prefix, count = 5_005) {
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

function directoryFor(datasets, calls = [], options = {}) {
  const rowsFor = session => session.subjectId === ownerA.subjectId ? datasets.a : datasets.b;
  return {
    calls,
    directory: createLicenseDirectory({
      readPage: async (session, { offset, pageSize }) => {
        calls.push({ subjectId: session.subjectId, offset, pageSize });
        const rows = rowsFor(session);
        return rows.slice(offset, offset + pageSize);
      },
      readMembership: async session => rowsFor(session).map(({ id, alias, isLeased, isBound }) => ({ id, alias, isLeased, isBound })),
      readGroups: async session => Array.from({ length: 250 }, (_, index) => ({ id: `${session.subjectId}-group-${index}`, name: `${session.subjectId} Group ${index}`, licenseCount: index + 1 })),
      projectLicense: (row, identity) => ({ id: row.id, alias: identity?.alias ?? row.alias, nodeId: row.nodeId, deviceName: row.deviceName, isLeased: identity?.isLeased ?? row.isLeased, isBound: identity?.isBound ?? row.isBound, flagged: row.flagged }),
      log: () => {},
      ...options,
    }),
  };
}

// The probe is only real if the request contract lets it reach the provider. A
// contract ceiling above the probe lets a larger request through; one below it
// makes every build fall back to the captured size, which reads as a working
// fix while leaving the subrequest failure exactly where it was. The ceiling's
// own bound is `MAX_LICENSE_LIST_PAGE_SIZE`, which `PROBE_PAGE_SIZE` is defined
// as, so the two cannot drift apart without this test noticing.
test("the license list contract admits the directory probe size and rejects a larger one", () => {
  const contract = getAuthenticatedReadContract("licenses.list");
  const built = JSON.parse(contract.buildRequest({ skip: 2 * PROBE_PAGE_SIZE, take: PROBE_PAGE_SIZE }).body);
  assert.deepEqual(built, { role: "uno", page: 3, pageSize: PROBE_PAGE_SIZE, enabled: true, skip: 2 * PROBE_PAGE_SIZE, take: PROBE_PAGE_SIZE });
  assert.throws(() => contract.buildRequest({ skip: 0, take: PROBE_PAGE_SIZE + 1 }), /UPSTREAM_PAGINATION_INVALID/);
  // The skip/take invariant and every other paged route keep their contract.
  assert.throws(() => contract.buildRequest({ skip: 1, take: PROBE_PAGE_SIZE }), /UPSTREAM_PAGINATION_INVALID/);
  assert.throws(() => getAuthenticatedReadContract("rewards.allocations").buildRequest({ skip: 0, take: PROBE_PAGE_SIZE }), /UPSTREAM_PAGINATION_INVALID/);
  // 50 is the Workers Free per-invocation subrequest ceiling, which is what
  // made the captured 20-row walk impossible on this plan.
  assert.ok(LICENSE_DIRECTORY_SUBREQUEST_BUDGET < 50);
});

test("the probe ladder descends from the contract ceiling to the captured fallback", () => {
  // The captured production read refused a 1,000-row page, so the ladder must
  // offer the provider smaller pages before it resorts to the 100-row size a
  // big fleet cannot finish in one invocation. Every candidate stays integral
  // and above that fallback, and the list is ordered largest first.
  assert.deepEqual(PROBE_PAGE_SIZES, [1000, 500, 250]);
  assert.ok(PROBE_PAGE_SIZES.every(size => Number.isSafeInteger(size) && size > 100));
  assert.deepEqual([...PROBE_PAGE_SIZES].sort((left, right) => right - left), [...PROBE_PAGE_SIZES]);
});

test("full-inventory indexing covers 5,005 licenses with one probed page size", async () => {
  const calls = [];
  const logs = [];
  const { directory } = directoryFor({ a: makeRows("a"), b: makeRows("b") }, calls, { log: line => logs.push(line) });
  const result = await directory.search(ownerA, new URLSearchParams({ q: "116b", page: "1", pageSize: "100" }));
  assert.equal(result.coverage.state, "complete");
  assert.equal(result.coverage.indexedCount, 5_005);
  assert.equal(result.coverage.providerTotal, 5_005);
  assert.equal(result.pagination.totalCount, 1);
  assert.equal(result.licenses[0].alias, "a-Serg-work");
  assert.equal(result.licenses[0].sourcePage, 223);
  // The probe honored at its own size is the size of every page read in the
  // build, so the whole inventory costs ceil(5,005 / probe) reads.
  const expectedOffsets = Array.from({ length: Math.ceil(5_005 / PROBE_PAGE_SIZE) }, (_, index) => index * PROBE_PAGE_SIZE);
  assert.deepEqual([...new Set(calls.map(call => call.pageSize))], [PROBE_PAGE_SIZE]);
  assert.deepEqual(calls.map(call => call.offset), expectedOffsets);
  const browse = await directory.search(ownerA, new URLSearchParams({ page: "1", pageSize: "100" }));
  assert.equal(browse.pagination.totalCount, 5_005);
  assert.equal(browse.licenses.length, 100);
  assert.deepEqual(browse.counts, { all: 5_005, reporting: 0, leased: 2_503, bound: 1_669, flagged: 52, transit: 0 });
  const leased = await directory.search(ownerA, new URLSearchParams({ status: "leased", page: "1", pageSize: "100" }));
  assert.equal(leased.pagination.totalCount, 2_503);
  assert.equal(leased.counts.all, 5_005);
  assert.ok(leased.licenses.every(license => license.isLeased === true));
  // The warmed searches reuse the index, so the build logged exactly one line
  // and no later search added one.
  assert.equal(calls.length, expectedOffsets.length);
  assert.equal(logs.length, 1);
  assert.deepEqual(JSON.parse(logs[0]), { event: "license_directory_pages", source: "licenses.list", pageSize: PROBE_PAGE_SIZE, probeHonored: true, probeFellBack: false, probes: 1, pages: expectedOffsets.length, owned: 5_005, complete: true });
  assertNoAccountIdentifiers(logs[0]);
});

test("a provider that refuses the largest candidate adopts the next size it honors", async () => {
  const rows = makeRows("a");
  const calls = [];
  const logs = [];
  const directory = createLicenseDirectory({
    readPage: async (_session, { offset, pageSize }) => {
      calls.push({ offset, pageSize });
      // The captured production failure: an oversized page is refused outright,
      // not clamped, while the next candidate down is served in full.
      if (pageSize === PROBE_PAGE_SIZE) throw new Error("pageSize too large");
      return rows.slice(offset, offset + pageSize);
    },
    readMembership: async () => rows,
    readGroups: async () => [],
    projectLicense: row => ({ id: row.id, alias: row.alias }),
    log: line => logs.push(line),
  });
  const result = await directory.search(ownerA, new URLSearchParams({ q: "Serg-work" }));
  assert.equal(result.coverage.state, "complete");
  assert.equal(result.coverage.providerTotal, 5_005);
  assert.equal(result.licenses[0].alias, "a-Serg-work");
  // One refused 1,000-row probe, then the whole build at the 500 rows the
  // provider did answer: the refused candidate never becomes a page read, and
  // every page after it uses the one adopted size.
  const expectedOffsets = Array.from({ length: Math.ceil(5_005 / 500) }, (_, index) => index * 500);
  assert.deepEqual(calls.map(call => call.pageSize), [PROBE_PAGE_SIZE, ...expectedOffsets.map(() => 500)]);
  assert.deepEqual(calls.map(call => call.offset), [0, ...expectedOffsets]);
  assert.ok(calls.slice(1).every(call => call.pageSize === 500));
  assert.deepEqual(JSON.parse(logs[0]), { event: "license_directory_pages", source: "licenses.list", pageSize: 500, probeHonored: false, probeFellBack: false, probes: 2, pages: expectedOffsets.length + 1, owned: 5_005, complete: true });
  assertNoAccountIdentifiers(logs[0]);
});

test("adapts when the provider caps the probe at the observed 20-row boundary", async () => {
  const rows = makeRows("a");
  const calls = [];
  const directory = createLicenseDirectory({
    readPage: async (_session, { offset, pageSize }) => {
      calls.push({ offset, pageSize });
      return rows.slice(offset, offset + Math.min(pageSize, 20));
    },
    readMembership: async () => rows,
    readGroups: async () => [],
    projectLicense: (row, identity) => ({ id: row.id, alias: identity?.alias ?? row.alias, isLeased: identity?.isLeased ?? row.isLeased, isBound: identity?.isBound ?? row.isBound, flagged: row.flagged }),
    // A budget large enough to admit this walk, so the test keeps pinning what
    // the build does with a 20-row provider rather than what the budget does.
    subrequestBudget: 300,
    log: () => {},
  });
  const result = await directory.search(ownerA, new URLSearchParams({ q: "Serg-work" }));
  assert.equal(result.coverage.indexedCount, 5_005);
  assert.equal(result.licenses[0].alias, "a-Serg-work");
  assert.equal(calls.length, 251);
  assert.equal(calls[0].pageSize, PROBE_PAGE_SIZE);
  assert.ok(calls.slice(1).every(call => call.pageSize === 20));
  assert.equal(calls.at(-1).offset, 5_000);
});

test("every refused candidate falls back to the captured size and still completes when the fleet fits", async () => {
  const rows = makeRows("a", 300);
  const calls = [];
  const logs = [];
  const directory = createLicenseDirectory({
    readPage: async (_session, { offset, pageSize }) => {
      calls.push({ offset, pageSize });
      if (pageSize !== 100) throw new Error("pageSize too large");
      return rows.slice(offset, offset + pageSize);
    },
    readMembership: async () => rows,
    readGroups: async () => [],
    projectLicense: row => ({ id: row.id, alias: row.alias }),
    log: line => logs.push(line),
  });
  const result = await directory.search(ownerA, new URLSearchParams({ q: "Serg-work" }));
  assert.equal(result.coverage.indexedCount, 300);
  assert.equal(result.coverage.providerTotal, 300);
  // Every candidate is refused, then the captured size serves the whole build
  // exactly as it did before the ladder existed, so the degraded path is the
  // previous behaviour rather than a new failure.
  assert.deepEqual(calls.map(call => call.pageSize), [...PROBE_PAGE_SIZES, 100, 100, 100]);
  assert.deepEqual(calls.map(call => call.offset), [0, 0, 0, 0, 100, 200]);
  // A refusal is visible as itself, not only as a probe that was not honored.
  assert.deepEqual(JSON.parse(logs[0]), { event: "license_directory_pages", source: "licenses.list", pageSize: 100, probeHonored: false, probeFellBack: true, probes: PROBE_PAGE_SIZES.length, pages: 6, owned: 300, complete: true });
  assertNoAccountIdentifiers(logs[0]);
});

test("a refused candidate never yields a complete index", async () => {
  const rows = makeRows("a");
  const calls = [];
  const logs = [];
  const directory = createLicenseDirectory({
    readPage: async (_session, { offset, pageSize }) => {
      calls.push({ offset, pageSize });
      // Every candidate and the fallback refuse, so the build has no page it
      // could honestly report coverage from.
      throw new Error(`refused page size ${pageSize}`);
    },
    readMembership: async () => rows,
    readGroups: async () => [],
    projectLicense: row => ({ id: row.id, alias: row.alias }),
    log: line => logs.push(line),
  });
  // The provider's own failure surfaces, not one the ladder invented, and no
  // index is served.
  await assert.rejects(directory.search(ownerA, new URLSearchParams({ q: "Serg-work" })), /refused page size 1000/);
  assert.deepEqual(calls.map(call => call.pageSize), [...PROBE_PAGE_SIZES, 100]);
  assert.equal(logs.length, 1);
  const line = JSON.parse(logs[0]);
  assert.equal(line.complete, false);
  assert.equal(line.owned, null);
  assert.equal(line.probes, PROBE_PAGE_SIZES.length);
  assertNoAccountIdentifiers(logs[0]);
});

test("a build past the subrequest budget fails closed without a partial complete index", async () => {
  const rows = makeRows("a");
  const calls = [];
  const logs = [];
  const directory = createLicenseDirectory({
    readPage: async (_session, { offset, pageSize }) => {
      calls.push({ offset, pageSize });
      return rows.slice(offset, offset + Math.min(pageSize, 20));
    },
    readMembership: async () => rows,
    readGroups: async () => [],
    projectLicense: row => ({ id: row.id, alias: row.alias }),
    subrequestBudget: 8,
    log: line => logs.push(line),
  });
  const budgetFailure = error => error.code === "LICENSE_DIRECTORY_SUBREQUEST_BUDGET" && error.status === 503;
  await assert.rejects(directory.search(ownerA, new URLSearchParams({ q: "Serg-work" })), budgetFailure);
  // The build stopped before spending past its budget, announced itself once,
  // and named neither a license id nor an alias.
  assert.equal(calls.length, 8);
  assert.equal(logs.length, 1);
  assert.deepEqual(JSON.parse(logs[0]), { event: "license_directory_pages", source: "licenses.list", pageSize: 20, probeHonored: false, probeFellBack: false, probes: 1, pages: 8, owned: 5_005, complete: false });
  assertNoAccountIdentifiers(logs[0]);
  // A rejected build leaves nothing cached, so the next search fails the same
  // way instead of serving a partial index as complete.
  await assert.rejects(directory.search(ownerA, new URLSearchParams({ q: "Serg-work" })), budgetFailure);
  assert.equal(logs.length, 2);
  assert.ok(logs.every(line => JSON.parse(line).complete === false));
});

test("alias search and group browsing use the warmed account index without a second inventory scan", async () => {
  const calls = [];
  const { directory } = directoryFor({ a: makeRows("a"), b: makeRows("b") }, calls);
  await directory.search(ownerA, new URLSearchParams({ q: "116b" }));
  const callsAfterBuild = calls.length;
  const aliasResult = await directory.search(ownerA, new URLSearchParams({ q: "Serg-work" }));
  assert.equal(aliasResult.pagination.totalCount, 1);
  assert.equal(aliasResult.licenses[0].alias, "a-Serg-work");
  const groups = await directory.groups(ownerA);
  assert.equal(groups.groups.length, 250);
  assert.equal(groups.groups.at(-1).name, "subject-a Group 99");
  const filteredGroups = await directory.groups(ownerA, new URLSearchParams({ q: "group-249" }));
  assert.equal(filteredGroups.groups.length, 1);
  assert.equal(calls.length, callsAfterBuild);
});

test("directory cache is account-scoped and rejects client subject selectors", async () => {
  const { directory } = directoryFor({ a: makeRows("a"), b: makeRows("b") });
  const mine = await directory.search(ownerA, new URLSearchParams({ q: "Serg-work" }));
  const other = await directory.search(ownerB, new URLSearchParams({ q: "Serg-work" }));
  assert.equal(mine.licenses[0].alias, "a-Serg-work");
  assert.equal(other.licenses[0].alias, "b-Serg-work");
  assert.throws(() => parseLicenseDirectoryQuery(new URLSearchParams("q=Serg-work&owner=subject-a")), error => error.code === "LICENSE_DIRECTORY_QUERY_INVALID" && error.status === 400);
  assert.throws(() => parseLicenseDirectoryGroupsQuery(new URLSearchParams("wallet=other")), error => error.code === "LICENSE_DIRECTORY_QUERY_INVALID" && error.status === 400);
});

test("warmed indexed searches stay below the 50 ms p95 lookup budget", async () => {
  const { directory } = directoryFor({ a: makeRows("a"), b: makeRows("b") });
  await directory.search(ownerA, new URLSearchParams({ q: "Serg-work" }));
  const samples = [];
  const queries = ["116b", "Serg-work", "Galaxy", "node-0499", "not-found", "a-node-12"];
  for (let index = 0; index < 240; index += 1) {
    const started = performance.now();
    await directory.search(ownerA, new URLSearchParams({ q: queries[index % queries.length], pageSize: "100" }));
    samples.push(performance.now() - started);
  }
  samples.sort((left, right) => left - right);
  const p95 = samples[Math.floor(samples.length * 0.95)];
  if (process.env.NODEHUB_PERF_REPORT === "1") console.log(JSON.stringify({ benchmark: "license-directory-warmed-search", records: 5_005, samples: samples.length, p95Ms: Number(p95.toFixed(3)) }));
  assert.ok(p95 < 50, `indexed lookup p95 was ${p95.toFixed(2)} ms`);
});

test("a missing provider page never becomes a partial complete index", async () => {
  const rows = makeRows("a");
  const directory = createLicenseDirectory({
    readPage: async (_session, { offset, pageSize }) => offset === 1_000 ? [] : rows.slice(offset, offset + pageSize),
    readMembership: async () => rows,
    readGroups: async () => [],
    projectLicense: row => ({ id: row.id, alias: row.alias }),
    log: () => {},
  });
  await assert.rejects(directory.search(ownerA, new URLSearchParams({ q: "Serg-work" })), error => error.code === "LICENSE_DIRECTORY_INCOMPLETE" && error.status === 503);
});

const keyOf = session => `${session.subjectId}:${session.walletAddress.toLocaleLowerCase()}`;

/**
 * The durable store as `createLicenseDirectory` consumes it: the same lifecycle
 * over a Map, so a "new isolate" is a new directory over the same rows. It is a
 * deliberately thin object - load/append/complete/reset - because that is the
 * whole contract the directory depends on.
 */
function memoryStore() {
  const rows = new Map();
  const calls = [];
  return {
    rows,
    calls,
    async load(accountId) {
      calls.push({ kind: "load", accountId });
      const row = rows.get(accountId);
      return row ? { state: { ...row.state }, records: [...row.records] } : null;
    },
    append(accountId, { records, pageSize = null, providerTotal = null, startedAt = null, updatedAt = null }) {
      calls.push({ kind: "append", accountId, added: records.length });
      const row = rows.get(accountId) ?? { state: null, records: [] };
      row.records.push(...records);
      row.state = {
        accountId,
        nextOffset: row.records.length,
        pageSize,
        providerTotal,
        indexedCount: row.records.length,
        complete: false,
        startedAt,
        indexedAt: null,
        updatedAt,
      };
      rows.set(accountId, row);
      return { ...row.state };
    },
    complete(accountId, { indexedAt = null, updatedAt = null } = {}) {
      calls.push({ kind: "complete", accountId });
      const row = rows.get(accountId);
      row.state = { ...row.state, complete: true, indexedAt, updatedAt };
      return { ...row.state };
    },
    reset(accountId) {
      calls.push({ kind: "reset", accountId });
      rows.delete(accountId);
    },
  };
}

test("a durable build stops at its budget with honest progress, and a fresh isolate finishes it", async () => {
  const store = memoryStore();
  const datasets = { a: makeRows("a"), b: makeRows("b") };
  const firstCalls = [];
  // A budget of 14 leaves the durable build two provider reads: the membership
  // read and one page. That is the shape of the production account, which cannot
  // finish 51 page reads inside one invocation.
  const first = directoryFor(datasets, firstCalls, { store, subrequestBudget: 14 });
  const partial = await first.directory.search(ownerA, new URLSearchParams({ q: "Serg-work" }));
  assert.equal(partial.coverage.state, "building");
  assert.equal(partial.coverage.providerTotal, 5_005);
  assert.equal(partial.coverage.indexedCount, 1_000);
  assert.equal(partial.coverage.indexedAt, null);
  // A partial index is not served as rows, and not written as complete.
  assert.deepEqual(partial.licenses, []);
  assert.equal(partial.pagination.totalCount, 0);
  assert.deepEqual(partial.counts, { all: 0, reporting: 0, leased: 0, bound: 0, flagged: 0, transit: 0 });
  assert.equal(store.rows.get(keyOf(ownerA)).state.complete, false);
  assert.deepEqual(firstCalls.map(call => call.offset), [0]);

  // A fresh isolate: a new directory over the same persisted rows.
  const secondCalls = [];
  const second = directoryFor(datasets, secondCalls, { store });
  const done = await second.directory.search(ownerA, new URLSearchParams({ q: "Serg-work" }));
  assert.equal(done.coverage.state, "complete");
  assert.equal(done.coverage.indexedCount, 5_005);
  assert.equal(done.coverage.providerTotal, 5_005);
  assert.equal(done.licenses.length, 1);
  assert.equal(done.licenses[0].alias, "a-Serg-work");
  // The resumed walk starts exactly where the first invocation stopped and steps
  // by the page size it measured, so no page is skipped and none is re-read.
  assert.deepEqual(secondCalls.map(call => call.offset), [1_000, 2_000, 3_000, 4_000, 5_000]);
  assert.equal(store.rows.get(keyOf(ownerA)).state.complete, true);
  assert.equal(store.rows.get(keyOf(ownerA)).state.providerTotal, 5_005);
});

test("a durable build that never reaches the provider total never reports complete", async () => {
  const store = memoryStore();
  const datasets = { a: makeRows("a"), b: makeRows("b") };
  const directory = directoryFor(datasets, [], { store, subrequestBudget: 14 }).directory;
  const first = await directory.search(ownerA, new URLSearchParams());
  assert.equal(first.coverage.state, "building");
  const second = await directory.search(ownerA, new URLSearchParams());
  assert.equal(second.coverage.state, "building");
  // Every answer is progress and none of them is a complete index, in the
  // response or in the stored row.
  assert.equal(second.coverage.indexedCount, 2_000);
  assert.ok(second.coverage.indexedCount < second.coverage.providerTotal);
  assert.deepEqual(second.licenses, []);
  assert.equal(store.rows.get(keyOf(ownerA)).state.complete, false);
});

test("a durable build that cannot reach the provider total fails closed instead of storing a short index", async () => {
  const store = memoryStore();
  const rows = makeRows("a");
  const directory = createLicenseDirectory({
    readPage: async (_session, { offset, pageSize }) => (offset >= 1_000 ? [] : rows.slice(offset, offset + pageSize)),
    readMembership: async () => rows,
    readGroups: async () => [],
    projectLicense: row => ({ id: row.id, alias: row.alias }),
    store,
    subrequestBudget: 200,
    log: () => {},
  });
  await assert.rejects(directory.search(ownerA, new URLSearchParams()), error => error.code === "LICENSE_DIRECTORY_INCOMPLETE" && error.status === 503);
  assert.equal(store.rows.get(keyOf(ownerA)).state.complete, false);
  assert.equal(store.calls.some(call => call.kind === "complete"), false);
});

test("a fresh durable index is served with no upstream read, and one past its TTL is rebuilt", async () => {
  let clock = Date.parse("2026-09-15T00:00:00.000Z");
  const now = () => clock;
  const store = memoryStore();
  const datasets = { a: makeRows("a"), b: makeRows("b") };
  const built = directoryFor(datasets, [], { store, now, ttlMs: 1_000 });
  const first = await built.directory.search(ownerA, new URLSearchParams({ q: "Serg-work" }));
  assert.equal(first.coverage.state, "complete");

  // A fresh isolate inside the TTL reads the index out of the store: no page read
  // and no membership read at all.
  const warmCalls = [];
  const warm = directoryFor(datasets, warmCalls, { store, now, ttlMs: 1_000 });
  const served = await warm.directory.search(ownerA, new URLSearchParams({ q: "Serg-work" }));
  assert.equal(served.coverage.state, "complete");
  assert.equal(served.coverage.indexedCount, 5_005);
  assert.equal(served.licenses[0].alias, "a-Serg-work");
  assert.deepEqual(warmCalls, []);

  // Past the TTL the stored snapshot is not served: the provider is read again,
  // and the alias that changed in the meantime is what the search finds.
  clock += 2_000;
  datasets.a = datasets.a.map(row => ({ ...row, alias: row.alias === "a-Serg-work" ? "a-renamed" : row.alias }));
  const staleCalls = [];
  const stale = directoryFor(datasets, staleCalls, { store, now, ttlMs: 1_000 });
  const refreshed = await stale.directory.search(ownerA, new URLSearchParams({ q: "Serg-work" }));
  assert.equal(refreshed.coverage.state, "complete");
  assert.equal(refreshed.coverage.indexedCount, 5_005);
  assert.ok(staleCalls.length > 0);
  const staleMiss = await stale.directory.search(ownerA, new URLSearchParams({ q: "renamed" }));
  assert.equal(staleMiss.licenses[0].alias, "a-renamed");
  assert.equal(store.rows.get(keyOf(ownerA)).state.indexedAt, new Date(clock).toISOString());
});

test("the durable index is account-scoped, and a store this shape is required to be complete", async () => {
  const store = memoryStore();
  const datasets = { a: makeRows("a"), b: makeRows("b") };
  const mine = await directoryFor(datasets, [], { store }).directory.search(ownerA, new URLSearchParams({ q: "Serg-work" }));
  const other = await directoryFor(datasets, [], { store }).directory.search(ownerB, new URLSearchParams({ q: "Serg-work" }));
  assert.equal(mine.licenses[0].alias, "a-Serg-work");
  assert.equal(other.licenses[0].alias, "b-Serg-work");
  // Each account's index is its own row set, and neither is served for the other.
  assert.equal(store.rows.get(keyOf(ownerA)).state.complete, true);
  assert.equal(store.rows.get(keyOf(ownerB)).state.complete, true);
  assert.notDeepEqual(store.rows.get(keyOf(ownerA)).records.slice(0, 2), store.rows.get(keyOf(ownerB)).records.slice(0, 2));
  // A store that cannot be read, written and completed is refused at construction
  // rather than discovered halfway through a build.
  const dependencies = {
    readPage: async () => [],
    readMembership: async () => [],
    readGroups: async () => [],
    projectLicense: row => ({ id: row.id }),
  };
  assert.throws(() => createLicenseDirectory({ ...dependencies, store: { load: async () => null } }), /LICENSE_DIRECTORY_STORE_INVALID/);
  assert.throws(() => createLicenseDirectory({ ...dependencies, store: {} }), /LICENSE_DIRECTORY_STORE_INVALID/);
});

test("with no durable store the directory keeps its in-process build, once per isolate", async () => {
  const datasets = { a: makeRows("a"), b: makeRows("b") };
  const firstCalls = [];
  const first = await directoryFor(datasets, firstCalls).directory.search(ownerA, new URLSearchParams({ q: "Serg-work" }));
  assert.equal(first.coverage.state, "complete");
  assert.equal(first.coverage.indexedCount, 5_005);
  // Nothing is shared between isolates: the next one builds the index again
  // instead of reading it from anywhere.
  const secondCalls = [];
  const second = await directoryFor(datasets, secondCalls).directory.search(ownerA, new URLSearchParams({ q: "Serg-work" }));
  assert.equal(second.coverage.state, "complete");
  assert.deepEqual(secondCalls.map(call => call.offset), firstCalls.map(call => call.offset));
  assert.equal(firstCalls.length, Math.ceil(5_005 / PROBE_PAGE_SIZE));
});

test("a durable invocation that spends its whole budget on the probe ladder reports progress instead of failing", async () => {
  const store = memoryStore();
  const rows = makeRows("a");
  const directory = createLicenseDirectory({
    readPage: async (_session, { offset, pageSize }) => {
      // The captured production behaviour: every candidate above the fallback is
      // refused outright, so the ladder costs probes before the first page.
      if (pageSize !== 100) throw new Error(`refused page size ${pageSize}`);
      return rows.slice(offset, offset + pageSize);
    },
    readMembership: async () => rows,
    readGroups: async () => [],
    projectLicense: row => ({ id: row.id, alias: row.alias }),
    store,
    // Three provider reads: the membership read and two refused candidates.
    subrequestBudget: 15,
    log: () => {},
  });
  const result = await directory.search(ownerA, new URLSearchParams());
  assert.equal(result.coverage.state, "building");
  assert.equal(result.coverage.indexedCount, 0);
  assert.equal(result.coverage.providerTotal, null);
  assert.deepEqual(result.licenses, []);
  // Nothing is complete, and the next invocation still finishes the account.
  assert.equal(store.rows.size, 0);
  const resumed = directoryFor({ a: rows, b: rows }, [], { store });
  const done = await resumed.directory.search(ownerA, new URLSearchParams());
  assert.equal(done.coverage.state, "complete");
  assert.equal(done.coverage.indexedCount, 5_005);
});

test("a verified alias write drops the stored index with the in-memory one", async () => {
  const store = memoryStore();
  const datasets = { a: makeRows("a"), b: makeRows("b") };
  const { directory } = directoryFor(datasets, [], { store });
  await directory.search(ownerA, new URLSearchParams());
  assert.equal(store.rows.get(keyOf(ownerA)).state.complete, true);
  directory.invalidate(ownerA);
  assert.equal(store.rows.has(keyOf(ownerA)), false);
});

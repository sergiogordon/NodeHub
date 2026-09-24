import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { test } from "node:test";
import { createLicenseDirectory, LICENSE_DIRECTORY_SNAPSHOT_MAX_AGE_MS, LICENSE_DIRECTORY_SUBREQUEST_BUDGET, PROBE_PAGE_SIZE, PROBE_PAGE_SIZES, parseLicenseDirectoryGroupsQuery, parseLicenseDirectoryQuery, parseLicenseInventoryQuery } from "./license-directory.mjs";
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

/**
 * The request boundary's handle on detached work, in the shape the directory
 * calls it: a replacement index is built behind the answer that served a stale
 * snapshot, so the boundary owns it - the Worker with `waitUntil` plus a flush,
 * and this collector so a test can await the walk the way that boundary does.
 */
function handoff() {
  const pending = [];
  return {
    background: work => { pending.push(work); },
    settle: () => Promise.all(pending.splice(0)),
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

test("Node-sized budget completes a 5,005-row inventory when provider cap is 100", async () => {
  const rows = makeRows("node");
  const calls = [];
  const directory = createLicenseDirectory({
    readPage: async (_session, { offset, pageSize }) => {
      calls.push({ offset, pageSize });
      if (pageSize > 100) throw new Error("page size refused");
      return rows.slice(offset, offset + Math.min(pageSize, 100));
    },
    readMembership: async () => rows.map(({ id, alias, isLeased, isBound }) => ({ id, alias, isLeased, isBound })),
    readGroups: async () => [],
    projectLicense: row => ({ id: row.id, alias: row.alias }),
    subrequestBudget: 100,
    log: () => {},
  });
  const result = await directory.search(ownerA, new URLSearchParams({ page: "1", pageSize: "100" }));
  assert.equal(result.coverage.state, "complete");
  assert.equal(result.coverage.indexedCount, 5_005);
  assert.equal(result.coverage.providerTotal, 5_005);
  assert.equal(result.pagination.totalCount, 5_005);
  assert.equal(calls.at(-1).offset, 5_000);
  assert.ok(calls.length <= 100);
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

test("a durable build overlaps known-total page reads without changing the ordered index", async () => {
  const store = memoryStore();
  const rows = makeRows("a");
  const calls = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const directory = createLicenseDirectory({
    readPage: async (_session, { offset, pageSize }) => {
      calls.push({ offset, pageSize });
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise(resolve => setTimeout(resolve, 5));
      inFlight -= 1;
      return rows.slice(offset, offset + pageSize);
    },
    readMembership: async () => rows,
    readGroups: async () => [],
    projectLicense: row => ({ id: row.id, alias: row.alias }),
    store,
    log: () => {},
  });

  // The first request seeds the membership catalog. The next poll answers with
  // those rows immediately and hands the detailed list walk to the boundary -
  // this is the path whose page reads should overlap.
  const detached = handoff();
  await directory.snapshot(ownerA, new URLSearchParams());
  const result = await directory.snapshot(ownerA, new URLSearchParams(), { background: detached.background });
  assert.equal(result.coverage.state, "complete");
  assert.equal(result.coverage.indexedCount, 5_005);
  assert.equal(result.coverage.detailsComplete, false);
  assert.deepEqual(result.coverage.indexing, { indexedCount: 0, providerTotal: 5_005 });
  // The replacement the boundary was handed is the one that walks the list.
  await detached.settle();
  assert.equal(maxInFlight, 4);
  // Promise.all preserves the requested offset order before the durable append,
  // so overlapping reads cannot reorder or duplicate the stored prefix.
  assert.deepEqual(calls.map(call => call.offset), [0, 1_000, 2_000, 3_000, 4_000, 5_000]);
  assert.equal(store.rows.get(keyOf(ownerA)).records.length, 5_005);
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

test("a durable build that cannot reach the provider total fails closed and clears the rows it appended", async () => {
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
  // The walk appended pages before it found the gap, and none of them is left
  // behind: a prefix that can never complete is not a row set to resume from.
  assert.equal(store.calls.some(call => call.kind === "complete"), false);
  assert.ok(store.calls.some(call => call.kind === "append"));
  assert.ok(store.calls.some(call => call.kind === "reset" && call.accountId === keyOf(ownerA)));
  assert.equal(store.rows.has(keyOf(ownerA)), false);
});

test("a durable build that fails a completeness check clears the stored rows so the next attempt starts clean", async () => {
  const store = memoryStore();
  const rows = makeRows("a");
  const calls = [];
  let drifting = true;
  const directory = createLicenseDirectory({
    // The captured drift: the provider answers the first page, then serves a short
    // page for a walk it has already told the account is 5,005 records long.
    readPage: async (_session, { offset, pageSize }) => {
      calls.push(offset);
      if (drifting && offset >= 1_000) return [];
      return rows.slice(offset, offset + pageSize);
    },
    readMembership: async () => rows,
    readGroups: async () => [],
    projectLicense: row => ({ id: row.id, alias: row.alias }),
    store,
    subrequestBudget: 200,
    log: () => {},
  });
  await assert.rejects(directory.search(ownerA, new URLSearchParams()), error => error.code === "LICENSE_DIRECTORY_INCOMPLETE");
  assert.equal(store.rows.has(keyOf(ownerA)), false);

  // The next attempt starts from an empty store rather than resuming the prefix
  // that could never complete, so one drifting poll does not poison the account
  // out of ever building its index.
  drifting = false;
  calls.length = 0;
  const retried = await directory.search(ownerA, new URLSearchParams());
  assert.equal(retried.coverage.state, "complete");
  assert.equal(retried.coverage.indexedCount, 5_005);
  assert.equal(calls[0], 0);
  assert.equal(store.rows.get(keyOf(ownerA)).state.complete, true);
});

test("a durable build that fails on a storage error clears the rows it appended so the next attempt starts clean", async () => {
  const store = memoryStore();
  const rows = makeRows("a");
  const calls = [];
  // The store takes the first page and then refuses the next one, which is the
  // shape a capacity refusal takes mid-build: the pages before it are already
  // durable, and the prefix it leaves is one no later attempt can extend.
  let refusing = true;
  let appendsTaken = 0;
  const failingStore = {
    ...store,
    append(accountId, delta) {
      appendsTaken += 1;
      if (refusing && appendsTaken > 1) throw Object.assign(new Error("LICENSE_INDEX_STORAGE_CAPACITY"), { code: "LICENSE_INDEX_STORAGE_CAPACITY" });
      return store.append(accountId, delta);
    },
  };
  const directory = createLicenseDirectory({
    readPage: async (_session, { offset, pageSize }) => {
      calls.push(offset);
      return rows.slice(offset, offset + pageSize);
    },
    readMembership: async () => rows,
    readGroups: async () => [],
    projectLicense: row => ({ id: row.id, alias: row.alias }),
    store: failingStore,
    subrequestBudget: 200,
    log: () => {},
  });
  await assert.rejects(directory.search(ownerA, new URLSearchParams()), error => error.code === "LICENSE_INDEX_STORAGE_CAPACITY");
  // The page the store took before the refusal is not left behind: the storage
  // code is in the fail-closed set for exactly this reason, and a prefix no
  // later attempt can extend is not a row set to resume from.
  assert.ok(store.calls.some(call => call.kind === "append"));
  assert.ok(store.calls.some(call => call.kind === "reset" && call.accountId === keyOf(ownerA)));
  assert.equal(store.rows.has(keyOf(ownerA)), false);
  assert.equal(store.calls.some(call => call.kind === "complete"), false);

  // The next attempt starts from an empty store rather than the poisoned prefix,
  // and reaches the provider's own total instead of failing the same way again.
  refusing = false;
  appendsTaken = 0;
  calls.length = 0;
  const retried = await directory.search(ownerA, new URLSearchParams());
  assert.equal(retried.coverage.state, "complete");
  assert.equal(retried.coverage.indexedCount, 5_005);
  assert.equal(retried.coverage.providerTotal, 5_005);
  assert.equal(calls[0], 0);
  assert.equal(store.rows.get(keyOf(ownerA)).state.complete, true);
});

test("a durable build of an empty fleet completes with a zero-record index instead of failing closed", async () => {
  const store = memoryStore();
  // A freshly generated wallet that owns nothing: the provider answers the first
  // page as a complete, empty read. The in-process build already treats that as a
  // finished index of zero records, so the durable path has to agree rather than
  // failing closed on the zero-row page it was always going to see first.
  const datasets = { a: [], b: makeRows("b") };
  const { directory } = directoryFor(datasets, [], { store });
  const result = await directory.search(ownerA, new URLSearchParams({ q: "", page: "1", pageSize: "100" }));
  assert.equal(result.coverage.state, "complete");
  assert.equal(result.coverage.indexedCount, 0);
  assert.equal(result.coverage.providerTotal, 0);
  assert.deepEqual(result.licenses, []);
  assert.deepEqual(result.pagination, { page: 1, pageSize: 100, returnedCount: 0, totalCount: 0, nextPage: null, unavailable: false });
  assert.deepEqual(result.counts, { all: 0, reporting: 0, leased: 0, bound: 0, flagged: 0, transit: 0 });
  // The slot records the empty read as the statement it is - the provider
  // reported this account as empty - rather than as a nil total, which is what
  // lets a zero-record row set be complete at all.
  const slot = store.rows.get(keyOf(ownerA));
  assert.equal(slot.state.complete, true);
  assert.equal(slot.state.indexedCount, 0);
  assert.equal(slot.state.providerTotal, 0);
  assert.deepEqual(slot.records, []);

  // The stored slot is a complete snapshot rather than a build in progress: the
  // next isolate answers from it with no provider read at all.
  const laterCalls = [];
  const later = await directoryFor(datasets, laterCalls, { store }).directory.search(ownerA, new URLSearchParams());
  assert.equal(later.coverage.state, "complete");
  assert.equal(later.coverage.indexedCount, 0);
  assert.deepEqual(laterCalls, []);
});

test("a durable build of an empty fleet answers what the in-process build answers", async () => {
  // The in-process build is the reference behaviour for an empty account, and the
  // two paths have to agree on the answer rather than only on the fact that one
  // exists: same coverage, same empty page, same zeroed counts.
  const datasets = { a: [], b: makeRows("b") };
  const durable = await directoryFor(datasets, [], { store: memoryStore() }).directory.search(ownerA, new URLSearchParams());
  const inProcess = await directoryFor(datasets).directory.search(ownerA, new URLSearchParams());
  assert.deepEqual({ ...durable.coverage, indexedAt: null }, { ...inProcess.coverage, indexedAt: null });
  assert.deepEqual(durable.licenses, inProcess.licenses);
  assert.deepEqual(durable.pagination, inProcess.pagination);
  assert.deepEqual(durable.counts, inProcess.counts);
});

test("a zero-row page after a populated first page still fails closed with no reported total", async () => {
  const store = memoryStore();
  // The first page is a full read that reports no total, and the page after it
  // comes back empty. That is a truncated read rather than an empty account, and
  // it stays fail-closed: treating it as terminal would store a complete index
  // for a fleet the provider was only momentarily unable to page.
  const firstPage = makeRows("a", 1_000).map(({ totalCount, ...row }) => row);
  const directory = createLicenseDirectory({
    readPage: async (_session, { offset, pageSize }) => (offset === 0 ? firstPage.slice(0, pageSize) : []),
    readMembership: async () => firstPage,
    readGroups: async () => [],
    projectLicense: row => ({ id: row.id, alias: row.alias }),
    store,
    subrequestBudget: 200,
    log: () => {},
  });
  await assert.rejects(directory.search(ownerA, new URLSearchParams()), error => error.code === "LICENSE_DIRECTORY_INCOMPLETE" && error.status === 503);
  // The prefix the walk appended before the gap is not left behind as a row set
  // to resume from, and nothing was completed.
  assert.equal(store.calls.some(call => call.kind === "complete"), false);
  assert.equal(store.rows.has(keyOf(ownerA)), false);
});

test("a durable refresh of an account that went empty replaces the snapshot with a zero-record index", async () => {
  let clock = Date.parse("2026-09-15T00:00:00.000Z");
  const now = () => clock;
  const store = memoryStore();
  const datasets = { a: makeRows("a"), b: makeRows("b") };
  await directoryFor(datasets, [], { store, now, ttlMs: 1_000 }).directory.search(ownerA, new URLSearchParams());
  assert.equal(store.rows.get(keyOf(ownerA)).state.complete, true);

  // Minutes later every license is gone. The snapshot is past the refresh
  // interval, so it is served while the replacement runs behind it - and the
  // replacement for an account the provider now reports as empty is a complete
  // index of nothing rather than a build that can never finish.
  clock += 2_000;
  datasets.a = [];
  const detached = handoff();
  const dusty = directoryFor(datasets, [], { store, now, ttlMs: 1_000 }).directory;
  const shown = await dusty.search(ownerA, new URLSearchParams(), { background: detached.background });
  assert.equal(shown.coverage.state, "complete");
  assert.equal(shown.coverage.indexedCount, 5_005);
  assert.deepEqual(shown.coverage.indexing, { indexedCount: 0, providerTotal: 5_005 });
  // The replacement is the boundary's to run, and the replacement for an account
  // the provider now reports as empty is a complete index of nothing rather than
  // a build that can never finish.
  await detached.settle();
  const refreshed = await dusty.search(ownerA, new URLSearchParams());
  assert.equal(refreshed.coverage.state, "complete");
  assert.equal(refreshed.coverage.indexedCount, 0);
  assert.equal(refreshed.coverage.providerTotal, 0);
  assert.deepEqual(refreshed.licenses, []);
  assert.equal(store.rows.get(keyOf(ownerA)).state.complete, true);
  assert.equal(store.rows.get(keyOf(ownerA)).records.length, 0);
  assert.equal(store.rows.has(`${keyOf(ownerA)}:refresh`), false);
});

test("a durable build that stops on budget keeps the progress it made", async () => {
  const store = memoryStore();
  const datasets = { a: makeRows("a"), b: makeRows("b") };
  const { directory } = directoryFor(datasets, [], { store, subrequestBudget: 14 });
  const partial = await directory.search(ownerA, new URLSearchParams());
  assert.equal(partial.coverage.state, "building");
  // Running out of budget is not an integrity failure: the rows the invocation
  // read stay durable, so the next invocation resumes instead of starting over.
  assert.equal(store.rows.get(keyOf(ownerA)).state.complete, false);
  assert.equal(store.rows.get(keyOf(ownerA)).records.length, 1_000);
  assert.equal(store.calls.some(call => call.kind === "reset"), false);
});

test("a durable snapshot inside the refresh interval is served with no upstream read at all", async () => {
  let clock = Date.parse("2026-09-15T00:00:00.000Z");
  const now = () => clock;
  const store = memoryStore();
  const datasets = { a: makeRows("a"), b: makeRows("b") };
  const built = directoryFor(datasets, [], { store, now, ttlMs: 1_000 });
  const first = await built.directory.search(ownerA, new URLSearchParams({ q: "Serg-work" }));
  assert.equal(first.coverage.state, "complete");
  assert.equal(first.coverage.indexing, undefined);

  // A fresh isolate inside the refresh interval reads the index out of the store:
  // no page read and no membership read at all.
  const warmCalls = [];
  const warm = directoryFor(datasets, warmCalls, { store, now, ttlMs: 1_000 });
  const served = await warm.directory.search(ownerA, new URLSearchParams({ q: "Serg-work" }));
  assert.equal(served.coverage.state, "complete");
  assert.equal(served.coverage.indexedCount, 5_005);
  assert.equal(served.licenses[0].alias, "a-Serg-work");
  assert.equal("indexing" in served.coverage, false);
  assert.deepEqual(warmCalls, []);
});

test("a durable snapshot past the refresh interval is served while the rebuild runs behind it", async () => {
  let clock = Date.parse("2026-09-15T00:00:00.000Z");
  const now = () => clock;
  const store = memoryStore();
  const datasets = { a: makeRows("a"), b: makeRows("b") };
  await directoryFor(datasets, [], { store, now, ttlMs: 1_000 }).directory.search(ownerA, new URLSearchParams());
  const key = keyOf(ownerA);
  const builtAt = new Date(clock).toISOString();
  assert.equal(store.rows.get(key).state.indexedAt, builtAt);

  // The operator's next search, minutes later: the stored snapshot has left the
  // refresh interval, and it is still the answer. The alias the provider now
  // serves is not what this request waits on - the rows already here are.
  clock += 2_000;
  datasets.a = datasets.a.map(row => ({ ...row, alias: row.alias === "a-Serg-work" ? "a-renamed" : row.alias }));
  const dustyCalls = [];
  const detached = handoff();
  const dusty = directoryFor(datasets, dustyCalls, { store, now, ttlMs: 1_000 });
  const shown = await dusty.directory.search(ownerA, new URLSearchParams({ q: "Serg-work" }), { background: detached.background });
  assert.equal(shown.coverage.state, "complete");
  assert.equal(shown.coverage.indexedCount, 5_005);
  assert.equal(shown.coverage.providerTotal, 5_005);
  assert.equal(shown.coverage.indexedAt, builtAt);
  assert.equal(shown.licenses[0].alias, "a-Serg-work");
  // Answered from the store: the rows on screen are the snapshot's, and the
  // provider walk is beside the answer rather than in front of it.
  assert.deepEqual(shown.coverage.indexing, { indexedCount: 0, providerTotal: 5_005 });
  // The owed refresh is durable, not a note in the isolate that served this: the
  // stored row carries a stamp completion never writes.
  assert.notEqual(store.rows.get(key).state.updatedAt, store.rows.get(key).state.indexedAt);

  // The replacement the boundary was handed is the one that rebuilds: it completes
  // at the provider's own total and replaces the snapshot, so the next search
  // finds what changed - without any request in between having had nothing to
  // show.
  await detached.settle();
  assert.ok(dustyCalls.length > 0);
  const refreshed = await dusty.directory.search(ownerA, new URLSearchParams({ q: "renamed" }));
  assert.equal(refreshed.coverage.state, "complete");
  assert.equal(refreshed.coverage.indexedCount, 5_005);
  assert.equal(refreshed.coverage.providerTotal, 5_005);
  assert.equal("indexing" in refreshed.coverage, false);
  assert.equal(refreshed.licenses[0].alias, "a-renamed");
  // The replacement replaced the snapshot: one row set at the account's key, at
  // the provider's total, with the refresh slot left empty behind it.
  assert.equal(store.rows.get(key).records.length, 5_005);
  assert.equal(store.rows.get(key).state.complete, true);
  assert.equal(store.rows.get(key).state.indexedAt, new Date(clock).toISOString());
  assert.equal(store.rows.get(key).state.indexedAt, store.rows.get(key).state.updatedAt);
  assert.equal(store.rows.has(`${key}:refresh`), false);
});

test("a second read while the replacement is in flight joins it instead of walking the provider twice", async () => {
  let clock = Date.parse("2026-09-15T00:00:00.000Z");
  const now = () => clock;
  const store = memoryStore();
  const datasets = { a: makeRows("a"), b: makeRows("b") };
  await directoryFor(datasets, [], { store, now, ttlMs: 1_000 }).directory.search(ownerA, new URLSearchParams());
  const key = keyOf(ownerA);
  clock += 2_000;

  // The provider holds its probe read, so the second read below provably arrives
  // while the replacement is genuinely in flight rather than after it landed.
  let release;
  const held = new Promise(resolve => { release = resolve; });
  const pageReads = [];
  const { directory } = directoryFor(datasets, [], {
    store,
    now,
    ttlMs: 1_000,
    readPage: async (session, { offset, pageSize }) => {
      pageReads.push(offset);
      await held;
      return datasets.a.slice(offset, offset + pageSize);
    },
  });
  const first = handoff();
  const second = handoff();
  const one = await directory.search(ownerA, new URLSearchParams(), { background: first.background });
  const two = await directory.search(ownerA, new URLSearchParams(), { background: second.background });
  // Both answers are the snapshot's rows, and both name the same replacement
  // beside them: one walk has begun, not two.
  assert.equal(one.coverage.indexedCount, 5_005);
  assert.equal(two.coverage.indexedCount, 5_005);
  assert.deepEqual(one.coverage.indexing, { indexedCount: 0, providerTotal: 5_005 });
  assert.deepEqual(two.coverage.indexing, { indexedCount: 0, providerTotal: 5_005 });
  assert.deepEqual(pageReads, [0]);

  // The one replacement finishes, and the account's slot holds its rows exactly
  // once: the second read added no second walk to the slot.
  release();
  await first.settle();
  await second.settle();
  assert.deepEqual(pageReads, [0, 1_000, 2_000, 3_000, 4_000, 5_000]);
  assert.equal(store.rows.get(key).records.length, 5_005);
  assert.equal(store.rows.get(key).state.indexedAt, store.rows.get(key).state.updatedAt);
  assert.equal(store.rows.has(`${key}:refresh`), false);
});

test("a durable snapshot past the maximum age is not served as the current index", async () => {
  let clock = Date.parse("2026-09-15T00:00:00.000Z");
  const now = () => clock;
  const store = memoryStore();
  const datasets = { a: makeRows("a"), b: makeRows("b") };
  await directoryFor(datasets, [], { store, now, ttlMs: 1_000 }).directory.search(ownerA, new URLSearchParams());
  const key = keyOf(ownerA);
  assert.equal(store.rows.get(key).state.complete, true);

  // Long past any refresh that could ever have succeeded, the snapshot is no
  // longer evidence of what the account holds: it is not served as current, the
  // provider is read again, and the answer is built from what it reports.
  clock += LICENSE_DIRECTORY_SNAPSHOT_MAX_AGE_MS + 1_000;
  datasets.a = datasets.a.map(row => ({ ...row, alias: row.alias === "a-Serg-work" ? "a-renamed" : row.alias }));
  const calls = [];
  const aged = directoryFor(datasets, calls, { store, now, ttlMs: 1_000 });
  const current = await aged.directory.search(ownerA, new URLSearchParams({ q: "renamed" }));
  assert.equal(current.coverage.state, "complete");
  assert.equal(current.coverage.indexedCount, 5_005);
  assert.equal("indexing" in current.coverage, false);
  assert.equal(current.licenses[0].alias, "a-renamed");
  assert.ok(calls.length > 0);
  assert.ok(store.calls.some(call => call.kind === "reset" && call.accountId === key));
  assert.equal(store.rows.get(key).state.complete, true);
  assert.equal(store.rows.get(key).state.indexedAt, new Date(clock).toISOString());
});

test("an incomplete row set is never served as complete, and a refresh never doubles the snapshot", async () => {
  let clock = Date.parse("2026-09-15T00:00:00.000Z");
  const now = () => clock;
  const datasets = { a: makeRows("a"), b: makeRows("b") };
  const store = memoryStore();
  await directoryFor(datasets, [], { store, now, ttlMs: 1_000 }).directory.search(ownerA, new URLSearchParams());
  const key = keyOf(ownerA);
  const builtAt = store.rows.get(key).state.indexedAt;
  assert.equal(store.rows.get(key).records.length, 5_005);

  // A build that only read one page is progress, not an index: its coverage says
  // so and none of its rows is served as a license.
  const partialStore = memoryStore();
  const partial = await directoryFor(datasets, [], { store: partialStore, now, ttlMs: 1_000, subrequestBudget: 14 }).directory.search(ownerA, new URLSearchParams());
  assert.equal(partial.coverage.state, "building");
  assert.notEqual(partial.coverage.state, "complete");
  assert.deepEqual(partial.licenses, []);
  assert.equal(partialStore.rows.get(key).state.complete, false);

  // Past the refresh interval, with a budget that cannot finish the replacement in
  // one invocation: the answer is still the complete snapshot at its full total,
  // and the partial replacement is only ever reported as progress beside it.
  clock += 2_000;
  datasets.a = datasets.a.map(row => ({ ...row, alias: "a-renamed" }));
  const dusty = directoryFor(datasets, [], { store, now, ttlMs: 1_000, subrequestBudget: 14 });
  const detached = handoff();
  const armed = await dusty.directory.search(ownerA, new URLSearchParams(), { background: detached.background });
  assert.deepEqual(armed.coverage.indexing, { indexedCount: 0, providerTotal: 5_005 });
  // The replacement is the boundary's to run, and it stops on its budget rather
  // than finishing: its rows are progress in its own slot, and the snapshot was
  // untouched while it ran.
  await detached.settle();
  assert.equal(store.rows.get(key).records.length, 5_005);
  assert.equal(store.rows.get(key).state.complete, true);
  assert.equal(store.rows.get(key).state.indexedAt, builtAt);
  assert.equal(store.rows.get(`${key}:refresh`).records.length, 1_000);
  assert.equal(store.rows.get(`${key}:refresh`).state.complete, false);

  // A later invocation finishes the replacement from the prefix it left. The
  // answer it serves first is still the snapshot, with that prefix's own counts
  // beside it; the walk it hands to the boundary is the one that completes it.
  // The account's slot is then replaced rather than appended to: 5,005 records,
  // never 10,010, and no row set holding both indexes at once.
  const finishCalls = [];
  const finishing = directoryFor(datasets, finishCalls, { store, now, ttlMs: 1_000 });
  const finishDetached = handoff();
  const served = await finishing.directory.search(ownerA, new URLSearchParams(), { background: finishDetached.background });
  assert.equal(served.coverage.state, "complete");
  assert.equal(served.coverage.indexedCount, 5_005);
  assert.equal(served.pagination.totalCount, 5_005);
  assert.equal(served.licenses.length, 100);
  // A fresh isolate has measured nothing yet, so its answer names the snapshot's
  // own total and the prefix the replacement will resume from is the one the walk
  // reads back from the store.
  assert.deepEqual(served.coverage.indexing, { indexedCount: 0, providerTotal: 5_005 });
  await finishDetached.settle();
  const finished = await finishing.directory.search(ownerA, new URLSearchParams({ q: "renamed" }));
  assert.equal(finished.coverage.state, "complete");
  assert.equal(finished.coverage.indexedCount, 5_005);
  assert.equal(finished.coverage.providerTotal, 5_005);
  assert.equal("indexing" in finished.coverage, false);
  assert.equal(finished.licenses[0].alias, "a-renamed");
  assert.equal(finishCalls[0].offset, 1_000);
  assert.equal(store.rows.get(key).records.length, 5_005);
  assert.equal(store.rows.get(key).state.complete, true);
  assert.equal(store.rows.has(`${key}:refresh`), false);
});

test("a refresh that cannot finish leaves the complete snapshot answering", async () => {
  let clock = Date.parse("2026-09-15T00:00:00.000Z");
  const now = () => clock;
  const store = memoryStore();
  const datasets = { a: makeRows("a"), b: makeRows("b") };
  await directoryFor(datasets, [], { store, now, ttlMs: 1_000 }).directory.search(ownerA, new URLSearchParams());
  clock += 2_000;

  const logs = [];
  const directory = createLicenseDirectory({
    readPage: async (_session, { offset, pageSize }) => {
      // The provider answers the replacement's first page and then fails, which is
      // the shape a transient outage takes mid-refresh.
      if (offset > 0) throw new Error("provider unavailable");
      return datasets.a.slice(offset, offset + pageSize);
    },
    readMembership: async () => datasets.a,
    readGroups: async () => [],
    projectLicense: (row, identity) => ({ id: row.id, alias: identity?.alias ?? row.alias }),
    store,
    now,
    ttlMs: 1_000,
    log: line => logs.push(line),
  });
  const detached = handoff();
  const armed = await directory.search(ownerA, new URLSearchParams(), { background: detached.background });
  assert.deepEqual(armed.coverage.indexing, { indexedCount: 0, providerTotal: 5_005 });
  // The replacement is the boundary's to run, and it fails there. The search is
  // still an answer: the snapshot is complete, the rows are its rows, and the
  // failure is visible as itself - a code and two counts, never an account or a
  // license.
  await detached.settle();
  const answered = await directory.search(ownerA, new URLSearchParams({ q: "Serg-work" }), { background: () => {} });
  assert.equal(answered.coverage.state, "complete");
  assert.equal(answered.coverage.indexedCount, 5_005);
  assert.equal(answered.licenses[0].alias, "a-Serg-work");
  assert.deepEqual(answered.coverage.indexing, { indexedCount: 1_000, providerTotal: 5_005 });
  const failure = logs.map(line => JSON.parse(line)).find(line => line.event === "license_directory_refresh_failed");
  assert.ok(failure);
  assert.deepEqual(Object.keys(failure).sort(), ["code", "event", "indexed", "owned", "source"]);
  assert.equal(/0x|serg|node-|subject-|wallet/i.test(JSON.stringify(failure)), false);
  // The snapshot is still the account's complete index afterwards, and the next
  // request can still replace it.
  assert.equal(store.rows.get(keyOf(ownerA)).state.complete, true);
  assert.equal(store.rows.get(keyOf(ownerA)).records.length, 5_005);
});

test("a refresh that fails on a storage error logs that code rather than unknown", async () => {
  let clock = Date.parse("2026-09-15T00:00:00.000Z");
  const now = () => clock;
  const store = memoryStore();
  const datasets = { a: makeRows("a"), b: makeRows("b") };
  await directoryFor(datasets, [], { store, now, ttlMs: 1_000 }).directory.search(ownerA, new URLSearchParams());
  clock += 2_000;

  const logs = [];
  // The store takes the replacement's first page and then refuses the next one,
  // which is the shape a capacity refusal takes mid-refresh: the rows before it
  // are durable in the replacement's own slot. The refusal carries the code beside
  // its message, the way `d1-license-index-store.mjs` now raises it, because a
  // bare `Error` is what made this path log "unknown" and keep the prefix.
  let refusing = true;
  let appendsTaken = 0;
  const failingStore = {
    ...store,
    append(accountId, delta) {
      appendsTaken += 1;
      if (refusing && appendsTaken > 1) throw Object.assign(new Error("LICENSE_INDEX_STORAGE_CAPACITY"), { code: "LICENSE_INDEX_STORAGE_CAPACITY" });
      return store.append(accountId, delta);
    },
  };
  const directory = createLicenseDirectory({
    readPage: async (_session, { offset, pageSize }) => datasets.a.slice(offset, offset + pageSize),
    readMembership: async () => datasets.a,
    readGroups: async () => [],
    projectLicense: (row, identity) => ({ id: row.id, alias: identity?.alias ?? row.alias }),
    store: failingStore,
    now,
    ttlMs: 1_000,
    log: line => logs.push(line),
  });
  const detached = handoff();
  const armed = await directory.search(ownerA, new URLSearchParams(), { background: detached.background });
  // The replacement is the boundary's to run, and the walk into the store refusal
  // happens there. The search is still an answer: the snapshot is complete, the
  // rows are its rows, and the failure is visible as itself - a code and two
  // counts, never an account or a license.
  await detached.settle();
  const answered = await directory.search(ownerA, new URLSearchParams({ q: "Serg-work" }), { background: () => {} });
  assert.equal(armed.coverage.state, "complete");
  // The refused walk's own counts are what the snapshot reports beside it: it got
  // as far as the page the store refused.
  assert.deepEqual(armed.coverage.indexing, { indexedCount: 0, providerTotal: 5_005 });
  assert.equal(answered.coverage.state, "complete");
  assert.equal(answered.coverage.indexedCount, 5_005);
  assert.equal(answered.licenses[0].alias, "a-Serg-work");
  assert.deepEqual(answered.coverage.indexing, { indexedCount: 2_000, providerTotal: 5_005 });
  const failure = logs.map(line => JSON.parse(line)).find(line => line.event === "license_directory_refresh_failed");
  assert.ok(failure);
  assert.deepEqual(Object.keys(failure).sort(), ["code", "event", "indexed", "owned", "source"]);
  assert.equal(failure.code, "LICENSE_INDEX_STORAGE_CAPACITY");
  assert.equal(failure.indexed, 2_000);
  assert.equal(failure.owned, 5_005);
  assert.equal(/0x|serg|node-|subject-|wallet/i.test(JSON.stringify(failure)), false);
  // The half-built replacement is dropped rather than left as the prefix the next
  // refresh resumes from and fails against the same way.
  assert.equal(store.rows.has(`${keyOf(ownerA)}:refresh`), false);
  // The snapshot is still the account's complete index afterwards, and the next
  // request can still replace it.
  assert.equal(store.rows.get(keyOf(ownerA)).state.complete, true);
  assert.equal(store.rows.get(keyOf(ownerA)).records.length, 5_005);
});

test("a replacement left behind by an earlier snapshot is dropped rather than resumed", async () => {
  let clock = Date.parse("2026-09-15T00:00:00.000Z");
  const now = () => clock;
  const store = memoryStore();
  const datasets = { a: makeRows("a"), b: makeRows("b") };
  await directoryFor(datasets, [], { store, now, ttlMs: 1_000 }).directory.search(ownerA, new URLSearchParams());
  const key = keyOf(ownerA);
  const slot = `${key}:refresh`;
  const firstSnapshotAt = store.rows.get(key).state.indexedAt;

  // A dusty episode whose replacement only got one page in, so it is left behind
  // as rows this snapshot started.
  clock += 2_000;
  const dusty = directoryFor(datasets, [], { store, now, ttlMs: 1_000, subrequestBudget: 14 }).directory;
  const dustyHandoff = handoff();
  await dusty.search(ownerA, new URLSearchParams(), { background: dustyHandoff.background });
  await dustyHandoff.settle();
  assert.equal(store.rows.get(slot).records.length, 1_000);
  assert.equal(store.rows.get(slot).state.startedAt, firstSnapshotAt);

  // A different snapshot now under the account's key, with that slot never cleared:
  // the shape a crash between replacing a snapshot and dropping its replacement
  // leaves behind.
  const secondSnapshotAt = new Date(clock).toISOString();
  store.rows.set(key, { state: { ...store.rows.get(key).state, indexedAt: secondSnapshotAt, updatedAt: secondSnapshotAt }, records: store.rows.get(key).records });
  // And the operator comes back after the refresh interval, as before.
  clock += 2_000;

  // The next episode builds against the snapshot it is actually replacing: the
  // leftover is dropped, the walk starts from the account's first record rather
  // than from a prefix of the older read, and every record the replacement serves
  // is the current provider's.
  datasets.a = datasets.a.map(row => ({ ...row, alias: "a-second" }));
  const calls = [];
  const later = directoryFor(datasets, calls, { store, now, ttlMs: 1_000 }).directory;
  // The first request of the episode serves the snapshot it has, as always ...
  const laterHandoff = handoff();
  const armed = await later.search(ownerA, new URLSearchParams(), { background: laterHandoff.background });
  assert.deepEqual(armed.coverage.indexing, { indexedCount: 0, providerTotal: 5_005 });
  // ... and the replacement behind it is the one that replaces it.
  await laterHandoff.settle();
  const replaced = await later.search(ownerA, new URLSearchParams({ q: "a-second" }));
  assert.equal(replaced.coverage.state, "complete");
  assert.equal(replaced.coverage.indexedCount, 5_005);
  assert.equal(replaced.pagination.totalCount, 5_005);
  assert.equal("indexing" in replaced.coverage, false);
  assert.equal(calls[0].offset, 0);
  assert.equal(store.rows.has(slot), false);
  assert.equal(store.rows.get(key).records.every(record => record.alias === "a-second"), true);
});

test("with no store the in-process TTL is unchanged: past it the caller waits for the rebuild", async () => {
  let clock = Date.parse("2026-09-15T00:00:00.000Z");
  const now = () => clock;
  const datasets = { a: makeRows("a"), b: makeRows("b") };
  const calls = [];
  const directory = directoryFor(datasets, calls, { now, ttlMs: 1_000 }).directory;
  const first = await directory.search(ownerA, new URLSearchParams({ q: "Serg-work" }));
  assert.equal(first.coverage.state, "complete");
  assert.equal("indexing" in first.coverage, false);
  const builds = calls.length;

  // Inside the TTL the in-process index answers again without a second build.
  const warm = await directory.search(ownerA, new URLSearchParams({ q: "Serg-work" }));
  assert.equal(warm.licenses[0].alias, "a-Serg-work");
  assert.equal(calls.length, builds);

  // Past it the index is dropped and rebuilt in front of the caller, which is the
  // behaviour this profile has always had: no snapshot is served, and nothing is
  // marked as refreshing behind one.
  clock += 2_000;
  datasets.a = datasets.a.map(row => ({ ...row, alias: row.alias === "a-Serg-work" ? "a-renamed" : row.alias }));
  const stale = await directory.search(ownerA, new URLSearchParams({ q: "renamed" }));
  assert.equal(stale.coverage.state, "complete");
  assert.equal(stale.licenses[0].alias, "a-renamed");
  assert.equal("indexing" in stale.coverage, false);
  assert.ok(calls.length > builds);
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
  // A replacement a refresh had started goes with the index it was built against:
  // its rows were read before the write that made the index wrong.
  store.append(`${keyOf(ownerA)}:refresh`, { records: [{ id: "0x01", alias: "a-node-0000" }], pageSize: 1_000, providerTotal: 5_005 });
  directory.invalidate(ownerA);
  assert.equal(store.rows.has(keyOf(ownerA)), false);
  assert.equal(store.rows.has(`${keyOf(ownerA)}:refresh`), false);
});

test("a replacement in flight when a verified alias write lands does not promote the rows it read", async () => {
  let clock = Date.parse("2026-09-15T00:00:00.000Z");
  const now = () => clock;
  const store = memoryStore();
  const datasets = { a: makeRows("a"), b: makeRows("b") };
  await directoryFor(datasets, [], { store, now, ttlMs: 1_000 }).directory.search(ownerA, new URLSearchParams());
  const key = keyOf(ownerA);
  clock += 2_000;

  let release;
  const held = new Promise(resolve => { release = resolve; });
  const { directory } = directoryFor(datasets, [], {
    store,
    now,
    ttlMs: 1_000,
    readPage: async (session, { offset, pageSize }) => {
      await held;
      return datasets.a.slice(offset, offset + pageSize);
    },
  });
  const detached = handoff();
  await directory.search(ownerA, new URLSearchParams(), { background: detached.background });
  // The write that makes the index wrong on purpose lands while the replacement
  // is still reading: the rows it read are no longer this account's index.
  directory.invalidate(ownerA);
  release();
  await detached.settle();
  // The replacement does not promote over the rebuild the write asked for: the
  // account slot is empty, and the rows it read go with it.
  assert.equal(store.rows.has(key), false);
  assert.equal(store.rows.has(`${key}:refresh`), false);
});

test("the inventory route accepts only its guarded rebuild parameter", () => {
  assert.deepEqual(parseLicenseInventoryQuery(new URLSearchParams()), { refresh: false, since: null, view: "full" });
  assert.deepEqual(parseLicenseInventoryQuery(new URLSearchParams("refresh=1")), { refresh: true, since: null, view: "full" });
  assert.deepEqual(parseLicenseInventoryQuery(new URLSearchParams("view=head")), { refresh: false, since: null, view: "head" });
  assert.equal(parseLicenseInventoryQuery(new URLSearchParams("since=2026-09-24T17:01:58.197Z")).since, "2026-09-24T17:01:58.197Z");
  // Every other spelling is refused rather than read as the rebuild: a route that
  // spends the account-wide provider read is not something `refresh=true`,
  // `refresh=0`, a repeated parameter, or an unknown one gets to trigger.
  for (const query of ["refresh=true", "refresh=0", "refresh=", "refresh=1&refresh=1", "page=1", "q=x", "status=leased", "owner=other"]) {
    assert.throws(() => parseLicenseInventoryQuery(new URLSearchParams(query)), error => error.status === 400 && error.code === "LICENSE_DIRECTORY_QUERY_INVALID", query);
  }
});

test("a matching since returns no rows, and view=head returns the first chunk", async () => {
  const { directory } = directoryFor({ a: makeRows("a") }, []);
  const full = await directory.snapshot(ownerA, new URLSearchParams());
  assert.equal(full.delivery, "full");
  assert.equal(full.licenses.length, 5_005);
  const head = await directory.snapshot(ownerA, new URLSearchParams("view=head"));
  assert.equal(head.delivery, "prefix");
  assert.equal(head.licenses.length, 200);
  assert.equal(head.counts.all, 5_005);
  assert.equal(head.coverage.indexedCount, 5_005);
  const same = await directory.snapshot(ownerA, new URLSearchParams(`since=${encodeURIComponent(full.coverage.indexedAt)}`));
  assert.equal(same.delivery, "unchanged");
  assert.equal(same.licenses.length, 0);
  assert.equal(same.counts.all, 5_005);
  assert.equal(same.coverage.indexedAt, full.coverage.indexedAt);
});

test("the inventory snapshot answers the whole fleet at once, and the next read reuses it", async () => {
  const calls = [];
  const { directory } = directoryFor({ a: makeRows("a"), b: makeRows("b") }, calls);
  const first = await directory.snapshot(ownerA, new URLSearchParams());
  assert.equal(first.state, "ready");
  assert.equal(first.coverage.state, "complete");
  assert.equal(first.coverage.indexedCount, 5_005);
  assert.equal(first.coverage.providerTotal, 5_005);
  assert.equal(typeof first.coverage.indexedAt, "string");
  assert.equal("indexing" in first.coverage, false);
  // The whole account, not one page: every row the build indexed is in this one
  // answer, which is what lets the client stop re-reading the provider.
  assert.equal(first.licenses.length, 5_005);
  assert.equal(new Set(first.licenses.map(record => record.id)).size, 5_005);
  assert.ok(first.licenses.some(record => record.alias === "a-Serg-work"));
  assert.equal(first.groups.length, 250);
  assert.deepEqual(first.counts, { all: 5_005, reporting: 0, leased: 2_503, bound: 1_669, flagged: 52, transit: 0 });

  const readsAfterBuild = calls.length;
  const second = await directory.snapshot(ownerA, new URLSearchParams());
  assert.equal(second.licenses.length, 5_005);
  assert.equal(calls.length, readsAfterBuild);
});

test("an explicit refresh queues behind an account-wide build already in flight", async () => {
  const calls = [];
  const { directory } = directoryFor({ a: makeRows("a"), b: makeRows("b") }, calls);
  // Start the ordinary build and immediately ask for the explicit rebuild before
  // the first provider page can settle. The forced walk must wait for the normal
  // one rather than running in parallel, then still honor the explicit rebuild.
  const ordinary = directory.snapshot(ownerA, new URLSearchParams());
  const forced = directory.snapshot(ownerA, new URLSearchParams("refresh=1"));
  const [first, second] = await Promise.all([ordinary, forced]);
  assert.equal(first.coverage.state, "complete");
  assert.equal(second.coverage.state, "complete");
  assert.equal(first.licenses.length, 5_005);
  assert.equal(second.licenses.length, 5_005);
  assert.equal(calls.length, 2 * Math.ceil(5_005 / PROBE_PAGE_SIZE));
});

test("an inventory snapshot seeds membership rows while detailed metadata builds", async () => {
  const store = memoryStore();
  const datasets = { a: makeRows("a"), b: makeRows("b") };
  const first = directoryFor(datasets, [], { store, subrequestBudget: 14 });
  const seeded = await first.directory.snapshot(ownerA, new URLSearchParams());
  assert.equal(seeded.state, "ready");
  // The membership read is the fast first paint: every owned ID is visible and
  // searchable, while the detailed list projection is explicitly pending.
  assert.equal(seeded.licenses.length, 5_005);
  assert.equal(seeded.licenses[0].nodeId, undefined);
  assert.equal(seeded.coverage.detailsComplete, false);
  assert.deepEqual(seeded.coverage.indexing, { indexedCount: 0, providerTotal: 5_005 });
  assert.deepEqual(seeded.counts, { all: 5_005, reporting: 0, leased: 2_503, bound: 1_669, flagged: 0, transit: 0 });
  assert.equal(seeded.groups.length, 250);
  assert.equal(store.rows.get(keyOf(ownerA)).state.complete, true);
  assert.equal(store.rows.get(keyOf(ownerA)).state.pageSize, null);

  // The next poll answers with the identity rows and hands the replacement to the
  // boundary immediately. With the intentionally small budget the walk stops with
  // one detail page durable in the replacement's own slot.
  const progressHandoff = handoff();
  const progress = await first.directory.snapshot(ownerA, new URLSearchParams(), { background: progressHandoff.background });
  assert.equal(progress.licenses.length, 5_005);
  assert.equal(progress.coverage.detailsComplete, false);
  assert.deepEqual(progress.coverage.indexing, { indexedCount: 0, providerTotal: 5_005 });
  await progressHandoff.settle();
  assert.equal(store.rows.get(`${keyOf(ownerA)}:refresh`).records.length, 1_000);
  // A fresh isolate finishes the replacement from that prefix, and the snapshot
  // answers from the promoted detail rows once the walk it handed off lands.
  const secondHandoff = handoff();
  const second = directoryFor(datasets, [], { store });
  await second.directory.snapshot(ownerA, new URLSearchParams(), { background: secondHandoff.background });
  await secondHandoff.settle();
  const done = await second.directory.snapshot(ownerA, new URLSearchParams());
  assert.equal(done.state, "ready");
  assert.equal(done.coverage.state, "complete");
  assert.equal(done.coverage.detailsComplete, undefined);
  assert.equal(done.coverage.indexedCount, 5_005);
  assert.equal(done.licenses.length, 5_005);
  assert.equal(done.licenses.find(record => record.alias === "a-Serg-work").id, datasets.a[4_459].id);
});

test("an inventory seed replaces an unfinished detailed prefix instead of appending duplicate IDs", async () => {
  const store = memoryStore();
  const datasets = { a: makeRows("a"), b: makeRows("b") };
  const searchDirectory = directoryFor(datasets, [], { store, subrequestBudget: 14 }).directory;
  const building = await searchDirectory.search(ownerA, new URLSearchParams());
  assert.equal(building.coverage.state, "building");
  assert.equal(store.rows.get(keyOf(ownerA)).records.length, 1_000);

  const inventoryDirectory = directoryFor(datasets, [], { store, subrequestBudget: 14 }).directory;
  const seeded = await inventoryDirectory.snapshot(ownerA, new URLSearchParams());
  assert.equal(seeded.coverage.detailsComplete, false);
  assert.equal(seeded.licenses.length, 5_005);
  assert.equal(new Set(seeded.licenses.map(record => record.id)).size, 5_005);
  assert.equal(store.rows.get(keyOf(ownerA)).records.length, 5_005);
  assert.equal(store.rows.get(keyOf(ownerA)).state.pageSize, null);
});

test("refresh=1 rebuilds an inventory snapshot that is still inside its TTL", async () => {
  let clock = Date.parse("2026-09-15T00:00:00.000Z");
  const now = () => clock;
  const store = memoryStore();
  const datasets = { a: makeRows("a"), b: makeRows("b") };
  const built = await directoryFor(datasets, [], { store, now, ttlMs: 1_000 }).directory.snapshot(ownerA, new URLSearchParams());
  assert.equal(built.coverage.state, "complete");
  // The first durable response is the fast membership seed. Finish its detail
  // replacement before changing the provider so this test continues to exercise
  // the ordinary fresh-snapshot shortcut below.
  const seedHandoff = handoff();
  await directoryFor(datasets, [], { store, now, ttlMs: 1_000 }).directory.snapshot(ownerA, new URLSearchParams(), { background: seedHandoff.background });
  await seedHandoff.settle();
  const renamed = { ...datasets.a[4_459], alias: "a-renamed" };

  // The provider renames one license. Inside the TTL an ordinary read still
  // answers from the snapshot, and spends nothing: that is the whole point of a
  // cached catalog.
  clock += 500;
  datasets.a = datasets.a.map((row, index) => (index === 4_459 ? renamed : row));
  const calls = [];
  const warm = directoryFor(datasets, calls, { store, now, ttlMs: 1_000 });
  const served = await warm.directory.snapshot(ownerA, new URLSearchParams());
  assert.equal(served.licenses[4_459].alias, "a-Serg-work");
  assert.deepEqual(calls, []);

  // The explicit rebuild is the one read allowed to ignore the TTL, and it
  // replaces the stored rows rather than adding a second copy of the account.
  const forced = await warm.directory.snapshot(ownerA, new URLSearchParams({ refresh: "1" }));
  assert.equal(forced.coverage.state, "complete");
  assert.equal(forced.coverage.indexedCount, 5_005);
  assert.equal("indexing" in forced.coverage, false);
  assert.equal(forced.licenses[4_459].alias, "a-renamed");
  assert.ok(calls.length > 0);
  assert.equal(store.rows.get(keyOf(ownerA)).records.length, 5_005);
  assert.equal(store.rows.get(keyOf(ownerA)).state.complete, true);
  assert.equal(store.rows.get(keyOf(ownerA)).state.updatedAt, new Date(clock).toISOString());
  assert.equal(store.rows.has(`${keyOf(ownerA)}:refresh`), false);

  // The rebuilt snapshot is what the next ordinary read answers with.
  const after = await warm.directory.snapshot(ownerA, new URLSearchParams());
  assert.equal(after.licenses[4_459].alias, "a-renamed");
  assert.equal(after.coverage.indexedAt, new Date(clock).toISOString());
});

test("the inventory snapshot is account-scoped", async () => {
  const calls = [];
  const { directory } = directoryFor({ a: makeRows("a"), b: makeRows("b") }, calls);
  const a = await directory.snapshot(ownerA, new URLSearchParams());
  const b = await directory.snapshot(ownerB, new URLSearchParams());
  assert.equal(a.licenses.length, 5_005);
  assert.equal(b.licenses.length, 5_005);
  // No row and no group crosses accounts, and the second read rebuilt from the
  // second account's pages rather than serving the first account's index.
  assert.ok(a.licenses.every(record => record.alias.startsWith("a-")));
  assert.ok(b.licenses.every(record => record.alias.startsWith("b-")));
  assert.ok(a.groups.every(group => group.id.startsWith("subject-a")));
  assert.ok(b.groups.every(group => group.id.startsWith("subject-b")));
  assert.ok(calls.some(call => call.subjectId === ownerB.subjectId));
});

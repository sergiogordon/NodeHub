import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";
import { ProviderError } from "./provider-http.mjs";
import { getAuthenticatedReadContract } from "./read-contracts.mjs";
import { LICENSE_INDEX_MAX_RECORDS } from "./license-directory.mjs";
import {
  LICENSE_INVENTORY_BATCH_BASIS,
  LICENSE_INVENTORY_BATCH_FALLBACK_PAGE_SIZE,
  LICENSE_INVENTORY_BATCH_FIXTURE_PAGE_SIZE,
  LICENSE_INVENTORY_BATCH_KIND,
  LICENSE_INVENTORY_BATCH_MAX_ASOF_AGE_MS,
  LICENSE_INVENTORY_BATCH_MAX_ROWS,
  LICENSE_INVENTORY_BATCH_PROBE_PAGE_SIZES,
  fixtureLicenseInventoryBatch,
  parseLicenseInventoryBatchQuery,
  readLicenseInventoryBatch,
} from "./license-inventory-batch.mjs";

// Every batch emits one decision line. Capture it so the suite stays quiet and
// so the line itself can be asserted. The swap is installed per test rather than
// at module scope, so a throw cannot leave console.log replaced.
const batchLogs = [];
let consoleLog = null;
beforeEach(() => { batchLogs.length = 0; consoleLog = console.log; console.log = line => batchLogs.push(line); });
afterEach(() => { if (consoleLog !== null) console.log = consoleLog; consoleLog = null; });

const OBSERVED = Date.parse("2026-09-18T12:00:00.000Z");
const observedClock = () => OBSERVED;
const SCOPE = "subject:owner-a";
// The line names the decision and nothing account-specific. This is its whole
// key set, and the fixture's identifiers below are checked against it.
const LOG_KEYS = ["event", "identities", "offset", "pageSize", "providerTotal", "rows", "source", "state"];

// The projection the live route passes to the directory, reproduced here so the
// batch walk is exercised against the same row shape rather than a stand-in.
const projectLicense = (row, identity) => ({
  id: row.id,
  alias: row.alias ?? null,
  isBound: identity?.isBound ?? row.isBound ?? null,
  isLeased: identity?.isLeased ?? row.isLeased ?? null,
  flagged: row.flagged ?? null,
  attested: row.attested ?? null,
  nodeId: row.nodeId ?? null,
  deviceName: row.deviceName ?? null,
  isOnline: row.isOnline ?? null,
  uptime: row.uptime ?? null,
  chainId: row.chainId ?? null,
  inTransit: row.inTransit ?? null,
  leaseTo: row.leaseTo ?? null,
  validationLastSuccessAt: row.validationLastSuccessAt ?? null,
  attestationTier: row.attestationTier ?? null,
  flagReason: row.flagReason ?? null,
});

function makeRows(count = 5_005) {
  return Array.from({ length: count }, (_, index) => ({
    id: `0x${index.toString(16).padStart(40, "0")}`,
    alias: `node-${String(index).padStart(4, "0")}`,
    nodeId: `node-id-${index}`,
    deviceName: index % 2 ? "Pixel 8" : "Galaxy A10",
    isLeased: index % 2 === 0,
    isBound: index % 3 === 0,
    flagged: index % 97 === 0,
    totalCount: count,
  }));
}

// The same catalog as the captured provider returns it: the list page carries the
// identity and nothing about its assignment, which is the shape that makes the
// identity overlay matter.
function makeUnassignedRows(count) {
  return makeRows(count).map(({ isLeased, isBound, ...row }) => row);
}

/**
 * The provider's paged list, with the two behaviours the walk has to survive: a
 * page the provider refuses outright rather than clamping, and its own cap on a
 * page it does serve.
 */
function providerFor(rows, { cap = rows.length, refuse = [] } = {}) {
  const calls = [];
  const readPage = async (offset, take) => {
    calls.push({ offset, take });
    if (refuse.includes(take)) throw new ProviderError("UPSTREAM_PAGE_REFUSED", 400);
    return rows.slice(offset, offset + Math.min(take, cap)).map(row => ({ ...row, totalCount: rows.length }));
  };
  return { calls, readPage };
}

/**
 * Executes one walk the way the browser does: an opening request with no cursor,
 * then exactly the cursor the previous batch reported, until the walk reports
 * itself complete. The invariants the client relies on are asserted per batch, so
 * a failure names the broken rule rather than the merged row set.
 */
async function walk({ readPage, readIdentities = null, subjectScope = SCOPE, now = observedClock, maxRows } = {}) {
  const batches = [];
  let cursor = null;
  for (let guard = 0; guard <= 400; guard += 1) {
    const { data } = await readLicenseInventoryBatch({
      readPage,
      projectLicense,
      readIdentities,
      subjectScope,
      cursor,
      now,
      ...(maxRows === undefined ? {} : { maxRows }),
    });
    const coverage = data.coverage;
    assert.equal(data.kind, LICENSE_INVENTORY_BATCH_KIND);
    assert.equal(coverage.basis, LICENSE_INVENTORY_BATCH_BASIS);
    if (batches.length === 0) {
      assert.equal(coverage.offset, 0, "a walk always opens at the head of the account");
      assert.match(coverage.anchor, /^[a-f0-9]{64}$/);
    } else {
      const previous = batches.at(-1).coverage;
      assert.equal(coverage.anchor, previous.anchor, "the anchor changed mid-walk");
      assert.equal(coverage.fetchedAt, previous.fetchedAt, "the observation instant changed mid-walk");
      assert.equal(coverage.pageSize, previous.pageSize, "the page size changed mid-walk");
      assert.equal(coverage.providerTotal, previous.providerTotal, "the provider total changed mid-walk");
      assert.equal(coverage.offset, previous.nextOffset, "the walk did not resume where the last batch stopped");
    }
    assert.equal(coverage.indexedCount, coverage.offset + data.licenses.length, "a batch must name every row it covered");
    if (coverage.state === "building") {
      assert.equal(coverage.nextOffset, coverage.indexedCount);
      assert.ok(coverage.nextOffset > coverage.offset, "a building batch has to advance the walk");
    } else {
      assert.equal(coverage.nextOffset, null);
      assert.equal(coverage.indexedCount, coverage.providerTotal);
    }
    batches.push(data);
    if (coverage.state === "complete") return batches;
    cursor = parseLicenseInventoryBatchQuery(new URLSearchParams({
      offset: String(coverage.nextOffset),
      providerTotal: String(coverage.providerTotal),
      pageSize: String(coverage.pageSize),
      anchor: coverage.anchor,
      asOf: coverage.fetchedAt,
    }));
  }
  assert.fail("the walk did not complete");
}

test("the page sizes a walk may ask for are the ones the list contract admits", () => {
  const contract = getAuthenticatedReadContract("licenses.list");
  for (const size of [LICENSE_INVENTORY_BATCH_FALLBACK_PAGE_SIZE, ...LICENSE_INVENTORY_BATCH_PROBE_PAGE_SIZES]) {
    assert.deepEqual(JSON.parse(contract.buildRequest({ skip: 2 * size, take: size }).body), { role: "uno", page: 3, pageSize: size, enabled: true, skip: 2 * size, take: size });
  }
  assert.ok(LICENSE_INVENTORY_BATCH_PROBE_PAGE_SIZES.every(size => Number.isSafeInteger(size) && size > LICENSE_INVENTORY_BATCH_FALLBACK_PAGE_SIZE));
  assert.deepEqual([...LICENSE_INVENTORY_BATCH_PROBE_PAGE_SIZES].sort((left, right) => right - left), [...LICENSE_INVENTORY_BATCH_PROBE_PAGE_SIZES]);
  // One row ceiling and one fallback, shared with the directory's index, so the
  // two read paths cannot disagree about what an account may hold.
  assert.equal(LICENSE_INVENTORY_BATCH_MAX_ROWS, LICENSE_INDEX_MAX_RECORDS);
  assert.ok(LICENSE_INVENTORY_BATCH_MAX_ASOF_AGE_MS > 0);
});

test("the opening batch measures the provider's page size and every later batch reuses it", async () => {
  const rows = makeRows(5_005);
  const provider = providerFor(rows, { cap: 250, refuse: [1000, 500] });
  const batches = await walk({ readPage: provider.readPage });
  assert.equal(batches[0].coverage.pageSize, 250);
  assert.equal(batches[0].coverage.providerTotal, 5_005);
  // A 250-row page over 5,005 rows is 21 batches, and every one of them is the
  // size the first read measured rather than a mix of sizes.
  assert.equal(batches.length, Math.ceil(5_005 / 250));
  assert.deepEqual(provider.calls.slice(0, 3).map(call => call.take), [1000, 500, 250]);
  assert.deepEqual([...new Set(provider.calls.slice(2).map(call => call.take))], [250]);
  // The walk covers each row exactly once, in the provider's own order.
  const ids = [];
  const seen = new Set();
  for (const batch of batches) {
    for (const row of batch.licenses) {
      assert.equal(seen.has(row.id), false, "a row was read twice");
      seen.add(row.id);
      ids.push(row.id);
    }
  }
  assert.deepEqual(ids, rows.map(row => row.id));
});

test("a provider that refuses every larger candidate falls back to the captured page size", async () => {
  const rows = makeRows(505);
  const provider = providerFor(rows, { cap: 100, refuse: [1000, 500, 250] });
  const batches = await walk({ readPage: provider.readPage });
  assert.equal(batches[0].coverage.pageSize, 100);
  assert.equal(batches.length, Math.ceil(505 / 100));
  assert.deepEqual(provider.calls.slice(0, 4).map(call => call.take), [1000, 500, 250, 100]);
});

test("a provider refusing even the fallback surfaces its own failure", async () => {
  const provider = providerFor(makeRows(10), { refuse: [1000, 500, 250, 100] });
  await assert.rejects(walk({ readPage: provider.readPage }), { code: "UPSTREAM_PAGE_REFUSED", status: 400 });
});

test("a short page inside the account fails closed instead of publishing a smaller one", async () => {
  const rows = makeRows(240);
  const readPage = async (offset, take) => {
    const size = Math.min(take, offset === 60 ? 30 : 60);
    return rows.slice(offset, offset + size).map(row => ({ ...row, totalCount: 240 }));
  };
  await assert.rejects(walk({ readPage }), { code: "LICENSE_INVENTORY_PAGINATION_INVALID", status: 502 });
});

test("a page naming a different account size is drift, not a smaller account", async () => {
  const rows = makeRows(240);
  const readPage = async (offset, take) => {
    const size = Math.min(take, 60);
    const total = offset === 60 ? 300 : 240;
    return rows.slice(offset, offset + size).map(row => ({ ...row, totalCount: total }));
  };
  await assert.rejects(walk({ readPage }), { code: "LICENSE_INVENTORY_DRIFT", status: 409 });
});

test("the completing batch re-reads the head and refuses an account that moved under the walk", async () => {
  const rows = makeRows(240);
  let headReads = 0;
  const readPage = async (offset, take) => {
    if (offset === 0) {
      headReads += 1;
      // The second read of the head is the one the completing batch makes, so the
      // account changes between the walk's anchor and its own completion claim.
      if (headReads === 2) rows[0] = { ...rows[0], alias: "moved-under-the-walk" };
    }
    return rows.slice(offset, offset + Math.min(take, 60)).map(row => ({ ...row, totalCount: rows.length }));
  };
  await assert.rejects(walk({ readPage }), { code: "LICENSE_INVENTORY_DRIFT", status: 409 });
  // The head is read exactly twice: once to anchor the walk, and once by the
  // completing batch that would otherwise have claimed the account stood still.
  assert.equal(headReads, 2);
});

test("a cursor this walk did not mint is refused before any provider read", async () => {
  const provider = providerFor(makeRows(10), { cap: 2 });
  const anchor = "a".repeat(64);
  const cursor = (overrides = {}) => new URLSearchParams({ offset: "0", providerTotal: "10", pageSize: "2", anchor, asOf: new Date(OBSERVED).toISOString(), ...overrides });
  const refusals = [
    [cursor({ offset: "1" }), "LICENSE_INVENTORY_CURSOR_INVALID"],
    [cursor({ anchor: "not-a-digest" }), "LICENSE_INVENTORY_CURSOR_INVALID"],
    [cursor({ asOf: "yesterday" }), "LICENSE_INVENTORY_CURSOR_INVALID"],
    [cursor({ offset: "10" }), "LICENSE_INVENTORY_CURSOR_INVALID"],
    [cursor({ offset: "2", providerTotal: "2" }), "LICENSE_INVENTORY_CURSOR_INVALID"],
    [cursor({ page: "1" }), "READ_QUERY_NOT_ALLOWED"],
  ];
  for (const [params, code] of refusals) assert.throws(() => parseLicenseInventoryBatchQuery(params), { code });
  assert.equal(provider.calls.length, 0);
  assert.equal(parseLicenseInventoryBatchQuery(cursor({ offset: "2" })).mode, "cursor");
  assert.equal(parseLicenseInventoryBatchQuery(new URLSearchParams()).mode, "initial");

  // One walk's instant is not another's: a stale or future cursor is refused
  // rather than merged into the walk it claims to continue.
  const stale = parseLicenseInventoryBatchQuery(cursor({ offset: "2", asOf: new Date(OBSERVED - LICENSE_INVENTORY_BATCH_MAX_ASOF_AGE_MS - 1_000).toISOString() }));
  await assert.rejects(
    readLicenseInventoryBatch({ readPage: provider.readPage, projectLicense, subjectScope: SCOPE, cursor: stale, now: observedClock }),
    { code: "LICENSE_INVENTORY_ASOF_STALE", status: 409 },
  );
  const future = parseLicenseInventoryBatchQuery(cursor({ offset: "2", asOf: new Date(OBSERVED + 60_000).toISOString() }));
  await assert.rejects(
    readLicenseInventoryBatch({ readPage: provider.readPage, projectLicense, subjectScope: SCOPE, cursor: future, now: observedClock }),
    { code: "LICENSE_INVENTORY_ASOF_FUTURE", status: 409 },
  );
  assert.equal(provider.calls.length, 0);
});

test("a walk refuses to start when the provider does not report its own total", async () => {
  const rows = makeRows(20).map(({ totalCount, ...row }) => row);
  // The provider serves the rows but never says how many the account holds, so
  // there is no number a completion claim could be checked against.
  const untotalled = async (offset, take) => rows.slice(offset, offset + take);
  await assert.rejects(walk({ readPage: untotalled }), { code: "LICENSE_INVENTORY_TOTAL_UNAVAILABLE", status: 502 });
  // A page that stops reporting the count mid-walk is the same refusal: without
  // it there is no number the completion claim could be checked against.
  const halved = makeRows(20);
  const readPage = async (offset, take) => halved
    .slice(offset, offset + Math.min(take, 5))
    .map(row => (offset === 5 ? { ...row, totalCount: "not-a-number" } : { ...row, totalCount: 20 }));
  await assert.rejects(walk({ readPage }), { code: "LICENSE_INVENTORY_TOTAL_UNAVAILABLE", status: 502 });
});

test("an account past the row ceiling is refused rather than walked", async () => {
  const provider = providerFor(makeRows(240), { cap: 60 });
  await assert.rejects(walk({ readPage: provider.readPage, maxRows: 100 }), { code: "LICENSE_INVENTORY_TOO_LARGE", status: 503 });
});

test("the identity overlay is published once, with the head, and never folded into the rows", async () => {
  const rows = makeUnassignedRows(240);
  const provider = providerFor(rows, { cap: 60 });
  const identities = rows.map((row, index) => ({ id: row.id, isBound: index % 3 === 0, isLeased: index % 2 === 0 }));
  const batches = await walk({ readPage: provider.readPage, readIdentities: async () => identities });
  assert.equal(batches.length, 4);
  // The list page carries no assignment, so the server's own rows keep saying so.
  assert.equal(batches[0].licenses[0].isLeased, null);
  assert.equal(batches[0].licenses[0].isBound, null);
  // The overlay is the walk's, published beside the head the client applies it to.
  assert.equal(batches[0].identities.length, 240);
  assert.deepEqual(batches[0].identities[0], { id: rows[0].id, isBound: true, isLeased: true });
  assert.deepEqual(batches[0].identities[1], { id: rows[1].id, isBound: false, isLeased: false });
  for (const batch of batches.slice(1)) assert.equal(batch.identities, null);

  // A reading the provider refuses is named instead of being folded into the
  // rows: the walk still answers, with the list page's own silence intact.
  const degraded = await walk({ readPage: provider.readPage, readIdentities: async () => [{ id: 7 }] });
  assert.equal(degraded[0].identities, null);
  assert.equal(degraded[0].identitiesError, "LICENSE_INVENTORY_IDENTITIES_INVALID");
  assert.equal(degraded[0].licenses[0].isLeased, null);
  assert.equal(degraded.length, 4);

  // A lost session is not a missing decoration, so it is rethrown rather than
  // degraded, and the walk with no overlay at all is still a complete walk.
  await assert.rejects(
    walk({ readPage: provider.readPage, readIdentities: async () => { throw new ProviderError("SESSION_REQUIRED", 401); } }),
    { status: 401 },
  );
  const plain = await walk({ readPage: provider.readPage });
  assert.equal(plain[0].identities, null);
  assert.equal(plain[0].identitiesError, undefined);
  assert.equal(plain.length, 4);
});

test("a projection that disagrees with the row it came from is refused", async () => {
  const provider = providerFor(makeRows(60), { cap: 60 });
  await assert.rejects(
    readLicenseInventoryBatch({ readPage: provider.readPage, projectLicense: () => ({ id: "a-different-license" }), subjectScope: SCOPE, now: observedClock }),
    { code: "LICENSE_INVENTORY_PROJECTION_INVALID", status: 502 },
  );
});

test("the batch line names the decision and nothing account-specific", async () => {
  const rows = makeRows(120);
  await walk({ readPage: providerFor(rows, { cap: 60 }).readPage, readIdentities: async () => rows.map(row => ({ id: row.id, isBound: true, isLeased: false })) });
  assert.ok(batchLogs.length >= 2);
  for (const line of batchLogs) {
    assert.deepEqual(Object.keys(JSON.parse(line)).sort(), LOG_KEYS);
    assert.equal(/0x|node-|subject-|wallet/i.test(line), false);
  }
});

test("the fixture walks the same protocol at its own small page", async () => {
  const rows = makeRows(5);
  const walkFixture = (params) => fixtureLicenseInventoryBatch({ params, rows, projectLicense, now: OBSERVED });
  const first = await walkFixture(new URLSearchParams());
  assert.equal(first.coverage.pageSize, LICENSE_INVENTORY_BATCH_FIXTURE_PAGE_SIZE);
  assert.equal(first.coverage.providerTotal, 5);
  assert.equal(first.coverage.state, "building");
  assert.equal(first.coverage.nextOffset, LICENSE_INVENTORY_BATCH_FIXTURE_PAGE_SIZE);
  const collected = [...first.licenses];
  let coverage = first.coverage;
  for (let guard = 0; guard <= 10 && coverage.state === "building"; guard += 1) {
    const next = await walkFixture(new URLSearchParams({
      offset: String(coverage.nextOffset),
      providerTotal: String(coverage.providerTotal),
      pageSize: String(coverage.pageSize),
      anchor: coverage.anchor,
      asOf: coverage.fetchedAt,
    }));
    collected.push(...next.licenses);
    coverage = next.coverage;
  }
  assert.equal(coverage.state, "complete");
  assert.equal(collected.length, 5);
  assert.deepEqual(collected.map(row => row.id), rows.map(row => row.id));
  // A fixture cursor is the live cursor: the same parser refuses the same shapes.
  assert.throws(() => parseLicenseInventoryBatchQuery(new URLSearchParams({ offset: "1" })), { code: "READ_QUERY_NOT_ALLOWED" });
});

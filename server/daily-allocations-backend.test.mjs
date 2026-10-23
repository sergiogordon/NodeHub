import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";
import { createBffServer } from "./bff.mjs";
import { createLiveData } from "./live-data.mjs";
import { AUTHENTICATED_READ_CONTRACTS } from "./read-contracts.mjs";
import { APP_READ_ROUTES } from "./route-registry.mjs";
import { parseReadQuery } from "./read-query.mjs";
import {
  DAILY_ALLOCATIONS_BATCH_KIND,
  DAILY_ALLOCATIONS_FIXTURE_PAGE_SIZE,
  DAILY_ALLOCATIONS_MAX_BATCH_READS,
  DAILY_ALLOCATIONS_ROUTE,
  aggregateDailyAllocations,
  completedAtUtcDay,
  fixtureDailyAllocationBatch,
  fixtureDailyAllocations,
  parseDailyAllocationsQuery,
  parseInstant,
  readDailyAllocationBatch,
} from "./daily-allocations.mjs";

// Every scan emits one page-decision line. Capture it so the suite stays quiet
// and so the line itself can be asserted. The swap is installed per test rather
// than at module scope, so a throw cannot leave console.log replaced.
const scanLogs = [];
let consoleLog = null;
beforeEach(() => { scanLogs.length = 0; consoleLog = console.log; console.log = line => scanLogs.push(line); });
afterEach(() => { if (consoleLog !== null) console.log = consoleLog; consoleLog = null; });

const OBSERVED = Date.parse("2026-09-16T12:00:00.000Z");
const observedClock = () => OBSERVED;
const allocation = (overrides = {}) => ({
  id: "allocation-1",
  userId: "user-a",
  type: "node_reward",
  licenseId: "license-1",
  amountMicros: 1000,
  createdAt: "2026-09-15T09:00:00.000Z",
  completedAt: "2026-09-15T09:30:00.000Z",
  ...overrides,
});
const scanPages = rows => async (offset, take) => rows.slice(offset, offset + take);

/**
 * Executes one walk the way the browser does: an opening request with no query
 * string, then exactly the cursor each batch reported, until the walk reports
 * itself complete. The invariants the client relies on are asserted per batch,
 * so a failure names the broken rule rather than the merged total.
 */
async function walkBatches(loadBatch) {
  const pages = [];
  let query = null;
  for (let guard = 0; guard <= 600; guard += 1) {
    const { data } = await loadBatch(query);
    const coverage = data.coverage;
    assert.equal(data.kind, DAILY_ALLOCATIONS_BATCH_KIND);
    assert.equal(coverage.basis, "completedAt-utc-day");
    if (pages.length === 0) {
      assert.equal(coverage.offset, 0, "a walk always opens at the head of the scan");
      assert.match(coverage.anchor, /^[a-f0-9]{64}$/);
    } else {
      const previous = pages.at(-1).coverage;
      assert.equal(coverage.anchor, previous.anchor, "the anchor changed mid-walk");
      assert.equal(coverage.fetchedAt, previous.fetchedAt, "the observation instant changed mid-walk");
      assert.equal(coverage.pageSize, previous.pageSize, "the page size changed mid-walk");
      assert.equal(coverage.offset, previous.nextOffset, "the walk did not resume where the last batch stopped");
    }
    if (coverage.state === "building") {
      assert.equal(data.allocationIds.length, coverage.nextOffset - coverage.offset, "a batch must name every row it covered");
      assert.equal(coverage.allocationCount, coverage.offset + data.allocationIds.length);
      assert.equal(coverage.nextOffset, coverage.allocationCount);
      assert.ok(coverage.nextOffset > coverage.offset, "a building batch has to advance the walk");
    } else {
      assert.equal(coverage.nextOffset, null);
    }
    pages.push(data);
    if (coverage.state === "complete") return pages;
    query = new URLSearchParams({
      offset: String(coverage.nextOffset),
      anchor: coverage.anchor,
      asOf: coverage.fetchedAt,
      pageSize: String(coverage.pageSize),
    });
  }
  throw new Error("DAILY_ALLOCATIONS_WALK_DID_NOT_TERMINATE");
}

/**
 * The client's own merge: allocation ids are global across the walk, amounts
 * are summed as integers, and a license counts once per UTC day however many
 * batches it earned in.
 */
function mergeBatchPages(pages) {
  const totals = new Map();
  const ids = new Set();
  let rows = 0;
  for (const page of pages) {
    for (const id of page.allocationIds) {
      assert.equal(ids.has(id), false, `allocation ${id} was reported by two batches`);
      ids.add(id);
    }
    rows += page.allocationIds.length;
    for (const day of page.daily) {
      const bucket = totals.get(day.date) ?? { total: 0n, unlocked: 0n, pending: 0n, licenses: new Set() };
      bucket.total += BigInt(day.totalMicros);
      bucket.unlocked += BigInt(day.unlockedMicros);
      bucket.pending += BigInt(day.pendingMicros);
      for (const id of day.licenseIds) bucket.licenses.add(id);
      totals.set(day.date, bucket);
    }
  }
  return {
    rows,
    daily: [...totals].sort(([left], [right]) => left.localeCompare(right)).map(([date, bucket]) => ({
      date,
      totalMicros: bucket.total.toString(),
      unlockedMicros: bucket.unlocked.toString(),
      pendingMicros: bucket.pending.toString(),
      licenseCount: bucket.licenses.size,
    })),
  };
}

test("a timestamp is read as an absolute instant, never as a sliced string", () => {
  // An offset is converted to the UTC day rather than sliced off the front.
  assert.equal(completedAtUtcDay("2026-09-10T23:30:00-05:00"), "2026-09-11");
  assert.equal(completedAtUtcDay("2026-09-11T04:30:00+00:00"), "2026-09-11");
  assert.equal(completedAtUtcDay("2026-09-10T12:00:00.000Z"), "2026-09-10");
  assert.equal(completedAtUtcDay("2026-09-10T12:00Z"), "2026-09-10");
  assert.equal(completedAtUtcDay("2026-09-10"), "2026-09-10");
  // A date-time with no offset would be read in the runtime's own zone, so the
  // same row would land on a different day in a different place.
  assert.equal(parseInstant("2026-09-10T12:00:00"), null);
  assert.equal(parseInstant("2026-09-10 12:00:00Z"), null);
  // A date that does not exist is refused rather than rolled into March.
  assert.equal(parseInstant("2026-02-30"), null);
  assert.equal(parseInstant("2026-02-30T10:00:00Z"), null);
  assert.equal(completedAtUtcDay("not-a-timestamp"), null);
  assert.equal(completedAtUtcDay(undefined), null);
});

test("the scan walks to an explicit empty page and never treats a short page as the end", async () => {
  const rows = Array.from({ length: 1200 }, (_, index) => allocation({ id: `allocation-${index}`, licenseId: `license-${index % 7}` }));
  const reads = [];
  const readPage = async (offset, take) => { reads.push({ offset, take }); return rows.slice(offset, offset + take); };

  const result = await aggregateDailyAllocations({ readPage, now: observedClock, log: () => {} });
  assert.equal(result.data.coverage.allocationCount, 1200);
  assert.equal(result.data.coverage.state, "complete");
  assert.equal(result.data.coverage.firstDate, "2026-09-15");
  assert.equal(result.data.coverage.lastDate, "2026-09-16");
  assert.deepEqual(result.data.daily, [
    { date: "2026-09-15", totalMicros: "1200000", unlockedMicros: "1200000", pendingMicros: "0", licenseCount: 7 },
  ]);
  // The probe asks for the scan's own size, every later read keeps it, and the
  // final short page is confirmed with one more read instead of ending there.
  assert.deepEqual([...new Set(reads.map(read => read.take))], [500]);
  assert.deepEqual(reads.filter(read => read.offset === 1200), [{ offset: 1200, take: 500 }]);
  // The head is re-read once at the end to detect a moving account.
  assert.deepEqual(reads.filter(read => read.offset === 0), [{ offset: 0, take: 500 }, { offset: 0, take: 500 }]);
});

test("a provider that caps the first page below the probe keeps one size for the whole scan", async () => {
  const rows = Array.from({ length: 250 }, (_, index) => allocation({ id: `capped-${index}` }));
  const reads = [];
  const readPage = async (offset, take) => { reads.push(take); return rows.slice(offset, offset + Math.min(take, 100)); };

  const result = await aggregateDailyAllocations({ readPage, now: observedClock, log: () => {} });
  assert.equal(result.data.coverage.allocationCount, 250);
  // The probe and the head recheck keep the scan's own probe size, and every
  // page between them is served at the cap this provider actually honors.
  assert.deepEqual(reads, [500, 100, 100, 100, 100, 100, 500]);
  assert.equal(result.data.daily[0].totalMicros, "250000");
});

test("a cap that changes mid-account is a hole and fails closed", async () => {
  const rows = Array.from({ length: 2000 }, (_, index) => allocation({ id: `hole-${index}` }));
  const readPage = async (offset, take) => rows.slice(offset, offset + (offset >= 1000 ? Math.min(take, 100) : take));
  await assert.rejects(
    aggregateDailyAllocations({ readPage, now: observedClock, log: () => {} }),
    { code: "DAILY_ALLOCATIONS_PAGINATION_INVALID", status: 502 },
  );
});

test("a repeated allocation id is a duplicate, and the same id with new values is a conflict", async () => {
  const first = allocation({ id: "dup-1" });
  await assert.rejects(
    aggregateDailyAllocations({ readPage: scanPages([first, { ...first }]), now: observedClock, log: () => {} }),
    { code: "DAILY_ALLOCATIONS_DUPLICATE", status: 502 },
  );
  await assert.rejects(
    aggregateDailyAllocations({ readPage: scanPages([first, { ...first, amountMicros: 5000 }]), now: observedClock, log: () => {} }),
    { code: "DAILY_ALLOCATIONS_CONFLICT", status: 502 },
  );
});

test("a day counts each earning license once and sums every amount on its UTC day", async () => {
  const rows = [
    allocation({ id: "day-a", licenseId: "license-1", amountMicros: 1000, completedAt: "2026-09-10T23:30:00-05:00" }),
    allocation({ id: "day-b", licenseId: "license-1", amountMicros: 500, completedAt: "2026-09-11T01:00:00.000Z" }),
    allocation({ id: "day-c", licenseId: "license-2", amountMicros: -300, completedAt: "2026-09-11T02:00:00.000Z" }),
    allocation({ id: "day-d", licenseId: "license-3", amountMicros: 0, completedAt: "2026-09-11T03:00:00.000Z" }),
  ];
  const result = await aggregateDailyAllocations({ readPage: scanPages(rows), now: observedClock, log: () => {} });
  assert.deepEqual(result.data.daily, [
    { date: "2026-09-11", totalMicros: "1200", unlockedMicros: "1200", pendingMicros: "0", licenseCount: 1 },
  ]);
  assert.equal(result.data.coverage.allocationCount, 4);
});

test("pending is a future availableAt and everything else is unlocked", async () => {
  const rows = [
    allocation({ id: "unlock-a", amountMicros: 400, availableAt: "2026-09-20T00:00:00.000Z" }),
    allocation({ id: "unlock-b", amountMicros: 250, availableAt: "2026-09-15T00:00:00.000Z" }),
    allocation({ id: "unlock-c", amountMicros: 90, availableAt: null }),
    allocation({ id: "unlock-d", amountMicros: 60 }),
  ];
  const result = await aggregateDailyAllocations({ readPage: scanPages(rows), now: observedClock, log: () => {} });
  const [day] = result.data.daily;
  assert.deepEqual(day, { date: "2026-09-15", totalMicros: "800", unlockedMicros: "400", pendingMicros: "400", licenseCount: 1 });
  assert.equal(BigInt(day.unlockedMicros) + BigInt(day.pendingMicros), BigInt(day.totalMicros));
  assert.equal(result.nextUnlockAt, "2026-09-20T00:00:00.000Z");
});

test("an unreadable or zone-less unlock time fails closed instead of settling", async () => {
  for (const [label, availableAt] of [["unparsable", "not-a-timestamp"], ["zone-less", "2026-09-20T00:00:00"], ["non-string", 1735689600000], ["impossible", "2026-02-30T00:00:00Z"]]) {
    await assert.rejects(
      aggregateDailyAllocations({ readPage: scanPages([allocation({ id: `bad-unlock-${label}`, availableAt })]), now: observedClock, log: () => {} }),
      { code: "DAILY_ALLOCATIONS_UNLOCK_UNAVAILABLE", status: 502 },
    );
  }
});

test("money with no readable day fails closed and is never attributed to createdAt", async () => {
  await assert.rejects(
    aggregateDailyAllocations({ readPage: scanPages([allocation({ id: "undated", completedAt: undefined })]), now: observedClock, log: () => {} }),
    { code: "DAILY_ALLOCATIONS_DATE_UNAVAILABLE", status: 502 },
  );
  await assert.rejects(
    aggregateDailyAllocations({ readPage: scanPages([allocation({ id: "rolled", completedAt: "2026-02-30T00:00:00Z" })]), now: observedClock, log: () => {} }),
    { code: "DAILY_ALLOCATIONS_DATE_UNAVAILABLE", status: 502 },
  );
  // A row that carries no money cannot change a day, so it is dropped and the
  // createdAt day it was never given does not appear.
  const result = await aggregateDailyAllocations({
    readPage: scanPages([allocation({ id: "zero-undated", amountMicros: 0, completedAt: null, createdAt: "2026-09-02T00:00:00.000Z" })]),
    now: observedClock,
    log: () => {},
  });
  assert.deepEqual(result.data.daily, []);
  assert.equal(result.data.coverage.allocationCount, 1);
});

test("a future day or a positive amount with no license identity fails closed", async () => {
  await assert.rejects(
    aggregateDailyAllocations({ readPage: scanPages([allocation({ id: "future", completedAt: "2026-09-17T00:00:00.000Z" })]), now: observedClock, log: () => {} }),
    { code: "DAILY_ALLOCATIONS_DATE_FUTURE", status: 502 },
  );
  await assert.rejects(
    aggregateDailyAllocations({ readPage: scanPages([allocation({ id: "nameless", licenseId: undefined })]), now: observedClock, log: () => {} }),
    { code: "DAILY_ALLOCATIONS_IDENTITY_UNAVAILABLE", status: 502 },
  );
  // A missing row id is an identity NodeHub cannot deduplicate, so it fails too.
  await assert.rejects(
    aggregateDailyAllocations({ readPage: scanPages([allocation({ id: "" })]), now: observedClock, log: () => {} }),
    { code: "DAILY_ALLOCATIONS_IDENTITY_UNAVAILABLE", status: 502 },
  );
});

test("coverage ends on the observation's UTC day and an empty account is a zero day", async () => {
  const result = await aggregateDailyAllocations({ readPage: scanPages([allocation({ id: "old", completedAt: "2026-09-14T05:00:00.000Z" })]), now: observedClock, log: () => {} });
  assert.equal(result.data.coverage.firstDate, "2026-09-14");
  assert.equal(result.data.coverage.lastDate, "2026-09-16");
  assert.equal(result.data.coverage.fetchedAt, "2026-09-16T12:00:00.000Z");
  assert.deepEqual(result.data.daily.map(day => day.date), ["2026-09-14"]);

  const empty = await aggregateDailyAllocations({ readPage: scanPages([]), now: observedClock, log: () => {} });
  assert.deepEqual(empty.data.daily, []);
  assert.deepEqual(empty.data.coverage, {
    state: "complete",
    basis: "completedAt-utc-day",
    fetchedAt: "2026-09-16T12:00:00.000Z",
    firstDate: "2026-09-16",
    lastDate: "2026-09-16",
    allocationCount: 0,
  });
});

test("the head page is re-read for drift, including when the first read was empty", async () => {
  const stable = [allocation({ id: "head-a" }), allocation({ id: "head-b" })];
  let reads = 0;
  const drifting = async (offset, take) => {
    if (offset > 0) return [];
    reads += 1;
    return (reads === 1 ? stable : [allocation({ id: "head-new" }), ...stable]).slice(offset, offset + take);
  };
  await assert.rejects(aggregateDailyAllocations({ readPage: drifting, now: observedClock, log: () => {} }), { code: "DAILY_ALLOCATIONS_DRIFT", status: 502 });

  let emptyReads = 0;
  const filledLater = async (offset, take) => {
    emptyReads += 1;
    return (emptyReads === 1 ? [] : [allocation({ id: "late" })]).slice(offset, offset + take);
  };
  await assert.rejects(aggregateDailyAllocations({ readPage: filledLater, now: observedClock, log: () => {} }), { code: "DAILY_ALLOCATIONS_DRIFT", status: 502 });
});

test("row, request, and time budgets are bounded and reported as named failures", async () => {
  const many = Array.from({ length: 2000 }, (_, index) => allocation({ id: `bound-${index}` }));
  await assert.rejects(
    aggregateDailyAllocations({ readPage: scanPages(many), now: observedClock, maxAllocations: 5, log: () => {} }),
    { code: "DAILY_ALLOCATIONS_SCAN_TOO_LARGE", status: 502 },
  );
  await assert.rejects(
    aggregateDailyAllocations({ readPage: scanPages(many), now: observedClock, maxRequests: 2, log: () => {} }),
    { code: "DAILY_ALLOCATIONS_SCAN_TOO_LARGE", status: 502 },
  );
  // A provider that is already slow is refused before the read it would make.
  const before = [OBSERVED, OBSERVED + 200000];
  let beforeIndex = 0;
  await assert.rejects(
    aggregateDailyAllocations({ readPage: scanPages(many), now: () => before[Math.min(beforeIndex++, before.length - 1)], maxDurationMs: 1000, log: () => {} }),
    { code: "DAILY_ALLOCATIONS_SCAN_TIMEOUT", status: 504 },
  );
  // A read that pushes the scan past its window is refused after it resolves.
  const after = [OBSERVED, OBSERVED, OBSERVED + 200000];
  let afterIndex = 0;
  await assert.rejects(
    aggregateDailyAllocations({ readPage: scanPages(many), now: () => after[Math.min(afterIndex++, after.length - 1)], maxDurationMs: 1000, log: () => {} }),
    { code: "DAILY_ALLOCATIONS_SCAN_TIMEOUT", status: 504 },
  );
});

test("a six-figure history is walked past the public pagination ceiling", async () => {
  const total = 120000;
  const readPage = async (offset, take) => {
    const rows = [];
    for (let index = offset; index < Math.min(offset + take, total); index += 1) rows.push(allocation({ id: `bulk-${index}`, licenseId: `license-${index % 3}` }));
    return rows;
  };
  const result = await aggregateDailyAllocations({ readPage, now: observedClock, log: () => {} });
  assert.equal(result.data.coverage.allocationCount, total);
  assert.deepEqual(result.data.daily, [
    { date: "2026-09-15", totalMicros: String(total * 1000), unlockedMicros: String(total * 1000), pendingMicros: "0", licenseCount: 3 },
  ]);
});

test("one page-decision line is logged per scan and names no account values", async () => {
  await aggregateDailyAllocations({ readPage: scanPages([allocation({ id: "logged" })]), now: observedClock });
  assert.equal(scanLogs.length, 1);
  assert.deepEqual(JSON.parse(scanLogs[0]), { event: "daily_allocation_scan_pages", source: "rewards.allocations", pageSize: 1, allocationCount: 1 });
  assert.equal(scanLogs[0].includes("license-1"), false);
});

test("the cursor is either absent or exactly its own four fields", () => {
  const anchor = "a".repeat(64);
  const asOf = "2026-09-16T12:00:00.000Z";
  assert.deepEqual(parseDailyAllocationsQuery(new URLSearchParams()), { mode: "initial" });
  assert.deepEqual(parseDailyAllocationsQuery(new URLSearchParams(`offset=500&anchor=${anchor}&asOf=${asOf}&pageSize=500`)), {
    mode: "cursor",
    offset: 500,
    anchor,
    asOf,
    pageSize: 500,
  });
  // Anything that is not part of the walk's cursor shape is refused before a
  // provider read happens, including a partial cursor and a repeated field.
  for (const query of [
    "page=2",
    `offset=0&anchor=${anchor}&asOf=${asOf}&pageSize=500&extra=1`,
    `offset=0&anchor=${anchor}&asOf=${asOf}`,
    `offset=0&anchor=${anchor}&asOf=${asOf}&pageSize=500&offset=500`,
  ]) {
    assert.throws(() => parseDailyAllocationsQuery(new URLSearchParams(query)), { code: "READ_QUERY_NOT_ALLOWED", status: 400 }, query);
  }
  // A well-shaped cursor with an unusable value is its own fault, and every one
  // of them is refused rather than clamped.
  for (const query of [
    `offset=-1&anchor=${anchor}&asOf=${asOf}&pageSize=500`,
    `offset=0&anchor=${anchor.slice(0, 8)}&asOf=${asOf}&pageSize=500`,
    `offset=0&anchor=${anchor.toUpperCase()}&asOf=${asOf}&pageSize=500`,
    `offset=0&anchor=${anchor}&asOf=2026-09-16T12:00:00&pageSize=500`,
    `offset=0&anchor=${anchor}&asOf=not-a-timestamp&pageSize=500`,
    `offset=0&anchor=${anchor}&asOf=${asOf}&pageSize=0`,
    `offset=0&anchor=${anchor}&asOf=${asOf}&pageSize=501`,
    `offset=200001&anchor=${anchor}&asOf=${asOf}&pageSize=500`,
  ]) {
    assert.throws(() => parseDailyAllocationsQuery(new URLSearchParams(query)), { code: "DAILY_ALLOCATIONS_CURSOR_INVALID", status: 400 }, query);
  }
});

test("one batch stays inside its page, read, and row budgets", async () => {
  const rows = Array.from({ length: 4000 }, (_, index) => allocation({ id: `budget-${index}` }));
  const reads = [];
  const readPage = async (offset, take) => { reads.push({ offset, take }); return rows.slice(offset, offset + take); };
  const { data } = await readDailyAllocationBatch({ readPage, subjectScope: "subject-a", now: observedClock, log: () => {} });

  assert.equal(data.coverage.state, "building");
  assert.equal(data.coverage.pageSize, 500);
  assert.equal(data.coverage.offset, 0);
  assert.equal(data.allocationIds.length, 4000);
  assert.equal(data.coverage.nextOffset, 4000);
  assert.equal(data.coverage.allocationCount, 4000);
  // Eight row pages plus the head read once more to prove the account held
  // still. The opening page is the head, so it is not read twice.
  assert.equal(reads.length, 9);
  assert.ok(reads.length <= DAILY_ALLOCATIONS_MAX_BATCH_READS);
  assert.deepEqual(reads.map(read => read.offset), [0, 500, 1000, 1500, 2000, 2500, 3000, 3500, 0]);

  // The read budget is a hard ceiling, not a hint.
  await assert.rejects(
    readDailyAllocationBatch({ readPage, subjectScope: "subject-a", now: observedClock, log: () => {}, maxReads: 2 }),
    { code: "DAILY_ALLOCATIONS_SCAN_TOO_LARGE", status: 502 },
  );
  // A walk that would read past its row ceiling fails closed instead of
  // publishing a window that stops short of the account.
  await assert.rejects(
    readDailyAllocationBatch({ readPage, subjectScope: "subject-a", now: observedClock, log: () => {}, maxAllocations: 2000 }),
    { code: "DAILY_ALLOCATIONS_SCAN_TOO_LARGE", status: 502 },
  );
  // The row ceiling is inclusive: an account of exactly that size completes.
  const exact = await readDailyAllocationBatch({ readPage, subjectScope: "subject-a", now: observedClock, log: () => {}, maxAllocations: 4000 });
  assert.equal(exact.data.coverage.state, "building");
  const done = await readDailyAllocationBatch({
    readPage: async (offset, take) => (offset >= 4000 ? [] : rows.slice(offset, offset + take)),
    subjectScope: "subject-a",
    now: observedClock,
    log: () => {},
    cursor: { mode: "cursor", offset: 4000, anchor: exact.data.coverage.anchor, asOf: exact.data.coverage.fetchedAt, pageSize: exact.data.coverage.pageSize },
  });
  assert.equal(done.data.coverage.state, "complete");
  assert.equal(done.data.coverage.allocationCount, 4000);
});

test("a six-figure account stays inside one request's read budget the whole way", async () => {
  const total = 100000;
  const readPage = generatedAccount({ total, subjectId: "user-a", days: ["2026-09-15", "2026-09-16"] });
  let requestReads = 0;
  let busiestRequest = 0;
  const loadBatch = async query => {
    requestReads = 0;
    const { data } = await readDailyAllocationBatch({
      readPage: async (offset, take) => { requestReads += 1; return readPage(offset, take); },
      subjectScope: "subject-a",
      cursor: parseDailyAllocationsQuery(query ?? new URLSearchParams()),
      now: observedClock,
      log: () => {},
    });
    busiestRequest = Math.max(busiestRequest, requestReads);
    return { data, reads: requestReads };
  };

  const pages = await walkBatches(loadBatch);
  // 100000 rows at eight 500-row pages per request, plus the request that reads
  // the explicit empty page proving the account ended there.
  assert.equal(pages.length, Math.ceil(total / 4000) + 1);
  assert.ok(busiestRequest <= DAILY_ALLOCATIONS_MAX_BATCH_READS, `one batch made ${busiestRequest} upstream reads`);
  assert.equal(pages.at(-1).coverage.state, "complete");
  assert.equal(pages.at(-1).coverage.allocationCount, total);
  assert.equal(mergeBatchPages(pages).rows, total);
  assert.ok(pages.every(page => page.allocationIds.length <= 4000));
});

test("a short page is confirmed before a batch trusts it, and a gap behind it fails closed", async () => {
  const rows = Array.from({ length: 1203 }, (_, index) => allocation({ id: `tail-${index}` }));
  const reads = [];
  const readPage = async (offset, take) => { reads.push(offset); return rows.slice(offset, offset + take); };
  const { data } = await readDailyAllocationBatch({ readPage, subjectScope: "subject-a", now: observedClock, log: () => {} });
  assert.equal(data.coverage.state, "complete");
  assert.equal(data.allocationIds.length, 1203);
  assert.equal(data.coverage.allocationCount, 1203);
  // Head, two full pages, the short page, the confirming probe, then the head
  // check that proves the account did not move.
  assert.deepEqual(reads, [0, 500, 1000, 1203, 0]);

  // A provider that hides rows behind a short page is a hole, not an ending.
  const capped = async (offset, take) => {
    const size = offset >= 500 ? Math.min(take, 3) : take;
    return rows.slice(offset, offset + size);
  };
  await assert.rejects(
    readDailyAllocationBatch({ readPage: capped, subjectScope: "subject-a", now: observedClock, log: () => {} }),
    { code: "DAILY_ALLOCATIONS_PAGINATION_INVALID", status: 502 },
  );
});

test("a batch fails closed on money it cannot place instead of publishing a short day", async () => {
  const batch = rows => readDailyAllocationBatch({ readPage: scanPages(rows), subjectScope: "subject-a", now: observedClock, log: () => {} });
  await assert.rejects(batch([allocation({ id: "undated", completedAt: undefined })]), { code: "DAILY_ALLOCATIONS_DATE_UNAVAILABLE", status: 502 });
  await assert.rejects(batch([allocation({ id: "rolled", completedAt: "2026-02-30T00:00:00Z" })]), { code: "DAILY_ALLOCATIONS_DATE_UNAVAILABLE", status: 502 });
  await assert.rejects(batch([allocation({ id: "future", completedAt: "2026-09-17T00:00:00.000Z" })]), { code: "DAILY_ALLOCATIONS_DATE_FUTURE", status: 502 });
  await assert.rejects(batch([allocation({ id: "ambiguous", availableAt: "2026-09-20T00:00:00" })]), { code: "DAILY_ALLOCATIONS_UNLOCK_UNAVAILABLE", status: 502 });
  await assert.rejects(batch([allocation({ id: "nameless", licenseId: undefined })]), { code: "DAILY_ALLOCATIONS_IDENTITY_UNAVAILABLE", status: 502 });
  await assert.rejects(batch([allocation({ id: "" })]), { code: "DAILY_ALLOCATIONS_IDENTITY_UNAVAILABLE", status: 502 });
  await assert.rejects(batch([allocation({ id: "dup-1" }), allocation({ id: "dup-1" })]), { code: "DAILY_ALLOCATIONS_DUPLICATE", status: 502 });
  await assert.rejects(batch([allocation({ id: "conflict" }), allocation({ id: "conflict", amountMicros: 700 })]), { code: "DAILY_ALLOCATIONS_CONFLICT", status: 502 });

  // A batch that can place its rows reports ids and per-day licenses, keeps the
  // UTC day of an offset timestamp, and still balances a signed day.
  const { data } = await batch([
    allocation({ id: "signed-a", licenseId: "license-1", amountMicros: 1000, completedAt: "2026-09-10T23:30:00-05:00" }),
    allocation({ id: "signed-b", licenseId: "license-1", amountMicros: -400, completedAt: "2026-09-11T02:00:00.000Z", availableAt: "2099-01-01T00:00:00.000Z" }),
    allocation({ id: "zero", licenseId: "license-2", amountMicros: 0, completedAt: "2026-09-11T03:00:00.000Z" }),
  ]);
  assert.deepEqual(data.daily, [
    { date: "2026-09-11", totalMicros: "600", unlockedMicros: "1000", pendingMicros: "-400", licenseIds: ["license-1"] },
  ]);
  assert.deepEqual(data.allocationIds, ["signed-a", "signed-b", "zero"]);
  assert.equal(data.allocationIds.length, data.coverage.allocationCount - data.coverage.offset);
});

test("pending is read against the walk's own instant, not each batch's wall clock", async () => {
  const base = Date.parse("2026-09-16T12:00:00.000Z");
  const unlockAt = base + 60000;
  const rows = Array.from({ length: 250 }, (_, index) => allocation({ id: `asof-${index}`, availableAt: new Date(unlockAt).toISOString() }));
  const readPage = async (offset, take) => rows.slice(offset, offset + Math.min(take, 100));
  const read = (now, cursor = null) => readDailyAllocationBatch({ readPage, subjectScope: "subject-a", cursor, now: () => now, maxPages: 2, log: () => {} });

  const opening = (await read(base)).data;
  assert.equal(opening.coverage.state, "building");
  assert.equal(opening.coverage.pageSize, 100);
  assert.equal(opening.coverage.allocationCount, 200);
  assert.ok(opening.daily.every(day => day.pendingMicros === day.totalMicros), "the opening batch is read before the unlock");
  const cursor = { mode: "cursor", offset: opening.coverage.nextOffset, anchor: opening.coverage.anchor, asOf: opening.coverage.fetchedAt, pageSize: opening.coverage.pageSize };

  // The same walk, continued after the unlock, still reports the amount as
  // pending as of the walk's own instant, so one series never mixes two labels.
  const continued = (await read(unlockAt + 30000, cursor)).data;
  assert.equal(continued.coverage.fetchedAt, opening.coverage.fetchedAt);
  assert.ok(continued.daily.length > 0);
  assert.ok(continued.daily.every(day => day.pendingMicros === day.totalMicros));

  // A fresh walk opened after the unlock reports the same amount as unlocked.
  const fresh = (await read(unlockAt)).data;
  assert.equal(fresh.coverage.fetchedAt, new Date(unlockAt).toISOString());
  assert.ok(fresh.daily.every(day => day.pendingMicros === "0" && day.unlockedMicros === day.totalMicros));

  // A cursor from outside the walk's window is refused rather than merged.
  await assert.rejects(read(unlockAt + 20 * 60000, cursor), { code: "DAILY_ALLOCATIONS_ASOF_STALE", status: 409 });
  await assert.rejects(read(base - 1, { ...cursor, asOf: new Date(base + 60000).toISOString() }), { code: "DAILY_ALLOCATIONS_ASOF_FUTURE", status: 409 });
});

test("a cursor is bound to the account and to the head it was minted from", async () => {
  const rows = Array.from({ length: 250 }, (_, index) => allocation({ id: `bind-${index}` }));
  const readPage = async (offset, take) => rows.slice(offset, offset + Math.min(take, 100));
  const open = async subject => (await readDailyAllocationBatch({ readPage, subjectScope: subject, now: observedClock, maxPages: 2, log: () => {} })).data;
  const cursorFor = data => ({ mode: "cursor", offset: data.coverage.nextOffset, anchor: data.coverage.anchor, asOf: data.coverage.fetchedAt, pageSize: data.coverage.pageSize });

  const page = await open("subject-a");
  const continued = await readDailyAllocationBatch({ readPage, subjectScope: "subject-a", cursor: cursorFor(page), now: observedClock, maxPages: 2, log: () => {} });
  assert.equal(continued.data.coverage.offset, page.coverage.nextOffset);
  // Another account cannot replay the cursor, and neither page size nor head may
  // change under one walk.
  await assert.rejects(readDailyAllocationBatch({ readPage, subjectScope: "subject-b", cursor: cursorFor(page), now: observedClock, maxPages: 2, log: () => {} }), { code: "DAILY_ALLOCATIONS_DRIFT", status: 409 });
  await assert.rejects(readDailyAllocationBatch({ readPage, subjectScope: "subject-a", cursor: { ...cursorFor(page), pageSize: 50 }, now: observedClock, maxPages: 2, log: () => {} }), { code: "DAILY_ALLOCATIONS_DRIFT", status: 409 });
  const moved = [allocation({ id: "moved-in" }), ...rows];
  const movingRead = async (offset, take) => moved.slice(offset, offset + Math.min(take, 100));
  await assert.rejects(readDailyAllocationBatch({ readPage: movingRead, subjectScope: "subject-a", cursor: cursorFor(page), now: observedClock, maxPages: 2, log: () => {} }), { code: "DAILY_ALLOCATIONS_DRIFT", status: 409 });
});

test("a walk's anchor is bound to its own observation instant", async () => {
  const rows = Array.from({ length: 250 }, (_, index) => allocation({ id: `instant-${index}` }));
  const readPage = async (offset, take) => rows.slice(offset, offset + Math.min(take, 100));
  const open = async clock => (await readDailyAllocationBatch({ readPage, subjectScope: "subject-a", now: () => clock, maxPages: 2, log: () => {} })).data;
  const page = await open(OBSERVED);
  const cursor = { mode: "cursor", offset: page.coverage.nextOffset, anchor: page.coverage.anchor, asOf: page.coverage.fetchedAt, pageSize: page.coverage.pageSize };

  // The walk continues on a later clock, because the instant it classifies
  // against is the one carried in the cursor.
  const continued = await readDailyAllocationBatch({ readPage, subjectScope: "subject-a", now: () => OBSERVED + 1000, cursor, maxPages: 2, log: () => {} });
  assert.equal(continued.data.coverage.fetchedAt, page.coverage.fetchedAt);
  // The same instant spelled with an offset is the same walk: the anchor hashes
  // the canonical form, not the client's spelling.
  const spelled = { ...cursor, asOf: page.coverage.fetchedAt.replace("Z", "+00:00") };
  const sameInstant = await readDailyAllocationBatch({ readPage, subjectScope: "subject-a", now: () => OBSERVED + 1000, cursor: spelled, maxPages: 2, log: () => {} });
  assert.equal(sameInstant.data.coverage.fetchedAt, page.coverage.fetchedAt);
  // Another fresh, valid instant over the same unchanged rows is a different
  // walk: nothing but the label moved, and the walk still refuses to merge it.
  await assert.rejects(
    readDailyAllocationBatch({
      readPage,
      subjectScope: "subject-a",
      now: () => OBSERVED + 120000,
      cursor: { ...cursor, asOf: new Date(OBSERVED + 60000).toISOString() },
      maxPages: 2,
      log: () => {},
    }),
    { code: "DAILY_ALLOCATIONS_DRIFT", status: 409 },
  );
  // A stale or future instant is still named as such, before the anchor is
  // consulted at all.
  await assert.rejects(readDailyAllocationBatch({ readPage, subjectScope: "subject-a", now: () => OBSERVED + 20 * 60000, cursor, maxPages: 2, log: () => {} }), { code: "DAILY_ALLOCATIONS_ASOF_STALE", status: 409 });
  await assert.rejects(readDailyAllocationBatch({ readPage, subjectScope: "subject-a", now: () => OBSERVED - 1, cursor, maxPages: 2, log: () => {} }), { code: "DAILY_ALLOCATIONS_ASOF_FUTURE", status: 409 });
});

test("the route is registered against the allocation read and its bounds stay explicit", () => {
  assert.deepEqual(APP_READ_ROUTES[DAILY_ALLOCATIONS_ROUTE].sources, ["rewards.allocations"]);
  const contract = AUTHENTICATED_READ_CONTRACTS["rewards.allocations"];
  assert.deepEqual(JSON.parse(contract.buildRequest({}).body), { skip: 0, take: 20 });
  // The public page read keeps its 20-row page, while the scan may ask for the
  // wide page and for offsets past the public pagination ceiling.
  assert.deepEqual(JSON.parse(contract.buildRequest({ skip: 120000, take: 500 }).body), { skip: 120000, take: 500 });
  assert.throws(() => contract.buildRequest({ skip: 0, take: 501 }), /PAGINATION_INVALID/);
  assert.throws(() => contract.buildRequest({ skip: -1, take: 20 }), /PAGINATION_INVALID/);
  assert.throws(() => contract.buildRequest({ skip: 210001, take: 500 }), /PAGINATION_INVALID/);
  assert.throws(() => parseReadQuery("/api/rewards/allocations", new URLSearchParams("page=5002")), { code: "READ_PAGE_INVALID", status: 400 });
});

// Yesterday and today in UTC, read off the real clock: the live route classifies
// against the walk's own instant, so the rows have to exist as of "now".
function utcDayOffsets() {
  const todayMs = Date.parse(`${new Date(Date.now()).toISOString().slice(0, 10)}T00:00:00.000Z`);
  return [new Date(todayMs - 86400000).toISOString().slice(0, 10), new Date(todayMs).toISOString().slice(0, 10)];
}

// A lifetime-shaped provider stand-in: rows are generated per read rather than
// materialized, so a walk over a six-figure account stays a cheap test. Rows
// land at UTC midnight, which is never in the future relative to the read.
function generatedAccount({ total, subjectId, days = utcDayOffsets(), pendingEvery = 97 }) {
  const rows = [];
  const readPage = async (offset, take) => {
    rows.length = 0;
    for (let index = offset; index < Math.min(offset + take, total); index += 1) {
      rows.push({
        id: `${subjectId}-${index}`,
        userId: subjectId,
        type: "node_reward",
        licenseId: `license-${index % 11}`,
        amountMicros: 1000 + (index % 7),
        createdAt: `${days[0]}T00:00:00.000Z`,
        completedAt: `${index % 5 === 0 ? days[1] : days[0]}T00:00:00.000Z`,
        ...(index % pendingEvery === 0 ? { availableAt: "2099-01-01T00:00:00.000Z" } : {}),
      });
    }
    return rows.slice();
  };
  return readPage;
}

test("the live route answers one bounded batch at a time and the walk merges to the whole account", async () => {
  const session = { subjectId: "user-a", walletAddress: `0x${"a".repeat(40)}`, accessToken: "token-a" };
  const total = 20500;
  const readPage = generatedAccount({ total, subjectId: "user-a" });
  const calls = [];
  const readRows = async (path, options) => {
    calls.push({ path, body: options.body, accessToken: options.accessToken });
    return readPage(options.body.skip, options.body.take);
  };
  // One instance for the query-shape assertions below.
  const live = createLiveData({ sessions: { requireSession: async () => session }, request: readRows });

  const readBatch = async query => {
    // A fresh instance per request: the Worker keeps nothing between
    // invocations, so every batch of this walk has to stand on the cursor
    // alone. A batch that depended on a warm in-memory scan would fail here.
    const invocation = createLiveData({ sessions: { requireSession: async () => session }, request: readRows });
    const before = calls.length;
    const result = await invocation.load(DAILY_ALLOCATIONS_ROUTE, {}, query ?? new URLSearchParams());
    const reads = calls.length - before;
    assert.ok(reads <= DAILY_ALLOCATIONS_MAX_BATCH_READS, `one batch made ${reads} upstream reads`);
    assert.equal(result.state, "ok");
    assert.deepEqual(result.sources, [{ id: "rewards.allocations", state: "ok" }]);
    assert.equal(result.data.source, "upstream");
    assert.ok(result.data.allocationIds.length <= 8000, "one batch covered more rows than its page budget");
    assert.ok(calls.slice(before).every(call => call.accessToken === "token-a" && call.path === "/rest/v1/rpc/rewards_get_allocations"));
    return { data: result.data, reads };
  };

  const pages = await walkBatches(readBatch);
  // 20500 rows at eight 500-row pages per request: five full batches and the one
  // that proves the account ended.
  assert.equal(pages.length, 6);
  assert.equal(pages[0].coverage.pageSize, 500);
  assert.equal(pages[0].allocationIds.length, 4000);
  assert.equal(pages[0].coverage.nextOffset, 4000);
  assert.equal(pages[0].coverage.state, "building");
  const merged = mergeBatchPages(pages);
  assert.equal(merged.rows, total);
  assert.equal(pages.at(-1).coverage.state, "complete");
  assert.equal(pages.at(-1).coverage.allocationCount, total);
  assert.equal(pages.at(-1).coverage.nextOffset, null);

  // The batched walk has to equal the whole-scan answer over the same rows: one
  // day per UTC date, one license per day, and no amount counted twice.
  const asOf = Date.parse(pages[0].coverage.fetchedAt);
  const whole = await aggregateDailyAllocations({ readPage, now: () => asOf, log: () => {} });
  assert.deepEqual(merged.daily, whole.data.daily);
  assert.equal(whole.data.coverage.allocationCount, total);
  assert.ok(whole.data.daily.some(day => BigInt(day.pendingMicros) > 0n), "the walk lost its pending amounts");
  assert.ok(merged.daily.every(day => BigInt(day.unlockedMicros) + BigInt(day.pendingMicros) === BigInt(day.totalMicros)));

  // The live route refuses a query the walk never sends.
  await assert.rejects(live.load(DAILY_ALLOCATIONS_ROUTE, {}, new URLSearchParams("page=2")), { code: "READ_QUERY_NOT_ALLOWED", status: 400 });
  await assert.rejects(live.load(DAILY_ALLOCATIONS_ROUTE, {}, new URLSearchParams("offset=0&anchor=" + "a".repeat(64) + "&asOf=" + pages[0].coverage.fetchedAt)), { code: "READ_QUERY_NOT_ALLOWED", status: 400 });
  await assert.rejects(live.load(DAILY_ALLOCATIONS_ROUTE, {}, new URLSearchParams(`offset=0&anchor=${"a".repeat(64)}&asOf=${pages[0].coverage.fetchedAt}&pageSize=500`)), { code: "DAILY_ALLOCATIONS_DRIFT", status: 409 });

  // An empty account is one complete batch with no rows, not an absent series.
  const empty = createLiveData({ sessions: { requireSession: async () => session }, request: async () => [] });
  const emptyResult = await empty.load(DAILY_ALLOCATIONS_ROUTE, {}, new URLSearchParams());
  assert.equal(emptyResult.data.coverage.state, "complete");
  assert.equal(emptyResult.data.coverage.allocationCount, 0);
  assert.equal(emptyResult.data.coverage.nextOffset, null);
  assert.deepEqual(emptyResult.data.daily, []);
  assert.deepEqual(emptyResult.data.allocationIds, []);
});

test("a cursor is not a way to read another account", async () => {
  const sessionA = { subjectId: "user-a", walletAddress: `0x${"a".repeat(40)}`, accessToken: "token-a" };
  const sessionB = { subjectId: "user-b", walletAddress: `0x${"b".repeat(40)}`, accessToken: "token-b" };
  const readPage = generatedAccount({ total: 4000, subjectId: "user-a" });
  const live = createLiveData({
    sessions: { requireSession: async context => (context?.account === "b" ? sessionB : sessionA) },
    request: async (path, options) => readPage(options.body.skip, options.body.take),
  });
  const cursorOf = data => new URLSearchParams({ offset: String(data.coverage.nextOffset), anchor: data.coverage.anchor, asOf: data.coverage.fetchedAt, pageSize: String(data.coverage.pageSize) });

  const opening = await live.load(DAILY_ALLOCATIONS_ROUTE, {}, new URLSearchParams());
  const cursor = cursorOf(opening.data);
  // The same account continues its own walk, from an instance that holds
  // nothing the opening request knew.
  const fresh = createLiveData({
    sessions: { requireSession: async () => sessionA },
    request: async (path, options) => readPage(options.body.skip, options.body.take),
  });
  const continued = await fresh.load(DAILY_ALLOCATIONS_ROUTE, {}, cursor);
  assert.equal(continued.data.coverage.offset, opening.data.coverage.nextOffset);
  // Another account cannot: the cursor is not an authorization, so the
  // provider's own owner guard refuses a row that is not this session's.
  await assert.rejects(live.load(DAILY_ALLOCATIONS_ROUTE, { account: "b" }, cursor), { code: "UPSTREAM_SUBJECT_MISMATCH", status: 401 });
});

test("the live route fails closed on a foreign owner, a missing owner, or a session that moved", async () => {
  const session = { subjectId: "user-a", walletAddress: `0x${"a".repeat(40)}`, accessToken: "token-a" };
  const rowsFor = overrides => [{ id: "live-a", userId: "user-a", type: "node_reward", licenseId: "license-1", amountMicros: 2000, createdAt: "2026-09-15T00:00:00.000Z", completedAt: "2026-09-15T06:00:00.000Z", ...overrides }];
  const serve = rows => async (path, options) => rows.slice(options.body.skip, options.body.skip + options.body.take);
  const load = (rows, sessions = { requireSession: async () => session }) => createLiveData({ sessions, request: serve(rows) }).load(DAILY_ALLOCATIONS_ROUTE, {}, new URLSearchParams());

  await assert.rejects(load(rowsFor({ userId: "user-b" })), { code: "UPSTREAM_SUBJECT_MISMATCH", status: 401 });
  await assert.rejects(load(rowsFor({ userId: undefined })), { code: "PROVIDER_SCHEMA_INVALID" });
  await assert.rejects(load(rowsFor({ licenseId: undefined })), { code: "DAILY_ALLOCATIONS_IDENTITY_UNAVAILABLE", status: 502 });

  // The scan can outlive its session, so a session that changed underneath it is
  // refused instead of answering with the previous account's days.
  let reads = 0;
  const moving = {
    requireSession: async () => {
      reads += 1;
      return reads === 1 ? session : { subjectId: "user-c", walletAddress: `0x${"c".repeat(40)}`, accessToken: "token-c" };
    },
  };
  await assert.rejects(load(rowsFor({}), moving), { code: "UPSTREAM_SUBJECT_MISMATCH", status: 401 });
});

test("the fixture projection shows historical, today, and both pending days without identifiers", () => {
  const now = Date.parse("2026-09-16T09:00:00.000Z");
  const { data } = fixtureDailyAllocations(now);
  assert.equal(data.source, "synthetic-fixture");
  assert.deepEqual(data.coverage, {
    state: "complete",
    basis: "completedAt-utc-day",
    fetchedAt: "2026-09-16T09:00:00.000Z",
    firstDate: "2026-09-14",
    lastDate: "2026-09-16",
    allocationCount: 8,
  });
  assert.deepEqual(data.daily.map(day => day.date), ["2026-09-14", "2026-09-15", "2026-09-16"]);
  for (const day of data.daily) assert.equal(BigInt(day.unlockedMicros) + BigInt(day.pendingMicros), BigInt(day.totalMicros));
  assert.deepEqual(data.daily.map(day => day.pendingMicros), ["0", "174000", "76000"]);
  assert.deepEqual(data.daily.map(day => day.licenseCount), [3, 2, 2]);
  const serialized = JSON.stringify(data);
  for (const field of ["licenseId", "userId", "nodeId", "walletAddress"]) assert.equal(serialized.includes(field), false, field);
});

test("the fixture BFF walks the same batch protocol as the live route", async () => {
  const server = createBffServer({ config: { mode: "fixture", allowedOrigins: ["http://localhost:5173"] } });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const request = async query => {
      const response = await fetch(`${baseUrl}${DAILY_ALLOCATIONS_ROUTE}${query ? `?${query}` : ""}`);
      return { status: response.status, body: await response.json() };
    };
    const readBatch = async query => {
      const { status, body } = await request(query);
      assert.equal(status, 200);
      assert.equal(body.state, "ok");
      assert.deepEqual(body.sources, [{ id: "rewards.allocations", state: "ok" }]);
      assert.equal(body.data.source, "synthetic-fixture");
      return { data: body.data, reads: 0 };
    };

    // The eight-row fixture answers a two-row page, so a browser walk takes
    // several real HTTP requests instead of a one-shot payload.
    const pages = await walkBatches(readBatch);
    assert.equal(pages.length, 3);
    assert.equal(pages[0].coverage.pageSize, DAILY_ALLOCATIONS_FIXTURE_PAGE_SIZE);
    const merged = mergeBatchPages(pages);
    assert.equal(merged.rows, 8);
    assert.equal(pages.at(-1).coverage.allocationCount, 8);
    // The merged walk is the same report the whole-scan projection publishes.
    const projection = fixtureDailyAllocations(Date.parse(pages[0].coverage.fetchedAt)).data;
    assert.deepEqual(merged.daily, projection.daily);
    assert.deepEqual(merged.daily.map(day => day.pendingMicros), ["0", "174000", "76000"]);
    assert.deepEqual(merged.daily.map(day => day.licenseCount), [3, 2, 2]);
    // Yesterday carries the pending amount and the negative adjustment; today
    // carries a second pending unlock. Both stay balanced across the batches
    // that split their rows.
    assert.deepEqual(merged.daily[1], { date: merged.daily[1].date, totalMicros: "434000", unlockedMicros: "260000", pendingMicros: "174000", licenseCount: 2 });
    assert.deepEqual(merged.daily[2], { date: merged.daily[2].date, totalMicros: "204000", unlockedMicros: "128000", pendingMicros: "76000", licenseCount: 2 });
    assert.ok(merged.daily.every(day => BigInt(day.totalMicros) === BigInt(day.unlockedMicros) + BigInt(day.pendingMicros)));

    // A batch carries ids and days, never a raw row or an account identifier,
    // and its shape is exactly the agreed one.
    const serialized = JSON.stringify(pages);
    for (const field of ["userId", "nodeId", "walletAddress", "availableAt", "createdAt", "taskMetadata", "node_reward"]) {
      assert.equal(serialized.includes(field), false, field);
    }
    assert.deepEqual(Object.keys(pages[0]).sort(), ["allocationIds", "coverage", "daily", "families", "kind", "nextUnlockAt", "source"]);
    assert.deepEqual(Object.keys(pages[0].coverage).sort(), ["allocationCount", "anchor", "basis", "fetchedAt", "newestDay", "nextOffset", "offset", "oldestDay", "pageSize", "state"]);
    assert.deepEqual(Object.keys(pages[0].daily[0]).sort(), ["date", "licenseIds", "pendingMicros", "totalMicros", "unlockedMicros"]);
    // The family split is additive: keys, integer micro totals, and license
    // identities only, never a raw provider row or a metadata field.
    assert.deepEqual(Object.keys(pages[0].families[0]).sort(), ["allocationCount", "key", "licenseIds", "pendingCount", "pendingMicros", "totalMicros"]);
    assert.deepEqual(pages[0].families.map(family => family.key), [null, "cli_task"]);

    // The fixture refuses the same queries the live route refuses, before it
    // reads anything, and answers the cursor the walk sends.
    const refused = await request("page=2");
    assert.equal(refused.status, 400);
    assert.equal(refused.body.error.code, "READ_QUERY_NOT_ALLOWED");
    const partial = await request(`offset=0&anchor=${"a".repeat(64)}&asOf=2026-09-16T00:00:00.000Z`);
    assert.equal(partial.status, 400);
    assert.equal(partial.body.error.code, "READ_QUERY_NOT_ALLOWED");
    const wrongAnchor = await request(`offset=2&anchor=${"a".repeat(64)}&asOf=${encodeURIComponent(pages[0].coverage.fetchedAt)}&pageSize=2`);
    assert.equal(wrongAnchor.status, 409);
    assert.equal(wrongAnchor.body.error.code, "DAILY_ALLOCATIONS_DRIFT");
  } finally {
    await new Promise((resolve, reject) => server.close(error => (error ? reject(error) : resolve())));
  }
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { createRequire } from "node:module";

const bundle = await build({
  stdin: { contents: "export * from './src/lib/daily-allocations'; export * from './src/lib/earnings-series';", resolveDir: process.cwd(), loader: "ts" },
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
  logLevel: "silent",
});
const compiled = { exports: {} };
new Function("require", "module", "exports", bundle.outputFiles[0].text)(createRequire(import.meta.url), compiled, compiled.exports);
const { parseDailyAllocations, parseDailyAllocationBatch, createDailyAllocationScan, buildDailyAllocationSeries, pendingStackable, earningsGeometry, earningsSeries } = compiled.exports;

const day = (date, totalMicros, unlockedMicros, pendingMicros, licenseCount) => ({ date, totalMicros, unlockedMicros, pendingMicros, licenseCount });
const coverage = (overrides = {}) => ({
  state: "complete",
  basis: "completedAt-utc-day",
  fetchedAt: "2026-09-16T03:12:00.000Z",
  firstDate: "2026-09-14",
  lastDate: "2026-09-16",
  allocationCount: 220,
  ...overrides,
});
const payload = (overrides = {}) => ({
  source: "upstream",
  daily: [
    day("2026-09-14", "1000000", "1000000", "0", 4),
    day("2026-09-16", "2000000", "1500000", "500000", 6),
  ],
  coverage: coverage(),
  ...overrides,
});

test("a complete allocation payload parses into exact integer days", () => {
  const parsed = parseDailyAllocations(payload());
  assert.ok(parsed);
  assert.equal(parsed.source, "upstream");
  assert.deepEqual(parsed.daily.map(row => [row.date, row.totalMicros, row.licenseCount]), [
    ["2026-09-14", "1000000", 4],
    ["2026-09-16", "2000000", 6],
  ]);
  assert.equal(parsed.coverage.state, "complete");
  // The repository convention for a synthetic account read is accepted.
  assert.ok(parseDailyAllocations(payload({ source: "synthetic-fixture" })));
});

test("a day whose parts do not add up to its total is a contract failure", () => {
  assert.equal(parseDailyAllocations(payload({ daily: [day("2026-09-16", "2000000", "1500000", "400000", 6)] })), null);
  // Signed adjustments are real data, and the sum still has to hold.
  assert.ok(parseDailyAllocations(payload({ daily: [day("2026-09-16", "-100000", "-400000", "300000", 2)] })));
  assert.equal(parseDailyAllocations(payload({ daily: [day("2026-09-16", "0", "-1", "2", 2)] })), null);
  assert.equal(parseDailyAllocations(payload({ daily: [day("2026-09-16", "1e6", "1000000", "0", 2)] })), null);
});

test("a complete retained window is valid even when it holds no allocation rows", () => {
  const empty = parseDailyAllocations(payload({ daily: [], coverage: coverage({ firstDate: "2026-09-16", lastDate: "2026-09-16", allocationCount: 0 }) }));
  assert.ok(empty);
  const series = buildDailyAllocationSeries(empty);
  // The retained window ends on the read's own UTC day, so an empty history is
  // one honest zero day rather than an unknown day.
  assert.deepEqual(series.points.map(point => [point.date, point.totalMicros.toString(), point.licenseCount, point.soFar]), [["2026-09-16", "0", 0, true]]);
  // A today row with zero rewards is valid data, not a contract failure.
  assert.ok(parseDailyAllocations(payload({ daily: [day("2026-09-16", "0", "0", "0", 0)], coverage: coverage({ firstDate: "2026-09-16", lastDate: "2026-09-16", allocationCount: 12 }) })));
  // The window never reaches past the read itself.
  assert.equal(parseDailyAllocations(payload({ coverage: coverage({ firstDate: "2026-09-14", lastDate: "2026-09-17" }) })), null);
});

test("a day list without a proven window, a partial state, or an unknown source is rejected", () => {
  assert.equal(parseDailyAllocations(payload({ coverage: coverage({ firstDate: null, lastDate: null }) })), null);
  assert.equal(parseDailyAllocations(payload({ coverage: coverage({ firstDate: null }) })), null);
  assert.equal(parseDailyAllocations(payload({ coverage: coverage({ state: "partial" }) })), null);
  assert.equal(parseDailyAllocations(payload({ source: "fixture" })), null);
  assert.equal(parseDailyAllocations({ ...payload(), daily: "not-an-array" }), null);
});

test("window and per-day claims are bounded, ordered, and never in the read's future", () => {
  assert.equal(parseDailyAllocations(payload({ coverage: coverage({ firstDate: "2026-09-16", lastDate: "2026-09-14" }) })), null);
  assert.equal(parseDailyAllocations(payload({ daily: [day("2026-09-13", "1", "1", "0", 1)] })), null);
  assert.equal(parseDailyAllocations(payload({ daily: [day("2026-09-16", "1", "1", "0", 1), day("2026-09-16", "1", "1", "0", 1)] })), null);
  assert.equal(parseDailyAllocations(payload({ daily: [day("2026-09-16", "1", "1", "0", 1), day("2026-09-14", "1", "1", "0", 1)] })), null);
  // A day after the read itself cannot exist yet.
  assert.equal(parseDailyAllocations(payload({ daily: [day("2026-09-17", "1", "1", "0", 1)], coverage: coverage({ lastDate: "2026-09-17" }) })), null);
  // Two rows must not claim a span the chart would have to zero-fill forever.
  assert.equal(parseDailyAllocations(payload({
    daily: [day("0001-01-01", "1", "1", "0", 1), day("9999-12-31", "1", "1", "0", 1)],
    coverage: coverage({ firstDate: "0001-01-01", lastDate: "9999-12-31", fetchedAt: "9999-12-31T00:00:00.000Z" }),
  })), null);
  // A day cannot claim more earning licenses than the scan counted rows.
  assert.equal(parseDailyAllocations(payload({ coverage: coverage({ allocationCount: 5 }) })), null);
});

test("the series zero-fills only inside the returned window and marks the read's own day", () => {
  const parsed = parseDailyAllocations(payload());
  const series = buildDailyAllocationSeries(parsed);
  assert.deepEqual(series.points.map(point => [point.date, point.totalMicros.toString(), point.licenseCount]), [
    ["2026-09-14", "1000000", 4],
    ["2026-09-15", "0", 0],
    ["2026-09-16", "2000000", 6],
  ]);
  assert.equal(series.startDate, "2026-09-14");
  assert.equal(series.endDate, "2026-09-16");
  assert.equal(series.pendingMicros, 500000n);
  // Zero-filled, but the covered day still belongs to the known range.
  assert.equal(series.points[1].soFar, false);
  // Only the read's own UTC day is "so far", even when the browser renders later.
  assert.deepEqual(series.points.filter(point => point.soFar).map(point => point.date), ["2026-09-16"]);
  // Days after the read cannot exist in a validated payload, so the read's own
  // day is the only one that can ever be "so far" — the browser clock is not an
  // input at all.
  assert.deepEqual(buildDailyAllocationSeries(parsed).points.filter(point => point.soFar).map(point => point.date), ["2026-09-16"]);
  assert.deepEqual(buildDailyAllocationSeries(null).points, []);
});

test("pending only stacks while both parts share the positive side of the axis", () => {
  assert.equal(pendingStackable({ unlockedMicros: 1000n, pendingMicros: 500n }), true);
  assert.equal(pendingStackable({ unlockedMicros: 0n, pendingMicros: 500n }), true);
  assert.equal(pendingStackable({ unlockedMicros: -1000n, pendingMicros: 500n }), false);
  assert.equal(pendingStackable({ unlockedMicros: 1000n, pendingMicros: -500n }), false);
  assert.equal(pendingStackable({ unlockedMicros: 1000n, pendingMicros: 0n }), false);
});

test("a signed day keeps its data but is reported as an unstackable pending day", () => {
  const parsed = parseDailyAllocations(payload({
    daily: [day("2026-09-15", "-500000", "-800000", "300000", 3)],
    coverage: coverage({ firstDate: "2026-09-15", lastDate: "2026-09-15" }),
  }));
  const series = buildDailyAllocationSeries(parsed);
  assert.equal(series.points[0].pendingMicros, 300000n);
  assert.deepEqual(series.unstackableDates, ["2026-09-15"]);
  assert.equal(pendingStackable(series.points[0]), false);
});

test("the shared chart axis can place a stacked unlocked segment on the same scale", () => {
  const points = earningsSeries([{ date: "2026-09-14", amountMicros: "1000000" }, { date: "2026-09-15", amountMicros: "4000000" }], "All", false, new Date("2026-09-16T12:00:00.000Z"));
  const geometry = earningsGeometry(points.points);
  const bar = geometry.bars[0];
  assert.equal(geometry.scaleY(500000n) > geometry.scaleY(1000000n), true);
  // The unlocked boundary of a stacked bar sits inside the bar's own height.
  const unlockedY = geometry.scaleY(500000n);
  assert.ok(unlockedY >= bar.y && unlockedY <= geometry.zeroY);
});

const batchRow = (date, totalMicros, unlockedMicros, pendingMicros, licenseIds) => ({ date, totalMicros, unlockedMicros, pendingMicros, licenseIds });
const batchCoverage = (overrides = {}) => ({
  state: "building",
  basis: "completedAt-utc-day",
  fetchedAt: "2026-09-16T03:12:00.000Z",
  offset: 0,
  nextOffset: 2,
  anchor: "0a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f9",
  pageSize: 500,
  allocationCount: 2,
  ...overrides,
});
const batch = (overrides = {}) => ({
  source: "upstream",
  kind: "allocation-batch",
  daily: [batchRow("2026-09-16", "2000000", "1500000", "500000", ["lic-a", "lic-b"])],
  allocationIds: ["alloc-1", "alloc-2"],
  coverage: batchCoverage(),
  ...overrides,
});

test("a batch is read strictly and reports whether the walk may continue", () => {
  const parsed = parseDailyAllocationBatch(batch());
  assert.equal(parsed.kind, "allocation-batch");
  assert.equal(parsed.coverage.nextOffset, 2);
  // `allocationCount` is cumulative: the offset this batch starts at plus its
  // rows. A per-batch row count, or any other number, is a contract failure.
  assert.ok(parseDailyAllocationBatch(batch({ coverage: batchCoverage({ allocationCount: 2 }) })));
  assert.equal(parseDailyAllocationBatch(batch({ coverage: batchCoverage({ allocationCount: 1 }) })), null);
  assert.ok(parseDailyAllocationBatch(batch({ coverage: batchCoverage({ allocationCount: 2, offset: 0 }) })));
  // An unknown source, a foreign kind, an absent or smaller-scope window, and a
  // non-advancing cursor are all contract failures rather than shorter reads.
  assert.equal(parseDailyAllocationBatch(batch({ source: "fixture" })), null);
  assert.equal(parseDailyAllocationBatch(batch({ kind: "daily-allocations" })), null);
  assert.equal(parseDailyAllocationBatch(batch({ coverage: batchCoverage({ nextOffset: 0 }) })), null);
  assert.equal(parseDailyAllocationBatch(batch({ coverage: batchCoverage({ nextOffset: null }) })), null);
  assert.equal(parseDailyAllocationBatch(batch({ coverage: batchCoverage({ state: "complete" }) })), null);
  assert.ok(parseDailyAllocationBatch(batch({ coverage: batchCoverage({ state: "complete", nextOffset: null }) })));
  assert.equal(parseDailyAllocationBatch(batch({ coverage: batchCoverage({ anchor: "not an anchor" }) })), null);
  // The anchor is exactly a 64-character lowercase hex digest, and a page can
  // never exceed the route's own 500-row provider page.
  assert.equal(parseDailyAllocationBatch(batch({ coverage: batchCoverage({ anchor: "0A1B2C3D4E5F60718293A4B5C6D7E8F90A1B2C3D4E5F60718293A4B5C6D7E8F9" }) })), null);
  assert.equal(parseDailyAllocationBatch(batch({ coverage: batchCoverage({ anchor: "0a1b2c3d4e5f60718293a4b5c6d7e8f9" }) })), null);
  assert.equal(parseDailyAllocationBatch(batch({ coverage: batchCoverage({ pageSize: 0 }) })), null);
  assert.equal(parseDailyAllocationBatch(batch({ coverage: batchCoverage({ pageSize: 501 }) })), null);
  // Duplicate ids, unsorted days, future days, and broken arithmetic are data
  // problems the client refuses to merge.
  assert.equal(parseDailyAllocationBatch(batch({ allocationIds: ["alloc-1", "alloc-1"] })), null);
  assert.equal(parseDailyAllocationBatch(batch({ daily: [batchRow("2026-09-16", "2000000", "1500000", "600000", ["lic-a"])] })), null);
  assert.equal(parseDailyAllocationBatch(batch({ daily: [batchRow("2026-09-17", "2000000", "2000000", "0", ["lic-a"])] })), null);
  assert.equal(parseDailyAllocationBatch(batch({ daily: [batchRow("2026-09-16", "2000000", "1500000", "500000", ["lic-a", "lic-a"])] })), null);
  // One allocation row earns on one UTC day, so a batch cannot report more
  // per-day license entries than the rows it read.
  assert.equal(parseDailyAllocationBatch(batch({ daily: [batchRow("2026-09-16", "2000000", "1500000", "500000", ["lic-a", "lic-b"])], allocationIds: ["alloc-1"], coverage: batchCoverage({ nextOffset: 1, allocationCount: 1 }) })), null);
  // License ids use the read contract's own 180-character alphabet; allocation
  // ids keep their 128-character route identity.
  assert.ok(parseDailyAllocationBatch(batch({ daily: [batchRow("2026-09-16", "2000000", "1500000", "500000", ["L".repeat(180)])], allocationIds: ["A".repeat(128)] })));
  assert.equal(parseDailyAllocationBatch(batch({ daily: [batchRow("2026-09-16", "2000000", "1500000", "500000", ["L".repeat(181)])] })), null);
  assert.equal(parseDailyAllocationBatch(batch({ allocationIds: ["A".repeat(129)] })), null);
});

test("the scan only merges a contiguous walk that ends on its own complete batch", () => {
  const scan = createDailyAllocationScan();
  assert.equal(scan.finish(), null);
  assert.ok(scan.accept(parseDailyAllocationBatch(batch())));
  assert.equal(scan.rows, 2);
  // A building scan has no report to publish, even after a valid batch.
  assert.equal(scan.finish(), null);
  const second = parseDailyAllocationBatch(batch({
    source: "upstream",
    daily: [batchRow("2026-09-16", "1000000", "1000000", "0", ["lic-a"])],
    allocationIds: ["alloc-3"],
    coverage: batchCoverage({ state: "complete", offset: 2, nextOffset: null, allocationCount: 3 }),
  }));
  assert.ok(scan.accept(second));
  const merged = scan.finish();
  assert.deepEqual(merged.daily, [{ date: "2026-09-16", totalMicros: "3000000", unlockedMicros: "2500000", pendingMicros: "500000", licenseCount: 2 }]);
  // A license earning twice in one UTC day is one earning license, and the last
  // day of the window is the read's own UTC day, not the last day with a row.
  assert.equal(merged.coverage.firstDate, "2026-09-16");
  assert.equal(merged.coverage.lastDate, "2026-09-16");
  assert.equal(buildDailyAllocationSeries(merged).points[0].licenseCount, 2);
});

test("a repeated or drifting batch stops the walk instead of re-reading rows", () => {
  const repeated = createDailyAllocationScan();
  assert.ok(repeated.accept(parseDailyAllocationBatch(batch())));
  // The same batch again: its offset is behind the cursor the first batch set.
  assert.equal(repeated.accept(parseDailyAllocationBatch(batch())), false);
  assert.equal(repeated.finish(), null);
  // A refused scan stays refused, so the caller cannot keep fetching.
  assert.equal(repeated.accept(parseDailyAllocationBatch(batch())), false);

  const drifting = createDailyAllocationScan();
  assert.ok(drifting.accept(parseDailyAllocationBatch(batch())));
  assert.equal(drifting.accept(parseDailyAllocationBatch(batch({ daily: [batchRow("2026-09-16", "2000000", "1500000", "500000", ["lic-a"])], allocationIds: ["alloc-3"], coverage: batchCoverage({ offset: 2, nextOffset: 3, anchor: "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff", allocationCount: 3 }) }))), false);
  assert.equal(drifting.finish(), null);

  const reused = createDailyAllocationScan();
  assert.ok(reused.accept(parseDailyAllocationBatch(batch())));
  // The same allocation row id under a new cursor is still a torn scan.
  assert.equal(reused.accept(parseDailyAllocationBatch(batch({ daily: [batchRow("2026-09-16", "2000000", "1500000", "500000", ["lic-a"])], allocationIds: ["alloc-1"], coverage: batchCoverage({ state: "complete", offset: 2, nextOffset: null, allocationCount: 3 }) }))), false);
});

test("a completed scan with no rows is one zero day at the read's own UTC day", () => {
  const scan = createDailyAllocationScan();
  assert.ok(scan.accept(parseDailyAllocationBatch(batch({
    daily: [],
    allocationIds: [],
    coverage: batchCoverage({ state: "complete", nextOffset: null, allocationCount: 0 }),
  }))));
  const merged = scan.finish();
  assert.deepEqual(merged.daily, []);
  assert.equal(merged.coverage.firstDate, "2026-09-16");
  assert.equal(merged.coverage.lastDate, "2026-09-16");
  assert.deepEqual(buildDailyAllocationSeries(merged).points.map(point => [point.date, point.totalMicros.toString(), point.licenseCount]), [["2026-09-16", "0", 0]]);
});

test("the fixture protocol is the same batch protocol with small pages", () => {
  const scan = createDailyAllocationScan();
  assert.ok(scan.accept(parseDailyAllocationBatch(batch({
    source: "synthetic-fixture",
    daily: [batchRow("2026-09-15", "434000", "260000", "174000", ["lic-a", "lic-b"])],
    allocationIds: ["fx-1", "fx-2"],
    coverage: batchCoverage({ offset: 0, nextOffset: 2, pageSize: 2, allocationCount: 2 }),
  }))));
  assert.ok(scan.accept(parseDailyAllocationBatch(batch({
    source: "synthetic-fixture",
    daily: [batchRow("2026-09-16", "204000", "128000", "76000", ["lic-a", "lic-c"])],
    allocationIds: ["fx-3", "fx-4"],
    coverage: batchCoverage({ state: "complete", offset: 2, nextOffset: null, pageSize: 2, allocationCount: 4 }),
  }))));
  const merged = scan.finish();
  assert.equal(merged.source, "synthetic-fixture");
  assert.deepEqual(merged.daily.map(row => [row.date, row.licenseCount]), [["2026-09-15", 2], ["2026-09-16", 2]]);
});

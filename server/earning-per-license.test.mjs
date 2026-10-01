import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { createRequire } from "node:module";

const bundle = await build({
  stdin: { contents: "export * from './src/lib/earning-per-license';", resolveDir: process.cwd(), loader: "ts" },
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
  logLevel: "silent",
});
const compiled = { exports: {} };
new Function("require", "module", "exports", bundle.outputFiles[0].text)(createRequire(import.meta.url), compiled, compiled.exports);
const { averageEarningPerLicense, earningDaysForAverage, roundAverageToCents, settledAllocationsForAverage } = compiled.exports;

const now = new Date("2026-10-01T15:00:00.000Z");
const day = (date, earningsMicros, licenseCount, partial = false) => ({ date, earningsMicros, licenseCount, partial });

function windowOf(result, key) {
  return result.windows.find(entry => entry.key === key);
}

test("windows exclude the open UTC day and any partial day, then average license-days", () => {
  const result = averageEarningPerLicense([
    day("2026-10-01", 99_000_000n, 9),
    day("2026-09-30", 10_000_000n, 2),
    day("2026-09-29", null, null),
    day("2026-09-28", 0n, 4),
    day("2026-09-27", 6_000_000n, 0),
    day("2026-09-26", 4_000_000n, 1),
    day("2026-09-25", 2_000_000n, 1),
    day("2026-09-24", 2_000_000n, 1),
    day("2026-09-23", 2_000_000n, 1),
    day("2026-09-22", 8_000_000n, 2),
    day("2026-09-21", 50_000_000n, 5, true),
  ], now);

  const one = windowOf(result, "1D");
  assert.equal(result.empty, false);
  assert.deepEqual(one.dates, ["2026-09-30"]);
  assert.equal(one.earningsMicros, 10_000_000n);
  assert.equal(one.licenseDays, 2n);
  assert.equal(one.averageMicros, 5_000_000n);
  assert.equal(one.status, "ready");

  const three = windowOf(result, "3D");
  assert.deepEqual(three.dates, ["2026-09-27", "2026-09-28", "2026-09-30"]);
  assert.equal(three.earningsMicros, 16_000_000n);
  assert.equal(three.licenseDays, 6n);
  assert.equal(three.averageMicros, 2_670_000n);
  assert.equal(three.status, "ready");

  const seven = windowOf(result, "7D");
  assert.deepEqual(seven.dates, ["2026-09-23", "2026-09-24", "2026-09-25", "2026-09-26", "2026-09-27", "2026-09-28", "2026-09-30"]);
  assert.equal(seven.earningsMicros, 26_000_000n);
  assert.equal(seven.licenseDays, 10n);
  assert.equal(seven.averageMicros, 2_600_000n);
  assert.equal(seven.status, "ready");
  assert.ok(!seven.dates.includes("2026-09-22"));
  assert.ok(!seven.dates.includes("2026-09-21"));
  assert.ok(!seven.dates.includes("2026-10-01"));
});

test("a returned zero-earning day stays in the window and a gap does not add zero", () => {
  const withZero = averageEarningPerLicense([
    day("2026-09-30", 10_000_000n, 2),
    day("2026-09-29", 0n, 2),
  ], now);
  const three = windowOf(withZero, "3D");
  assert.equal(three.status, "partial");
  assert.deepEqual(three.dates, ["2026-09-29", "2026-09-30"]);
  assert.equal(three.earningsMicros, 10_000_000n);
  assert.equal(three.licenseDays, 4n);
  assert.equal(three.averageMicros, 2_500_000n);
  assert.equal(windowOf(withZero, "1D").averageMicros, 5_000_000n);

  const gapSkipped = averageEarningPerLicense([
    day("2026-09-30", 10_000_000n, 2),
    day("2026-09-29", null, 9),
    day("2026-09-28", 6_000_000n, 2),
  ], now);
  assert.deepEqual(windowOf(gapSkipped, "3D").dates, ["2026-09-28", "2026-09-30"]);
  assert.equal(windowOf(gapSkipped, "3D").licenseDays, 4n);
  assert.equal(windowOf(gapSkipped, "3D").status, "partial");
});

test("a zero license-day denominator is unavailable and no complete days is empty", () => {
  const unavailable = averageEarningPerLicense([
    day("2026-09-30", 4_000_000n, 0),
    day("2026-09-29", 0n, 0),
    day("2026-09-28", 1_000_000n, 0),
  ], now);
  assert.equal(unavailable.empty, false);
  for (const key of ["1D", "3D", "7D"]) {
    const window = windowOf(unavailable, key);
    assert.equal(window.status, "unavailable");
    assert.equal(window.averageMicros, null);
    assert.equal(window.licenseDays, 0n);
  }
  assert.equal(windowOf(unavailable, "7D").status, "unavailable");
  assert.equal(windowOf(unavailable, "7D").dayCount, 3);

  const empty = averageEarningPerLicense([
    day("2026-10-01", 8_000_000n, 4),
    day("2026-09-30", null, 3),
  ], now);
  assert.equal(empty.empty, true);
  assert.deepEqual(empty.windows.map(window => window.status), ["empty", "empty", "empty"]);
});

test("fewer than three or seven complete days label the longer windows partial", () => {
  const result = averageEarningPerLicense([
    day("2026-09-30", 3_000_000n, 1),
    day("2026-09-28", 3_000_000n, 1),
  ], now);
  assert.equal(windowOf(result, "1D").status, "ready");
  assert.equal(windowOf(result, "3D").status, "partial");
  assert.equal(windowOf(result, "3D").dayCount, 2);
  assert.equal(windowOf(result, "7D").status, "partial");
  assert.equal(windowOf(result, "7D").dayCount, 2);
  assert.equal(windowOf(result, "7D").averageMicros, 3_000_000n);
});

test("in-progress, partial, and failed allocation reads are not license-day sources", () => {
  const data = { daily: [], coverage: { state: "complete", basis: "completedAt-utc-day", fetchedAt: "2026-10-01T00:00:00.000Z", firstDate: "2026-09-30", lastDate: "2026-09-30", allocationCount: 0 } };
  assert.equal(settledAllocationsForAverage(null), null);
  assert.equal(settledAllocationsForAverage({ loading: true, error: null, partial: false, data }), null);
  assert.equal(settledAllocationsForAverage({ loading: false, error: null, partial: true, data }), null);
  assert.equal(settledAllocationsForAverage({ loading: false, error: "failed", partial: false, data: null }), null);
  assert.equal(settledAllocationsForAverage({ loading: false, error: null, partial: false, data }), data);
});

test("cent rounding uses the exact license-day quotient", () => {
  assert.equal(roundAverageToCents(15_000n, 2n), 10_000n);
  assert.equal(roundAverageToCents(20_000n, 3n), 10_000n);
  assert.equal(roundAverageToCents(10_000n, 3n), 0n);
  assert.equal(roundAverageToCents(-15_000n, 2n), -10_000n);
  assert.equal(roundAverageToCents(-1_000n, 2n), 0n);
  assert.equal(roundAverageToCents(5_000_000n, 0n), null);
});

test("allocation totals keep pending and true zeros; license-only totals do not", () => {
  const fetchedAt = "2026-10-01T12:00:00.000Z";
  const coverage = (firstDate, lastDate, allocationCount = 4) => ({
    state: "complete",
    basis: "completedAt-utc-day",
    fetchedAt,
    firstDate,
    lastDate,
    allocationCount,
  });
  const allocations = {
    source: "synthetic-fixture",
    daily: [
      { date: "2026-09-29", totalMicros: "1000000", unlockedMicros: "1000000", pendingMicros: "0", licenseCount: 2 },
      { date: "2026-10-01", totalMicros: "9000000", unlockedMicros: "1000000", pendingMicros: "8000000", licenseCount: 4 },
    ],
    coverage: coverage("2026-09-29", "2026-10-01"),
  };
  const fromAllocations = averageEarningPerLicense(earningDaysForAverage({
    daily: [{ date: "2026-09-29", amountMicros: "1" }, { date: "2026-09-30", amountMicros: "999" }],
    allocations,
  }), now);
  assert.deepEqual(windowOf(fromAllocations, "3D").dates, ["2026-09-29", "2026-09-30"]);
  assert.equal(windowOf(fromAllocations, "1D").dates[0], "2026-09-30");
  assert.equal(windowOf(fromAllocations, "1D").earningsMicros, 0n);
  assert.equal(windowOf(fromAllocations, "1D").status, "unavailable");
  assert.equal(windowOf(fromAllocations, "3D").earningsMicros, 1_000_000n);
  assert.equal(windowOf(fromAllocations, "3D").licenseDays, 2n);
  assert.equal(windowOf(fromAllocations, "3D").averageMicros, 500_000n);

  const pendingDay = {
    source: "synthetic-fixture",
    daily: [{ date: "2026-09-30", totalMicros: "1500000", unlockedMicros: "1000000", pendingMicros: "500000", licenseCount: 2 }],
    coverage: coverage("2026-09-30", "2026-09-30"),
  };
  const withPending = averageEarningPerLicense(earningDaysForAverage({ daily: [{ date: "2026-09-30", amountMicros: "1000000" }], allocations: pendingDay }), now);
  assert.equal(windowOf(withPending, "1D").earningsMicros, 1_500_000n);
  assert.equal(windowOf(withPending, "1D").averageMicros, 750_000n);

  const licensesOnly = {
    source: "synthetic-fixture",
    licensesOnly: true,
    daily: [
      { date: "2026-09-30", totalMicros: "0", unlockedMicros: "0", pendingMicros: "0", licenseCount: 2 },
      { date: "2026-09-29", totalMicros: "0", unlockedMicros: "0", pendingMicros: "0", licenseCount: 1 },
    ],
    coverage: coverage("2026-09-29", "2026-09-30"),
  };
  const joined = averageEarningPerLicense(earningDaysForAverage({
    daily: [
      { date: "2026-09-30", amountMicros: "4000000" },
      { date: "2026-09-28", amountMicros: "9000000" },
    ],
    allocations: licensesOnly,
  }), now);
  assert.deepEqual(windowOf(joined, "1D").dates, ["2026-09-30"]);
  assert.equal(windowOf(joined, "1D").earningsMicros, 4_000_000n);
  assert.equal(windowOf(joined, "1D").licenseDays, 2n);
  assert.equal(windowOf(joined, "3D").dayCount, 1);
  assert.equal(windowOf(joined, "3D").status, "partial");

  const staleRead = {
    source: "synthetic-fixture",
    daily: [
      { date: "2026-09-15", totalMicros: "400000", unlockedMicros: "400000", pendingMicros: "0", licenseCount: 1 },
      { date: "2026-09-16", totalMicros: "800000", unlockedMicros: "800000", pendingMicros: "0", licenseCount: 2 },
    ],
    coverage: { ...coverage("2026-09-15", "2026-09-16", 2), fetchedAt: "2026-09-16T18:00:00.000Z" },
  };
  const stale = averageEarningPerLicense(earningDaysForAverage({ allocations: staleRead }), now);
  assert.deepEqual(windowOf(stale, "1D").dates, ["2026-09-15"]);
  assert.equal(windowOf(stale, "1D").averageMicros, 400_000n);
});

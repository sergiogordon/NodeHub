import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { createRequire } from "node:module";

const bundle = await build({ stdin: { contents: "export * from './src/lib/insights-periods';", resolveDir: process.cwd(), loader: "ts" }, bundle: true, write: false, platform: "node", format: "cjs", logLevel: "silent" });
const compiled = { exports: {} };
new Function("require", "module", "exports", bundle.outputFiles[0].text)(createRequire(import.meta.url), compiled, compiled.exports);
const { compareRewardPeriods, buildScanInsights, DEFAULT_INSIGHT_THRESHOLDS } = compiled.exports;

const row = (date, amountMicros) => ({ date, amountMicros });

/** Fourteen consecutive UTC days ending 2026-09-14: $1/day, then $2/day. */
function filledDaily() {
  const rows = [];
  for (let day = 1; day <= 7; day += 1) rows.push(row(`2026-09-${String(day).padStart(2, "0")}`, "1000000"));
  for (let day = 8; day <= 14; day += 1) rows.push(row(`2026-09-${String(day).padStart(2, "0")}`, "2000000"));
  return rows;
}

const scanRow = (licenseId, ups7dMicros, extra = {}) => ({ licenseId, ups7dMicros, ...extra });

test("period comparison totals exact current and prior windows for the same length", () => {
  const comparisons = compareRewardPeriods(filledDaily(), "2026-09-14");
  assert.deepEqual(comparisons.map(entry => entry.key), ["1D", "7D", "30D", "90D"]);

  const [oneDay, sevenDay, thirtyDay] = comparisons;
  assert.equal(oneDay.availability, "available");
  assert.equal(oneDay.comparable, true);
  assert.equal(oneDay.currentMicros, 2000000n);
  assert.equal(oneDay.priorMicros, 2000000n);
  assert.equal(oneDay.deltaMicros, 0n);
  assert.equal(oneDay.deltaPercent, 0);
  assert.equal(oneDay.current.startDate, "2026-09-14");
  assert.equal(oneDay.prior.startDate, "2026-09-13");

  assert.equal(sevenDay.comparable, true);
  assert.equal(sevenDay.current.totalMicros, 14000000n);
  assert.equal(sevenDay.prior.totalMicros, 7000000n);
  assert.equal(sevenDay.deltaMicros, 7000000n);
  assert.equal(sevenDay.deltaPercent, 1);
  assert.deepEqual([sevenDay.current.startDate, sevenDay.current.endDate], ["2026-09-08", "2026-09-14"]);
  assert.deepEqual([sevenDay.prior.startDate, sevenDay.prior.endDate], ["2026-09-01", "2026-09-07"]);

  assert.equal(thirtyDay.comparable, false);
  assert.equal(thirtyDay.availability, "current-incomplete");
  assert.equal(thirtyDay.currentMicros, null);
  assert.equal(thirtyDay.deltaMicros, null);
  assert.equal(thirtyDay.deltaPercent, null);
  assert.equal(comparisons[3].availability, "current-incomplete");
});

test("period comparison withholds a delta instead of reading missing days as zero", () => {
  const missingDay = filledDaily().filter(entry => entry.date !== "2026-09-10");
  assert.equal(compareRewardPeriods(missingDay, "2026-09-14")[1].availability, "current-incomplete");

  const unknownAmount = filledDaily().map(entry => (entry.date === "2026-09-10" ? row(entry.date, null) : entry));
  assert.equal(compareRewardPeriods(unknownAmount, "2026-09-14")[1].availability, "current-incomplete");

  const duplicatedDay = [...filledDaily(), row("2026-09-09", "2000000")];
  assert.equal(compareRewardPeriods(duplicatedDay, "2026-09-14")[1].availability, "current-incomplete");

  const malformedDate = [...filledDaily(), row("2026-02-30", "5000000")];
  assert.equal(compareRewardPeriods(malformedDate, "2026-09-14")[1].comparable, true);

  assert.equal(compareRewardPeriods(filledDaily(), "not-a-day").every(entry => entry.availability === "invalid-anchor"), true);
  assert.equal(compareRewardPeriods(null, "2026-09-14").every(entry => entry.availability === "current-incomplete"), true);
});

test("period comparison withholds a share change when the prior window totalled zero", () => {
  const rows = [
    ...Array.from({ length: 7 }, (_, index) => row(`2026-09-${String(index + 1).padStart(2, "0")}`, "0")),
    ...Array.from({ length: 7 }, (_, index) => row(`2026-09-${String(index + 8).padStart(2, "0")}`, "2000000")),
  ];
  const sevenDay = compareRewardPeriods(rows, "2026-09-14")[1];
  assert.equal(sevenDay.availability, "prior-empty");
  assert.equal(sevenDay.comparable, true);
  assert.equal(sevenDay.deltaMicros, 14000000n);
  assert.equal(sevenDay.deltaPercent, null);
});

test("period comparison leaves the caller's rows untouched and ignores rows after the anchor", () => {
  const rows = filledDaily().reverse();
  const snapshot = rows.map(entry => entry.date);
  const comparisons = compareRewardPeriods([...rows, row("2026-09-20", "99999999999")], "2026-09-14");
  assert.deepEqual(rows.map(entry => entry.date), snapshot);
  assert.equal(comparisons[1].currentMicros, 14000000n);
  assert.equal(comparisons[1].priorMicros, 7000000n);
});

test("scan analysis is withheld until the caller states the scan is complete", () => {
  const partial = buildScanInsights([scanRow("lic-1", 5000)], false);
  assert.equal(partial.complete, false);
  assert.equal(partial.scannedLicenses, 0);
  assert.equal(partial.concentration, null);
  assert.equal(partial.rankings, null);
  assert.equal(partial.exceptions, null);
});

test("complete-scan concentration and rankings derive from returned rows only", () => {
  const rows = [
    scanRow("lic-1", 100000000, { alias: "n1", uptime7d: 0.9 }),
    scanRow("lic-2", 50000000, { alias: "n2", uptime7d: 0.75 }),
    scanRow("lic-3", 30000000, { alias: "n3", uptime7d: null, flagged: true }),
    scanRow("lic-4", 20000000, { alias: "n4", uptime7d: 0.4 }),
    scanRow("lic-5", 10000000, { alias: "n5", uptime7d: 0.95, leased: true, bound: false }),
    scanRow("lic-6", 0, { alias: "n6", uptime7d: 0.55 }),
    scanRow("lic-7", 0, { alias: "n7", uptime7d: null }),
    scanRow("lic-8", 100000000, { alias: "n8", uptime7d: 0.8 }),
  ];
  const scan = buildScanInsights(rows, true, { totalLicenses: 8, observedAt: "2026-09-14T06:00:00.000Z" });
  assert.equal(scan.complete, true);
  assert.equal(scan.scannedLicenses, 8);
  assert.equal(scan.observedAt, "2026-09-14T06:00:00.000Z");

  const concentration = scan.concentration;
  assert.equal(concentration.knownRewardRows, 8);
  assert.equal(concentration.unknownRewardRows, 0);
  assert.equal(concentration.totalRewardsMicros, 310000000n);
  assert.equal(concentration.topCount, 5);
  assert.equal(concentration.topRewardsMicros, 300000000n);
  assert.equal(concentration.topShareRatio, 0.967741);
  assert.equal(concentration.earningLicenses, 6);
  assert.equal(concentration.zeroRewardLicenses, 2);
  assert.equal(concentration.medianRewardsMicros, 25000000n);
  assert.equal(concentration.largest.label, "n1");

  assert.deepEqual(scan.rankings.topRewards.map(entry => entry.label), ["n1", "n8", "n2", "n3", "n4"]);
  assert.deepEqual(scan.rankings.bottomRewards.map(entry => entry.label), ["n6", "n7", "n5", "n4", "n3"]);
  assert.deepEqual(scan.rankings.lowestUptime.map(entry => entry.label), ["n4", "n6", "n2", "n8", "n1"]);
  assert.deepEqual(scan.rankings.highestUptime.map(entry => entry.label), ["n5", "n1", "n8", "n2", "n6"]);

  assert.deepEqual(scan.exceptions.counts, { flagged: 1, "leased-not-bound": 1, "low-uptime": 2, "zero-rewards": 2 });
  assert.deepEqual(scan.exceptions.entries.map(entry => [entry.kind, entry.label]), [
    ["flagged", "n3"],
    ["leased-not-bound", "n5"],
    ["low-uptime", "n6"],
    ["low-uptime", "n4"],
    ["zero-rewards", "n6"],
    ["zero-rewards", "n7"],
  ]);
  assert.equal(scan.exceptions.entries[0].evidence, "licensePerformance.flagged");
  assert.equal(scan.exceptions.truncated, false);
});

test("one unusable reward value withholds every scan total but keeps the ranked rows", () => {
  const rows = [scanRow("lic-1", 100000000), scanRow("lic-2", 50000000), scanRow("lic-3", null), scanRow("lic-4", 25000000)];
  const scan = buildScanInsights(rows, true, { thresholds: { minScanLicenses: 2 } });
  assert.equal(scan.concentration.unknownRewardRows, 1);
  assert.equal(scan.concentration.knownRewardRows, 3);
  assert.equal(scan.concentration.totalRewardsMicros, null);
  assert.equal(scan.concentration.topShareRatio, null);
  assert.equal(scan.concentration.medianRewardsMicros, null);
  assert.equal(scan.concentration.earningLicenses, null);
  assert.equal(scan.concentration.zeroRewardLicenses, null);
  assert.equal(scan.concentration.largest.label, "lic-1");
  for (const ranked of [scan.rankings.topRewards, scan.rankings.bottomRewards]) assert.ok(ranked.every(entry => entry.licenseId !== "lic-3"));
});

test("scan rows without a license id are skipped and exception lists stay capped", () => {
  const rows = [scanRow("", 1000), scanRow(null, 1000), { ups7dMicros: 1000 }];
  const empty = buildScanInsights(rows, true);
  assert.equal(empty.scannedLicenses, 0);
  assert.equal(empty.concentration.totalRewardsMicros, null);
  assert.equal(empty.concentration.largest, null);

  const many = Array.from({ length: 6 }, (_, index) => scanRow(`lic-${index}`, 0, { alias: `n${index}` }));
  const capped = buildScanInsights(many, true, { thresholds: { exceptionLimit: 2 } });
  assert.equal(capped.exceptions.counts["zero-rewards"], 6);
  assert.deepEqual(capped.exceptions.entries.map(entry => entry.label), ["n0", "n1"]);
  assert.equal(capped.exceptions.truncated, true);
});

test("threshold overrides replace only the named defaults", () => {
  const rows = [scanRow("lic-1", 100), scanRow("lic-2", 100), scanRow("lic-3", 100)];
  const scan = buildScanInsights(rows, true, { thresholds: { topShareCount: 1 } });
  assert.equal(scan.concentration.topCount, 1);
  assert.equal(scan.concentration.topShareRatio, 0.333333);
  assert.equal(DEFAULT_INSIGHT_THRESHOLDS.topShareCount, 5);
});


test("unknown rewards stay nullable in uptime rankings and exceptions, never rank as zero", () => {
  const scan = buildScanInsights([scanRow("unknown", null, { uptime7d: 0.2, flagged: true }), scanRow("zero", 0, { uptime7d: 0.4 })], true);
  assert.deepEqual(scan.rankings.topRewards.map(row => row.licenseId), ["zero"]);
  assert.equal(scan.rankings.lowestUptime.find(row => row.licenseId === "unknown").rewardsMicros, null);
  assert.equal(scan.exceptions.entries.find(row => row.licenseId === "unknown").rewardsMicros, null);
  assert.equal(scan.exceptions.counts["zero-rewards"], 1);
});

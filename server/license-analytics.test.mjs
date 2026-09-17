import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { createRequire } from "node:module";

const bundle = await build({ stdin: { contents: "export * from './src/lib/license-analytics';", resolveDir: process.cwd(), loader: "ts" }, bundle: true, write: false, platform: "node", format: "cjs", logLevel: "silent" });
const compiled = { exports: {} };
new Function("require", "module", "exports", bundle.outputFiles[0].text)(createRequire(import.meta.url), compiled, compiled.exports);
const { buildLicenseAnalytics, buildLicenseWindowAnalytics } = compiled.exports;

const row = (date, amountMicros, uptime = 0.5, allocationCount = 1) => ({ date, amountMicros, uptime, allocationCount });

test("license analytics derives exact reward totals and sparse-day metrics", () => {
  const result = buildLicenseAnalytics([
    row("2026-09-01", "15000", 0.5, 2),
    row("2026-09-02", "25000", 1, 3),
    row("2026-09-04", "0", 0, 1),
    row("2026-09-05", "5000", null, 4),
  ]);
  assert.equal(result.returnedDays, 4);
  assert.equal(result.rewardDays, 3);
  assert.equal(result.totalRewardsMicros, 45000n);
  assert.equal(result.averageRewardsMicros, 11250n);
  assert.equal(result.averageRewardsPerEarningDayMicros, 15000n);
  assert.equal(result.bestDay.date, "2026-09-02");
  assert.equal(result.worstDay.date, "2026-09-04");
  assert.equal(result.uptimeDays, 3);
  assert.equal(result.averageUptime, 0.5);
  assert.equal(result.bestUptime, 1);
  assert.equal(result.worstUptime, 0);
  assert.equal(result.uptimeCoverage, 0.75);
  assert.equal(result.totalAllocations, 10);
  assert.equal(result.averageAllocations, 2.5);
  assert.equal(result.currentEarningStreak, 1);
  assert.equal(result.longestEarningStreak, 2);
  assert.deepEqual(result.topDays.map(day => day.date), ["2026-09-02", "2026-09-01", "2026-09-05", "2026-09-04"]);
});

test("license analytics does not treat missing or malformed rows as zero", () => {
  const result = buildLicenseAnalytics([
    row("2026-09-01", "1000000", 0.8, 1),
    row("2026-09-02", "not-an-integer", 0.9, 1),
    row("2026-09-03", "2000000", NaN, 1),
    row("2026-02-30", "3000000", 0.9, 1),
  ]);
  assert.equal(result.returnedDays, 2);
  assert.equal(result.totalRewardsMicros, 3000000n);
  assert.equal(result.averageRewardsPerEarningDayMicros, 1500000n);
  assert.equal(result.uptimeDays, 1);
  assert.equal(result.currentEarningStreak, 1);
  assert.equal(result.longestEarningStreak, 1);
});

test("negative reward averages round away from zero at the half micro", () => {
  const result = buildLicenseAnalytics([row("2026-09-01", "-1"), row("2026-09-02", "0")]);
  assert.equal(result.averageRewardsMicros, -1n);
});

test("license window comparisons require a returned record for every window day", () => {
  const windows = buildLicenseWindowAnalytics([
    row("2026-09-01", "15000", 0.5, 2),
    row("2026-09-02", "25000", 1, 3),
    row("2026-09-04", "0", 0, 1),
    row("2026-09-05", "5000", null, 4),
  ], "2026-09-05", 30);
  assert.deepEqual(windows.map(window => window.label), ["1D · UTC", "7D", "30D"]);
  assert.equal(windows[0].analytics?.totalRewardsMicros, 5000n);
  assert.equal(windows[0].analytics?.rewardDays, 1);
  assert.equal(windows[1].analytics, null);
  assert.equal(windows[2].analytics, null);

  const complete = buildLicenseWindowAnalytics([
    row("2026-08-30", "0", 0.4, 0),
    row("2026-08-31", "0", 0.4, 0),
    row("2026-09-01", "15000", 0.5, 2),
    row("2026-09-02", "25000", 1, 3),
    row("2026-09-03", "0", 0.9, 1),
    row("2026-09-04", "0", 0, 1),
    row("2026-09-05", "5000", null, 4),
  ], "2026-09-05", 7);
  assert.equal(complete[0].analytics?.totalRewardsMicros, 5000n);
  assert.equal(complete[1].analytics?.totalRewardsMicros, 45000n);
  assert.equal(complete[2].analytics, null);

  const dropped = buildLicenseWindowAnalytics([row("2026-09-05", "not-an-integer")], "2026-09-05", 1);
  assert.equal(dropped[0].analytics, null);
  assert.equal(buildLicenseWindowAnalytics([], "2026-09-05", 7)[2].analytics, null);
});

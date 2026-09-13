import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { createRequire } from "node:module";

const bundle = await build({ stdin: { contents: "export * from './src/lib/earning-license-series';", resolveDir: process.cwd(), loader: "ts" }, bundle: true, write: false, platform: "node", format: "cjs", logLevel: "silent" });
const compiled = { exports: {} };
new Function("require", "module", "exports", bundle.outputFiles[0].text)(createRequire(import.meta.url), compiled, compiled.exports);
const { observedHistoryWindow } = compiled.exports;

const points = [
  { date: "2026-09-01", observedAt: "2026-09-01T12:00:00Z", rewardsMicros: 1n, licenseCount: 3 },
  { date: "2026-09-05", observedAt: "2026-09-05T12:00:00Z", rewardsMicros: 2n, licenseCount: 4 },
  { date: "2026-09-10", observedAt: "2026-09-10T12:00:00Z", rewardsMicros: 3n, licenseCount: 5 },
];

test("earning-license history windows preserve UTC bounds and scan gaps", () => {
  const oneDay = observedHistoryWindow(points, "24H", "2026-09-10");
  assert.deepEqual(oneDay.points.map(point => point.date), ["2026-09-10"]);
  assert.equal(oneDay.startDate, "2026-09-10");
  assert.equal(oneDay.endDate, "2026-09-10");
  const sevenDays = observedHistoryWindow(points, "7D", "2026-09-10");
  assert.deepEqual(sevenDays.points.map(point => point.date), ["2026-09-05", "2026-09-10"]);
  assert.equal(sevenDays.startDate, "2026-09-04");
  assert.equal(sevenDays.endDate, "2026-09-10");
  assert.deepEqual(observedHistoryWindow(points, "30D", "2026-09-10").points.map(point => point.date), ["2026-09-01", "2026-09-05", "2026-09-10"]);
});

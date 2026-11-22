import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { build } from "esbuild";

const bundle = await build({ stdin: { contents: "export * from './src/lib/license-day-rewards';", resolveDir: process.cwd(), loader: "ts" }, bundle: true, write: false, platform: "node", format: "cjs", external: ["react"] });
const compiled = { exports: {} };
new Function("require", "module", "exports", bundle.outputFiles[0].text)(createRequire(import.meta.url), compiled, compiled.exports);
const { lastFullDayRewards, withDayRewards } = compiled.exports;

const now = Date.parse("2026-11-22T15:00:00.000Z");
let next = 0;
const row = (licenseId, completedAt, amountMicros, extra = {}) => ({ id: `a${next += 1}`, type: "license_owner", licenseId, createdAt: completedAt, completedAt, amountMicros, ...extra });
const page = (allocations, extra = {}) => ({ state: "ready", allocations, totalCount: allocations.length, truncated: false, ...extra });

test("the last full day sums each license and ignores the open UTC day", () => {
  const result = lastFullDayRewards(page([row("a", "2026-11-22T00:00:00.000Z", "900"), row("a", "2026-11-21T23:59:59.999Z", "100"), row("a", "2026-11-21T00:00:00.000Z", "50"), row("b", "2026-11-21T09:00:00.000Z", "7"), row("c", "2026-11-20T09:00:00.000Z", "500")]), now);
  assert.equal(result.date, "2026-11-21");
  assert.deepEqual([...result.byLicense], [["a", 150], ["b", 7]]);
  assert.deepEqual(withDayRewards([{ licenseId: "a", ups24hMicros: 0 }, { licenseId: "c", ups24hMicros: 3 }], result).map(item => item.ups24hMicros), [150, 0]);
});

test("a day with no positive record falls back to the previous recorded day", () => {
  assert.equal(lastFullDayRewards(page([row("a", "2026-11-21T09:00:00.000Z", "0"), row("a", "2026-11-20T09:00:00.000Z", "5")]), now).date, "2026-11-20");
});

test("a row without completion uses its creation date and a repeated row counts once", () => {
  const pending = row("a", "2026-11-21T09:00:00.000Z", "5", { completedAt: null });
  assert.deepEqual([...lastFullDayRewards(page([pending, pending]), now).byLicense], [["a", 5]]);
});

test("incomplete evidence never becomes a day", () => {
  const rows = [row("a", "2026-11-21T09:00:00.000Z", "5")];
  assert.equal(lastFullDayRewards(page(rows, { state: "building" }), now), null);
  assert.equal(lastFullDayRewards(page(rows, { truncated: true }), now), null);
  assert.equal(lastFullDayRewards(page(rows, { totalCount: 2 }), now), null);
  assert.equal(lastFullDayRewards(page([row("a", "2026-11-21T09:00:00.000Z", null)]), now), null);
  assert.equal(lastFullDayRewards(page([row("a", "2026-11-10T09:00:00.000Z", "5")]), now), null);
  const rowsIn = [{ licenseId: "a", ups24hMicros: 9 }];
  assert.equal(withDayRewards(rowsIn, null), rowsIn);
});

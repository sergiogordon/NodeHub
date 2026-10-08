import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
const bundle = await build({ entryPoints: ["src/lib/insights-summary.ts"], bundle: true, write: false, platform: "node", format: "esm" });
const { returnedRewardSummary } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString("base64")}`);

test("all returned rewards preserve exact signed amounts and disclose the record span, including gaps", () => {
  assert.deepEqual(returnedRewardSummary([
    { date: "2026-10-08", amountMicros: "9007199254740993000" },
    { date: "2026-10-01", amountMicros: "-5" },
  ]), { total: 9007199254740992995n, count: 2, start: "2026-10-01", end: "2026-10-08" });
});
test("all returned rewards withhold ambiguous, invalid, or missing records", () => {
  for (const rows of [[], [{ date: "invalid", amountMicros: "1" }], [{ date: "2026-10-01", amountMicros: null }], [{ date: "2026-10-01", amountMicros: "bad" }], [{ date: "2026-10-01", amountMicros: "1" }, { date: "2026-10-01", amountMicros: "2" }]]) {
    assert.equal(returnedRewardSummary(rows), null);
  }
});

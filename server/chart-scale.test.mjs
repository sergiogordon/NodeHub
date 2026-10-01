import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { createRequire } from "node:module";

const bundle = await build({ stdin: { contents: "export * from './src/lib/reward-format'; export * from './src/lib/chart-scale';", resolveDir: process.cwd(), loader: "ts" }, bundle: true, write: false, platform: "node", format: "cjs", logLevel: "silent" });
const compiled = { exports: {} };
new Function("require", "module", "exports", bundle.outputFiles[0].text)(createRequire(import.meta.url), compiled, compiled.exports);
const { formatBarValueUsd, pickValueLabels, placeValueLabels, niceMicrosTicks } = compiled.exports;

test("bar value labels are compact, exact-scaled, and never claim false precision", () => {
  assert.equal(formatBarValueUsd("494080000"), "$494");
  assert.equal(formatBarValueUsd("6220000"), "$6.22");
  assert.equal(formatBarValueUsd("1234567890"), "$1.2k");
  assert.equal(formatBarValueUsd("14011320000"), "$14k");
  assert.equal(formatBarValueUsd("999600000"), "$1k");
  assert.equal(formatBarValueUsd("123456000000"), "$123k");
  assert.equal(formatBarValueUsd("2500000000000"), "$2.5M");
  assert.equal(formatBarValueUsd("-3000000"), "−$3.00");
  assert.equal(formatBarValueUsd("1"), "$0.00");
  assert.equal(formatBarValueUsd(null), "—");
  assert.doesNotMatch(formatBarValueUsd("9007199254740993123456"), /NaN|Infinity|e\+/);
});

test("value labels show on every bar only when none would overlap", () => {
  const items = (count, spacing, text = "$494") => Array.from({ length: count }, (_, index) => ({ x: index * spacing, y: 100 - index, text, value: index === 3 ? 900 : 100 + index }));
  // Seven bars with roomy slots keep every label at full size.
  const roomy = pickValueLabels(items(7, 60));
  assert.equal(roomy.shown.size, 7);
  assert.equal(roomy.fontSize, 11);
  // Seven bars at a 375px width (~33px slots) still show every label, one size down.
  const narrow = pickValueLabels(items(7, 33));
  assert.equal(narrow.shown.size, 7);
  assert.equal(narrow.fontSize, 10);
  // Thirty dense bars keep the latest and the maximum, then thin by stride.
  const dense = pickValueLabels(items(30, 12));
  assert.ok(dense.shown.has(29), "latest bar keeps its label");
  assert.ok(dense.shown.has(3), "maximum bar keeps its label");
  assert.ok(dense.shown.size < 30 && dense.shown.size > 3);
  const shown = [...dense.shown].sort((a, b) => a - b);
  for (let index = 1; index < shown.length; index++) assert.ok((shown[index] - shown[index - 1]) * 12 >= 4 * 11 * 0.6 + 2 + 12, "labels never overlap or crowd");
  // A label is lifted above any taller neighbour its text spans.
  assert.ok(dense.ys[29] <= 100 - 28, "latest label clears the taller bars beside it");
  // The active bar is always labelled and displaces a colliding neighbour.
  const active = pickValueLabels(items(30, 12), 28);
  assert.ok(active.shown.has(28));
  assert.ok(!active.shown.has(29));
  assert.equal(pickValueLabels([]).shown.size, 0);
});

test("thinning keeps a maximum that sits on the bar next to the latest", () => {
  const items = Array.from({ length: 20 }, (_, index) => ({ x: index * 8, y: 90, text: "$494", value: index === 18 ? 900 : 100 }));
  const placed = pickValueLabels(items);
  assert.ok(placed.shown.has(19), "latest bar keeps its label");
  assert.ok(placed.shown.has(18), "maximum beside the latest keeps its label");
  assert.ok(Math.abs(placed.ys[18] - placed.ys[19]) >= placed.fontSize, "the two labels sit on different rows");
});

test("labels move off a crossing line and stay inside the chart", () => {
  const items = [
    { x: 4, y: 50, text: "$494", value: 20 },
    { x: 80, y: 50, text: "$12", value: 12 },
    { x: 220, y: 90, text: "$4", value: 4 },
  ];
  const line = [{ x: 0, y: 48 }, { x: 240, y: 48 }];
  const placed = placeValueLabels(items, null, { bounds: { minX: 0, maxX: 200, minY: 4, maxY: 160 }, line });
  const half = text => text.length * 11 * 0.6 / 2 + 1;
  for (const index of placed.shown) {
    assert.ok(placed.xs[index] - half(items[index].text) >= -0.5, "label stays inside the left edge");
    assert.ok(placed.xs[index] + half(items[index].text) <= 200.5, "label stays inside the right edge");
  }
  assert.ok(placed.ys[1] + 6 < 48, "a label that the line crosses lifts above it");
  assert.equal(placed.ys[2], 90, "a label the line misses stays above its bar");
});

test("micros ticks stay round, cover the data, and include zero", () => {
  const ticks = niceMicrosTicks(0n, 494080000n);
  assert.equal(ticks.min, 0n);
  assert.ok(ticks.max >= 494080000n);
  assert.equal(ticks.ticks[0], 0n);
  const negative = niceMicrosTicks(-500000n, 0n);
  assert.ok(negative.min <= -500000n && negative.max === 0n);
});

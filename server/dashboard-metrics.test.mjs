import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { build } from "esbuild";

// The widget registry and every metric card are the same module the browser
// compiles, so a registry change cannot pass here while the dashboard renders
// something else.
const bundle = await build({
  stdin: {
    contents: "export * from './src/lib/dashboard-metrics';\nexport * from './src/lib/dashboard-schema.mjs';\nexport * from './src/lib/uptime-format';\nexport * from './src/lib/reward-format';",
    resolveDir: process.cwd(),
    loader: "ts",
  },
  bundle: true, write: false, platform: "node", format: "cjs", logLevel: "silent",
});
const compiled = { exports: {} };
new Function("require", "module", "exports", bundle.outputFiles[0].text)(createRequire(import.meta.url), compiled, compiled.exports);
const {
  metricValue, rewardBalanceItems, rewardDefinitions, scopedPerformance, scopeHref,
  rewardField, inventoryComplete, observationLabel,
  defaultLayouts, newWidget, templateWidgets, MAX_WIDGETS, validateLayouts,
  formatRewardsUsd, formatUptime,
} = compiled.exports;

const summary = (overrides = {}) => ({
  source: "upstream", fetchedAt: "2026-09-22T03:12:00.000Z",
  token: { symbol: "UP", decimals: 6 },
  balanceMicros: "1234567", pendingMicros: "0", recordedMicros: "9999999",
  rewardWindows: { todayMicros: "0", thisWeekMicros: "1500000", last7DaysMicros: "7500000" },
  daily: [], withdrawals: [],
  licenseSummary: { totalLicensesCount: 8, activeLicensesCount: 5, leasedLicensesCount: 4, boundLicensesCount: 3, recentlyValidLicensesCount: 2 },
  bridge: { transitAssetCount: 1 },
  ...overrides,
});
const row = (id, overrides = {}) => ({
  licenseId: id, nodeId: "node-1", alias: null, groups: [{ id: "group-1", name: "Group one" }],
  leased: false, bound: true, flagged: false, uptime7d: 0.9,
  ups24hMicros: 100, ups7dMicros: 1000, ups30dMicros: 5000, upsAllMicros: 9000, ...overrides,
});
const scan = (rows, overrides = {}) => ({
  source: "upstream", totalLicenses: rows.length, coverage: "complete",
  startedAt: "2026-09-22T03:00:00.000Z", fetchedAt: "2026-09-22T03:12:00.000Z", rows,
  metadataCoverage: { groups: "complete" }, ...overrides,
});
const widget = (type, patch = {}) => ({ ...newWidget(type, "widget-1"), ...patch });

test("the default Overview leads with reward balances and keeps misleading fleet signals off the main view", () => {
  assert.deepEqual(defaultLayouts().dashboards[0].widgets.map(item => item.type),
    ["available", "pending", "recorded", "total-rewards", "earning-per-license", "fleet-summary", "reward-history", "earning", "attention"]);
  assert.deepEqual(rewardDefinitions.map(def => def.label),
    ["Available rewards", "Pending rewards", "Lifetime recorded rewards"]);
});

test("Overview and Rewards render the same balance definitions and formatting", () => {
  const items = rewardBalanceItems(summary(), []);
  assert.deepEqual(items.map(item => item.label), rewardDefinitions.map(def => def.label));
  assert.equal(items[0].value, formatRewardsUsd("1234567"));
  assert.equal(items[1].value, formatRewardsUsd("0"));
  assert.equal(items[2].value, formatRewardsUsd("9999999"));
  // Rounding stays a display concern: the source micro amount is never mutated.
  assert.equal(items[0].value, "$1.23");
  assert.equal(items[2].value, "$10.00");
  assert.deepEqual(items[2].details, ["USD · before withdrawal fees", "Recorded, not necessarily paid"]);
  const rewards = rewardBalanceItems(summary(), ["rewards.allocations-summary"]);
  assert.equal(rewards[1].value, "—");
  assert.equal(rewards[1].details[0], "Temporarily unavailable");
  assert.equal(rewards[0].value, "$1.23");
  // Both surfaces call the shared definitions instead of repeating the labels.
  assert.match(readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8"), /items=\{rewardBalanceItems\(data, missing\)\}/);
  assert.match(readFileSync(new URL("../src/components/dashboard-widgets.tsx", import.meta.url), "utf8"), /metricValue\(widget, context\.data, context\.missing, context\.fleet\?\.data\)/);
});

test("a zero balance is a value and a missing source is unavailable", () => {
  const zero = metricValue(widget("pending"), summary({ pendingMicros: "0" }), []);
  assert.equal(zero.value, "$0.00"); assert.equal(zero.unavailable, false);
  for (const missing of [["rewards.allocations-summary"], []]) {
    const data = missing.length ? summary() : summary({ pendingMicros: null });
    const unavailable = metricValue(widget("pending"), data, missing);
    assert.equal(unavailable.value, "—");
    assert.equal(unavailable.unavailable, true);
    assert.equal(unavailable.detail, "Temporarily unavailable");
  }
  const window = metricValue(widget("today"), summary({ rewardWindows: undefined }), []);
  assert.equal(window.value, "—"); assert.equal(window.unavailable, true);
  const unposted = metricValue(widget("today"), summary(), []);
  assert.equal(unposted.value, "Not posted yet");
  assert.equal(unposted.unavailable, false);
  assert.equal(metricValue(widget("today"), summary({ rewardWindows: { todayMicros: "2500000", thisWeekMicros: "1", last7DaysMicros: "1" } }), []).value, "$2.50");
  const stringMicros = metricValue(widget("fleet-rewards"), summary(), [], scan([row("l1", { ups7dMicros: "1500000" }), row("l2", { ups7dMicros: "0", uptime7d: "0.40" })]));
  assert.equal(stringMicros.value, formatRewardsUsd(1500000n));
  assert.equal(metricValue(widget("uptime-lowest"), summary(), [], scan([row("l1", { uptime7d: "0.40" })])).value, formatUptime("0.40"));
  const fleet = metricValue(widget("fleet-rewards"), summary({ licenseSummary: null }), []);
  assert.equal(fleet.value, "—"); assert.equal(fleet.detail, "Refresh fleet to load a complete analysis.");
});

test("a single provider page is never presented as a complete fleet analysis", () => {
  const page = scan([row("l1"), row("l2")], { totalLicenses: 8 });
  assert.equal(scopedPerformance(widget("fleet-count"), page).rows, null);
  assert.match(scopedPerformance(widget("fleet-count"), page).reason, /complete analysis/);
  const partial = scan([row("l1")], { coverage: "partial" });
  assert.equal(scopedPerformance(widget("fleet-count"), partial).rows, null);
  const duplicated = scan([row("l1"), row("l1")]);
  assert.equal(scopedPerformance(widget("fleet-count"), duplicated).rows, null);
  const anonymous = scan([row("l1"), row(undefined)]);
  assert.equal(scopedPerformance(widget("fleet-count"), anonymous).rows, null);
});

test("group widgets refuse partial group metadata and report missing observations", () => {
  const scoped = widget("fleet-count", { scope: { kind: "group", id: "group-1" } });
  const partialGroups = scan([row("l1")], { metadataCoverage: { groups: "partial", code: "GROUPS_UNAVAILABLE" } });
  const partial = scopedPerformance(scoped, partialGroups);
  assert.equal(partial.rows, null);
  assert.match(partial.reason, /Group membership is incomplete/);
  const ungrouped = scopedPerformance(scoped, scan([row("l1", { groups: null })]));
  assert.equal(ungrouped.rows, null);
  const flagged = scopedPerformance({ ...scoped, status: "flagged" }, scan([row("l1", { flagged: undefined })]));
  assert.equal(flagged.rows, null);
  assert.match(flagged.reason, /missing observations/);
});

test("scopes filter by stable identity and a removed entity is explicitly unavailable", () => {
  const rows = [row("l1", { nodeId: "node-1" }), row("l2", { nodeId: "node-2", groups: [{ id: "group-2", name: "Group two" }] }), row("l3", { ups7dMicros: 0 })];
  const data = scan(rows);
  assert.equal(scopedPerformance(widget("fleet-count"), data).rows.length, 3);
  assert.deepEqual(scopedPerformance(widget("fleet-count", { scope: { kind: "node", id: "node-2" } }), data).rows.map(item => item.licenseId), ["l2"]);
  assert.deepEqual(scopedPerformance(widget("fleet-count", { scope: { kind: "group", id: "group-2" } }), data).rows.map(item => item.licenseId), ["l2"]);
  const removed = scopedPerformance(widget("fleet-count", { scope: { kind: "license", id: "l9" } }), data);
  assert.equal(removed.rows, null);
  assert.match(removed.reason, /no longer available/);
  assert.equal(metricValue(widget("fleet-count", { scope: { kind: "license", id: "l9" } }), summary(), [], data).unavailable, true);
});

test("fleet totals, earning counts and uptime keep zero distinct from unavailable", () => {
  const rows = [row("l1", { ups7dMicros: 1500, uptime7d: 0.9 }), row("l2", { ups7dMicros: 0, uptime7d: 0.4, flagged: true })];
  const data = scan(rows);
  const rewards = metricValue(widget("fleet-rewards"), summary(), [], data);
  assert.equal(rewards.value, formatRewardsUsd(1500n));
  assert.equal(rewards.unavailable, false);
  assert.equal(rewards.detail, "7D · 2 licenses in scope");
  const zero = metricValue(widget("fleet-rewards"), summary(), [], scan([row("l1", { ups7dMicros: 0 })]));
  assert.equal(zero.value, "$0.00"); assert.equal(zero.unavailable, false);
  const incomplete = metricValue(widget("fleet-rewards"), summary(), [], scan([row("l1", { ups7dMicros: null })]));
  assert.equal(incomplete.value, "—"); assert.equal(incomplete.unavailable, true);
  assert.equal(metricValue(widget("earning"), summary(), [], data).value, "1");
  assert.equal(rewardField("24H"), "ups24hMicros");
  assert.equal(rewardField("30D"), "ups30dMicros");
  assert.equal(rewardField("All"), "upsAllMicros");
  assert.equal(rewardField(), "ups7dMicros");
  const lowest = metricValue(widget("uptime-lowest"), summary(), [], data);
  assert.equal(lowest.value, formatUptime(0.4));
  assert.equal(lowest.unavailable, false);
  const best = metricValue(widget("uptime-best"), summary(), [], data);
  assert.equal(best.value, formatUptime(0.9));
  const average = metricValue(widget("uptime-average"), summary(), [], data);
  assert.equal(average.value, formatUptime(0.65));
  const noObservations = metricValue(widget("uptime-average"), summary(), [], scan([row("l1", { uptime7d: null })]));
  assert.equal(noObservations.value, "—");
  assert.equal(noObservations.unavailable, true);
  const outOfRange = metricValue(widget("uptime-average"), summary(), [], scan([row("l1", { uptime7d: 42 })]));
  assert.equal(outOfRange.value, "—");
});

test("drill-down links carry entity and filter context without workspace focus", () => {
  assert.equal(scopeHref(widget("fleet-count")), "#/nodes");
  assert.equal(scopeHref(widget("fleet-count", { scope: { kind: "license", id: "l1" } })), "#/nodes?license=l1");
  assert.equal(scopeHref(widget("fleet-count", { scope: { kind: "node", id: "node-1" } })), "#/nodes?q=node-1");
  assert.equal(scopeHref(widget("fleet-count", { scope: { kind: "group", id: "group-1" } })), "#/nodes");
  assert.equal(scopeHref(widget("fleet-count", { scope: { kind: "group", id: "group-1" }, status: "flagged" })), "#/nodes?filter=flagged");
});

test("inventory completeness and observation labels fail closed", () => {
  assert.equal(inventoryComplete({ coverage: { state: "complete", detailsComplete: true } }), true);
  assert.equal(inventoryComplete({ coverage: { state: "complete", detailsComplete: false } }), false);
  assert.equal(inventoryComplete({ coverage: { state: "partial" } }), false);
  assert.equal(inventoryComplete(null), false);
  assert.match(observationLabel("2026-09-22T03:12:00.000Z"), /UTC$/);
  assert.equal(observationLabel("not-a-date"), "Observation time unavailable");
  assert.equal(observationLabel(null), "Observation time unavailable");
});

test("earning-per-license period defaults to 1D and stays on the card that set it", () => {
  const config = defaultLayouts();
  const first = newWidget("earning-per-license", "card-a");
  const second = newWidget("earning-per-license", "card-b");
  assert.equal(first.range, "1D");
  assert.equal(second.range, "1D");
  first.range = "7D";
  second.range = "3D";
  config.dashboards[0].widgets.push(first, second);
  const saved = validateLayouts(config);
  assert.deepEqual(saved.dashboards[0].widgets.filter(item => item.type === "earning-per-license").map(item => item.range), ["1D", "7D", "3D"]);
  const rejected = defaultLayouts();
  rejected.dashboards[0].widgets.push({ ...newWidget("earning-per-license", "card-c"), range: "30D" });
  assert.throws(() => validateLayouts(rejected));
});

test("every starter template stays inside the widget ceiling and validates", () => {
  for (const template of ["main", "rewards", "fleet"]) {
    const widgets = templateWidgets(template);
    assert.ok(widgets.length <= MAX_WIDGETS);
    const config = defaultLayouts();
    config.dashboards[0].widgets = widgets;
    assert.doesNotThrow(() => validateLayouts(config));
    assert.equal(new Set(widgets.map(item => item.id)).size, widgets.length);
  }
});

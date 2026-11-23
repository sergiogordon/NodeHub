import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { build } from "esbuild";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// Frontend correctness/security regressions from the OCR baseline:
// CSV formula injection, attention-center loading state, earning-license count
// validation, source labels, and sparse/duplicate license-history windows.
async function compile(contents, loader, external = []) {
  const bundle = await build({ stdin: { contents, resolveDir: process.cwd(), loader }, bundle: true, write: false, platform: "node", format: "cjs", external, logLevel: "silent" });
  const compiled = { exports: {} };
  new Function("require", "module", "exports", bundle.outputFiles[0].text)(createRequire(import.meta.url), compiled, compiled.exports);
  return compiled.exports;
}

const csv = await compile("export * from './src/lib/csv';", "ts");
const analytics = await compile("export * from './src/lib/license-analytics';", "ts");
const series = await compile("export * from './src/lib/earning-license-series';", "ts");
const labels = await compile("export * from './src/lib/source-labels';", "ts");
const attention = await compile("export { AttentionCenter, buildAttentionItems, useAttentionState } from './src/components/attention-center';", "tsx", ["react", "react/jsx-runtime"]);

const historyRow = (date, amountMicros, uptime = 0.5, allocationCount = 1) => ({ date, amountMicros, uptime, allocationCount });
const summary = { pendingMicros: null, bridge: { transitAssetCount: null } };

function AttentionHarness(inputs) {
  return createElement(attention.AttentionCenter, { state: attention.useAttentionState(inputs) });
}

test("csv export neutralizes formula strings, whitespace evasion, and invisible prefixes", () => {
  assert.equal(csv.csvField("=HYPERLINK(\"https://evil.example\")"), "\"'=HYPERLINK(\"\"https://evil.example\"\")\"");
  for (const value of ["+1+1", "-2+3", "@SUM(A1:A9)"]) assert.equal(csv.csvField(value), `"'${value}"`);
  for (const value of ["\t=1+1", "\r=1+1", "\n=1+1", " =1+1", "   +1", "\u00a0@SUM(A1)"]) assert.equal(csv.csvField(value), `"'${value}"`);
  assert.equal(csv.csvField("\tNode 1"), "\"'\tNode 1\"");
  assert.equal(csv.csvField("plain text"), "\"plain text\"");
  assert.equal(csv.csvField(" Node 1"), "\" Node 1\"");
});

test("csv export keeps numeric values numeric and escapes string syntax", () => {
  assert.equal(csv.csvField(42), "42");
  assert.equal(csv.csvField(-5), "-5");
  assert.equal(csv.csvField(0), "0");
  assert.equal(csv.csvField(1.5), "1.5");
  assert.equal(csv.csvField("1,500"), "\"1,500\"");
  assert.equal(csv.csvField("a\"b"), "\"a\"\"b\"");
  assert.equal(csv.csvField("line\nbreak"), "\"line\nbreak\"");
  assert.equal(csv.csvField(null), "\"\"");
  assert.equal(csv.csvField(undefined), "\"\"");
  assert.equal(csv.buildCsv(["date", "amount"], [["2026-09-05", 1000], ["2026-09-06", "=1+1"]]), "\"date\",\"amount\"\n\"2026-09-05\",1000\n\"2026-09-06\",\"'=1+1\"");
});

test("every CSV exporter routes through the shared helper", () => {
  for (const path of ["src/App.tsx", "src/components/license-inventory.tsx", "src/components/tasks-workspace.tsx"]) {
    const source = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
    assert.match(source, /import \{ downloadCsv \} from "[^"]*\/lib\/csv";/, `${path} must import the shared helper`);
    assert.doesNotMatch(source, /createObjectURL/, `${path} must not keep a local CSV escape path`);
  }
});

test("attention center keeps summary items visible while fleet statistics load", () => {
  const loading = renderToStaticMarkup(createElement(AttentionHarness, {
    summary: { pendingMicros: "5000", bridge: { transitAssetCount: 2 } },
    summaryMissing: ["licenses.list"],
    summaryMissingLabels: ["License inventory"],
    statisticsLoading: true,
  }));
  assert.match(loading, /Checking current fleet signals/);
  assert.match(loading, /Some account data needs a retry/);
  assert.match(loading, /Pending rewards are waiting/);
  assert.match(loading, /2 assets in transit/);
  assert.match(loading, /attention-count">3</);
  assert.doesNotMatch(loading, /No attention items from the current reads/);
});

test("attention center withholds All clear until reward-review status also settles", () => {
  const clear = renderToStaticMarkup(createElement(AttentionHarness, {
    summary,
    summaryMissing: [],
    statistics: { licensePerformance: [] },
    statisticsMissing: [],
  }));
  assert.match(clear, /Checking current account and reward-review status/);
  assert.doesNotMatch(clear, /All clear/);
  assert.doesNotMatch(clear, /Checking current fleet signals/);

  const items = attention.buildAttentionItems({ summary, summaryMissing: ["licenses.list"], summaryMissingLabels: ["License inventory"] });
  assert.equal(items[0]?.id, "account-data");
  assert.equal(items[0]?.kind, "urgent");
});

test("read-source labels cover the provider sources the BFF can mark unavailable", () => {
  for (const id of ["licenses.settings", "lease.id-by-license", "messaging.conversation", "messaging.conversation-for-lease", "messaging.eligibility", "kyc.countries", "auth.user"]) {
    assert.notEqual(labels.sourceLabel(id), "Additional account data", `${id} needs its own label`);
  }
  assert.equal(labels.sourceLabel("unknown.source"), "Additional account data");
});

test("provider earning-license counts must be non-negative safe integers", () => {
  const invalid = series.buildEarningLicenseWindows({ daily: null, rewardWindows: null, counts: { last24h: Number.NaN, last7Days: -1, last30Days: 1.5 } });
  assert.deepEqual(invalid.map(window => window.licenseCount), [null, null, null]);
  assert.deepEqual(series.buildEarningLicenseWindows({ daily: null, counts: { last24h: 2 ** 53, last7Days: 0, last30Days: 12 } }).map(window => window.licenseCount), [null, 0, 12]);

  const points = series.buildObservedEarningLicenseHistory({
    daily: [{ date: "2026-09-10", amountMicros: "1000" }],
    history: [
      { date: "2026-09-09", observedAt: "2026-09-09T12:00:00Z", totalLicenses: 3, last24h: 3, last7Days: 4, last30Days: 5 },
      { date: "2026-09-10", observedAt: "2026-09-10T12:00:00Z", totalLicenses: 3, last24h: 3, last7Days: Number.NaN, last30Days: 5 },
    ],
  }, "7D");
  assert.deepEqual(points.map(point => point.date), ["2026-09-09"]);
  assert.equal(points[0].licenseCount, 4);
  assert.equal(points[0].rewardsMicros, null);
});

test("license window analytics stay null when the requested range is not actually returned", () => {
  const sparse = analytics.buildLicenseWindowAnalytics([
    historyRow("2026-09-04", "1000", 0.9, 1),
    historyRow("2026-09-05", "2000", 0.9, 1),
  ], "2026-09-05", 7);
  assert.equal(sparse[0].analytics?.totalRewardsMicros, 2000n);
  assert.equal(sparse[1].analytics, null);
  assert.equal(sparse[2].analytics, null);

  const complete = analytics.buildLicenseWindowAnalytics([
    historyRow("2026-09-04", "1000", 0.9, 1),
    historyRow("2026-09-05", "2000", 0.9, 1),
  ], "2026-09-05", 1);
  assert.equal(complete[0].analytics?.totalRewardsMicros, 2000n);
  assert.equal(complete[0].analytics?.returnedDays, 1);
});

test("license window analytics refuse a duplicated day instead of double counting", () => {
  const duplicate = analytics.buildLicenseWindowAnalytics([
    historyRow("2026-09-05", "1000", 0.9, 1),
    historyRow("2026-09-05", "1000", 0.9, 1),
  ], "2026-09-05", 1);
  assert.equal(duplicate[0].analytics, null);
});

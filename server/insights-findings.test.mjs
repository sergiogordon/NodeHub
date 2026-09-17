import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { createRequire } from "node:module";

const bundle = await build({
  stdin: { contents: "export * from './src/lib/insights-findings'; export * from './src/lib/insights-periods';", resolveDir: process.cwd(), loader: "ts" },
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
  logLevel: "silent",
});
const compiled = { exports: {} };
new Function("require", "module", "exports", bundle.outputFiles[0].text)(createRequire(import.meta.url), compiled, compiled.exports);
const { buildInsightFindings, buildInsightsAnalysis, buildScanInsights, compareRewardPeriods } = compiled.exports;

const observedAt = "2026-09-14T06:00:00.000Z";
const accountObservedAt = "2026-09-14T06:05:00.000Z";

const row = (date, amountMicros) => ({ date, amountMicros });
const scanRow = (licenseId, ups7dMicros, extra = {}) => ({ licenseId, ups7dMicros, ...extra });

function filledDaily() {
  const rows = [];
  for (let day = 1; day <= 7; day += 1) rows.push(row(`2026-09-${String(day).padStart(2, "0")}`, "1000000"));
  for (let day = 8; day <= 14; day += 1) rows.push(row(`2026-09-${String(day).padStart(2, "0")}`, "2000000"));
  return rows;
}

function concentratedScan() {
  return buildScanInsights([
    scanRow("lic-1", 100000000, { alias: "n1", uptime7d: 0.9 }),
    scanRow("lic-2", 50000000, { alias: "n2", uptime7d: 0.75 }),
    scanRow("lic-3", 30000000, { alias: "n3", uptime7d: null, flagged: true }),
    scanRow("lic-4", 20000000, { alias: "n4", uptime7d: 0.4 }),
    scanRow("lic-5", 10000000, { alias: "n5", uptime7d: 0.95, leased: true, bound: false }),
    scanRow("lic-6", 0, { alias: "n6", uptime7d: 0.55 }),
    scanRow("lic-7", 0, { alias: "n7", uptime7d: null }),
    scanRow("lic-8", 100000000, { alias: "n8", uptime7d: 0.8 }),
  ], true, { totalLicenses: 8, observedAt });
}

test("an incomplete scan produces one withheld finding instead of fleet claims", () => {
  const scan = buildScanInsights([scanRow("lic-1", 1000)], false, { observedAt });
  const findings = buildInsightFindings({ comparisons: [], scan, accountObservedAt });
  assert.equal(findings.length, 1);
  const [finding] = findings;
  assert.equal(finding.kind, "scan-coverage-withheld");
  assert.equal(finding.severity, "info");
  assert.equal(finding.scope, "scan");
  assert.equal(finding.observedAt, observedAt);
  assert.equal(finding.evidence, "statistics.licensePerformance");
  assert.equal(finding.href, "#/trends");
  assert.match(finding.detail, /paged response/);
});

test("complete-scan findings carry kind, severity, scope, evidence, href, and observation time", () => {
  const comparisons = compareRewardPeriods(filledDaily(), "2026-09-14");
  const findings = buildInsightFindings({ comparisons, scan: concentratedScan(), accountObservedAt });

  assert.deepEqual(findings.map(finding => finding.kind), [
    "scan-concentration",
    "scan-zero-reward",
    "scan-low-uptime",
    "account-period-change",
  ]);

  const concentration = findings.find(finding => finding.kind === "scan-concentration");
  assert.equal(concentration.severity, "watch");
  assert.equal(concentration.scope, "scan");
  assert.equal(concentration.href, "#/nodes");
  assert.equal(concentration.observedAt, observedAt);
  assert.equal(concentration.evidence, "statistics.licensePerformance (ups7dMicros)");
  assert.equal(concentration.title, "Top 5 of 8 licenses hold 96.8% of scanned 7D rewards");
  assert.match(concentration.detail, /\$300\.00/);
  assert.match(concentration.detail, /\$310\.00/);
  assert.match(concentration.detail, /does not show why rewards are distributed that way/);

  const zeroReward = findings.find(finding => finding.kind === "scan-zero-reward");
  assert.equal(zeroReward.title, "2 of 8 scanned licenses recorded no 7D rewards");
  assert.equal(zeroReward.severity, "info");
  assert.match(zeroReward.detail, /does not identify a reason/);

  const lowUptime = findings.find(finding => finding.kind === "scan-low-uptime");
  assert.equal(lowUptime.title, "2 scanned licenses report uptime below 60%");
  assert.equal(lowUptime.evidence, "statistics.licensePerformance (uptime7d)");
  assert.match(lowUptime.detail, /does not say what reduced it/);

  const change = findings.find(finding => finding.kind === "account-period-change");
  assert.equal(change.severity, "watch");
  assert.equal(change.scope, "account");
  assert.equal(change.href, "#/trends");
  assert.equal(change.observedAt, accountObservedAt);
  assert.equal(change.title, "7D rewards are up 100.0% against the prior 7D window");
  assert.match(change.detail, /\$14\.00/);
  assert.match(change.detail, /\$7\.00/);
  assert.match(change.detail, /not a statement about what produced it/);
  assert.equal(change.evidence, "rewards.daily (UTC days 2026-09-01 to 2026-09-14)");

});

test("a change is only reported past the severity share, and only for complete windows", () => {
  const comparisons = compareRewardPeriods(filledDaily(), "2026-09-14");
  assert.equal(buildInsightFindings({ comparisons }).length, 1);
  assert.equal(buildInsightFindings({ comparisons, thresholds: { deltaShare: 1.5 } }).length, 0);

  const shortHistory = [row("2026-09-13", "1000000"), row("2026-09-14", "9000000")];
  const partial = buildInsightFindings({ comparisons: compareRewardPeriods(shortHistory, "2026-09-14") });
  assert.deepEqual(partial.map(finding => finding.kind), ["account-period-unavailable", "account-period-change"]);
  const unavailable = partial.find(finding => finding.kind === "account-period-unavailable");
  assert.equal(unavailable.title, "7D change is unavailable for this read");
  assert.equal(unavailable.severity, "info");
  assert.match(unavailable.detail, /not fully covered by returned UTC-day records/);
  assert.match(unavailable.detail, /rather than being read as zero/);
  // The 1D windows are both complete, so that comparison is still offered.
  const oneDayChange = partial.find(finding => finding.kind === "account-period-change");
  assert.equal(oneDayChange.title, "1D rewards are up 800.0% against the prior 1D window");
});

test("a prior window of zero reports no share change", () => {
  const rows = [
    ...Array.from({ length: 7 }, (_, index) => row(`2026-09-${String(index + 1).padStart(2, "0")}`, "0")),
    ...Array.from({ length: 7 }, (_, index) => row(`2026-09-${String(index + 8).padStart(2, "0")}`, "2000000")),
  ];
  const findings = buildInsightFindings({ comparisons: compareRewardPeriods(rows, "2026-09-14") });
  const withheld = findings.find(finding => finding.kind === "account-period-unavailable");
  assert.match(withheld.detail, /totalled zero/);
  assert.equal(findings.some(finding => finding.kind === "account-period-change"), false);
});

test("analysis composes comparisons, scan analysis, and findings deterministically", () => {
  const input = { daily: filledDaily(), endsAt: "2026-09-14", accountObservedAt, scan: { rows: concentratedScanRows(), complete: true, totalLicenses: 8, observedAt } };
  const first = buildInsightsAnalysis(input);
  const second = buildInsightsAnalysis(input);
  assert.deepEqual(first.comparisons.map(entry => entry.key), ["1D", "7D", "30D", "90D"]);
  assert.equal(first.scan.complete, true);
  assert.equal(first.thresholds.minScanLicenses, 5);
  assert.equal(first.thresholds.deltaShare, 0.25);
  assert.deepEqual(second.findings, first.findings);
  assert.deepEqual(first.findings.map(finding => finding.kind), [
    "scan-concentration",
    "scan-zero-reward",
    "scan-low-uptime",
    "account-period-change",
  ]);
  assert.equal(first.findings.every(finding => typeof finding.href === "string" && finding.href.startsWith("#/")), true);
  assert.equal(buildInsightsAnalysis({ daily: null, endsAt: "2026-09-14", scan: null }).scan, null);
});

function concentratedScanRows() {
  return [
    scanRow("lic-1", 100000000, { alias: "n1", uptime7d: 0.9 }),
    scanRow("lic-2", 50000000, { alias: "n2", uptime7d: 0.75 }),
    scanRow("lic-3", 30000000, { alias: "n3", uptime7d: null, flagged: true }),
    scanRow("lic-4", 20000000, { alias: "n4", uptime7d: 0.4 }),
    scanRow("lic-5", 10000000, { alias: "n5", uptime7d: 0.95, leased: true, bound: false }),
    scanRow("lic-6", 0, { alias: "n6", uptime7d: 0.55 }),
    scanRow("lic-7", 0, { alias: "n7", uptime7d: null }),
    scanRow("lic-8", 100000000, { alias: "n8", uptime7d: 0.8 }),
  ];
}

import { formatRewardsUsd } from "./reward-format";
import {
  DEFAULT_INSIGHT_THRESHOLDS,
  buildScanInsights,
  compareRewardPeriods,
  type InsightThresholds,
  type RewardPeriodComparison,
  type ScanInsights,
  type ScanRow,
} from "./insights-periods";

/**
 * Findings for the Insights workspace.
 *
 * A finding is a statement about values the provider actually returned, from
 * a named read, with a link to where the reader can check it. It never claims
 * why a number moved or what caused a license's result, so `detail` wording
 * stays observational and every finding carries the field it came from.
 *
 * Pure and deterministic: the same input produces the same findings in the
 * same order, so a caller can memoize on the arguments.
 */

export type InsightFindingKind =
  | "account-period-change"
  | "account-period-unavailable"
  | "scan-concentration"
  | "scan-coverage-withheld"
  | "scan-low-uptime"
  | "scan-zero-reward";

/** `watch` is a value worth looking at; `info` is context. Neither is a diagnosis. */
export type InsightSeverity = "info" | "watch";

export type InsightScope = "account" | "scan";

export type InsightFinding = {
  kind: InsightFindingKind;
  severity: InsightSeverity;
  scope: InsightScope;
  title: string;
  detail: string;
  /** Provider observation time of the read behind this finding, when returned. */
  observedAt: string | null;
  /** The exact read and field this statement was taken from. */
  evidence: string;
  /** In-app workspace where the reader can see the underlying rows. */
  href: string;
};

export type InsightsFindingsInput = {
  comparisons: RewardPeriodComparison[];
  scan?: ScanInsights | null;
  /** Provider observation time for the account reads behind period findings. */
  accountObservedAt?: string | null;
  thresholds?: Partial<InsightThresholds>;
};

export type InsightsAnalysisInput = {
  daily: Parameters<typeof compareRewardPeriods>[0];
  /** UTC day the newest window ends on, as `YYYY-MM-DD`. */
  endsAt: string;
  /** Provider observation time for the account reads, when returned. */
  accountObservedAt?: string | null;
  scan?: { rows: ScanRow[] | null; complete: boolean; totalLicenses?: number | null; observedAt?: string | null } | null;
  thresholds?: Partial<InsightThresholds>;
};

export type InsightsAnalysis = {
  comparisons: RewardPeriodComparison[];
  scan: ScanInsights | null;
  findings: InsightFinding[];
  thresholds: InsightThresholds;
};

const HREF = {
  trends: "#/trends",
  nodes: "#/nodes",
} as const;

/** Deterministic order so the same input renders in the same order. */
const FINDING_ORDER: InsightFindingKind[] = [
  "scan-coverage-withheld",
  "account-period-unavailable",
  "scan-concentration",
  "scan-zero-reward",
  "scan-low-uptime",
  "account-period-change",
];

function percent(ratio: number) {
  return `${(ratio * 100).toFixed(1)}%`;
}

function periodChangeFinding(comparison: RewardPeriodComparison, thresholds: InsightThresholds, observedAt: string | null): InsightFinding | null {
  if (!comparison.comparable || comparison.current === null || comparison.prior === null) return null;
  if (comparison.deltaPercent === null || Math.abs(comparison.deltaPercent) < thresholds.deltaShare) return null;
  return {
    kind: "account-period-change",
    severity: "watch",
    scope: "account",
    title: `${comparison.key} rewards are ${comparison.deltaPercent >= 0 ? "up" : "down"} ${percent(Math.abs(comparison.deltaPercent))} against the prior ${comparison.key} window`,
    detail: `Returned UTC-day records cover both windows completely: ${formatRewardsUsd(comparison.current.totalMicros)} from ${comparison.current.startDate} to ${comparison.current.endDate}, against ${formatRewardsUsd(comparison.prior.totalMicros)} from ${comparison.prior.startDate} to ${comparison.prior.endDate}. This is the difference between the two returned windows, not a statement about what produced it.`,
    observedAt,
    evidence: `rewards.daily (UTC days ${comparison.prior.startDate} to ${comparison.current.endDate})`,
    href: HREF.trends,
  };
}

function periodUnavailableFinding(comparison: RewardPeriodComparison, observedAt: string | null): InsightFinding | null {
  if (comparison.key !== "7D" || comparison.availability === "available") return null;
  const reason = comparison.availability === "invalid-anchor"
    ? "the window anchor is not a valid UTC day"
    : comparison.availability === "prior-empty"
      ? "the prior window totalled zero, so a share change has no defined value"
      : comparison.availability === "prior-incomplete"
        ? "the prior 7D window is not fully covered by returned UTC-day records"
        : "the current 7D window is not fully covered by returned UTC-day records";
  return {
    kind: "account-period-unavailable",
    severity: "info",
    scope: "account",
    title: "7D change is unavailable for this read",
    detail: `No period-over-period change is reported because ${reason}. Unreturned days stay unknown rather than being read as zero.`,
    observedAt,
    evidence: "rewards.daily",
    href: HREF.trends,
  };
}

function scanFindings(scan: ScanInsights, thresholds: InsightThresholds): InsightFinding[] {
  if (!scan.concentration) {
    return [{
      kind: "scan-coverage-withheld",
      severity: "info",
      scope: "scan",
      title: "Fleet-level findings need a complete scan",
      detail: "Concentration, rankings, and exceptions are withheld until a complete ownership-checked scan has loaded. A paged response describes one page of returned rows, not the fleet.",
      observedAt: scan.observedAt,
      evidence: "statistics.licensePerformance",
      href: HREF.trends,
    }];
  }
  const findings: InsightFinding[] = [];
  const { concentration } = scan;
  if (concentration.topShareRatio !== null && scan.scannedLicenses >= thresholds.minScanLicenses && concentration.topShareRatio >= thresholds.concentrationShare) {
    findings.push({
      kind: "scan-concentration",
      severity: "watch",
      scope: "scan",
      title: `Top ${concentration.topCount} of ${scan.scannedLicenses.toLocaleString()} licenses hold ${percent(concentration.topShareRatio)} of scanned 7D rewards`,
      detail: `${formatRewardsUsd(concentration.topRewardsMicros)} of the ${formatRewardsUsd(concentration.totalRewardsMicros)} returned across the complete scan belongs to its ${concentration.topCount} highest-earning licenses. This describes the returned distribution; it does not show why rewards are distributed that way.`,
      observedAt: scan.observedAt,
      evidence: "statistics.licensePerformance (ups7dMicros)",
      href: HREF.nodes,
    });
  }
  if (concentration.zeroRewardLicenses !== null && concentration.zeroRewardLicenses > 0) {
    findings.push({
      kind: "scan-zero-reward",
      severity: "info",
      scope: "scan",
      title: `${concentration.zeroRewardLicenses.toLocaleString()} of ${scan.scannedLicenses.toLocaleString()} scanned licenses recorded no 7D rewards`,
      detail: "These licenses were returned with a zero 7D reward total in the complete scan. The read records the value; it does not identify a reason.",
      observedAt: scan.observedAt,
      evidence: "statistics.licensePerformance (ups7dMicros)",
      href: HREF.nodes,
    });
  }
  const lowUptime = scan.exceptions?.counts["low-uptime"] ?? 0;
  if (lowUptime > 0) {
    findings.push({
      kind: "scan-low-uptime",
      severity: "info",
      scope: "scan",
      title: `${lowUptime.toLocaleString()} scanned ${lowUptime === 1 ? "license reports" : "licenses report"} uptime below ${(thresholds.lowUptime * 100).toFixed(0)}%`,
      detail: `The complete scan returned a 7D uptime under ${(thresholds.lowUptime * 100).toFixed(0)}% for these licenses. Uptime is reported as measured; the read does not say what reduced it.`,
      observedAt: scan.observedAt,
      evidence: "statistics.licensePerformance (uptime7d)",
      href: HREF.nodes,
    });
  }
  return findings;
}

export function buildInsightFindings(input: InsightsFindingsInput): InsightFinding[] {
  const thresholds = { ...DEFAULT_INSIGHT_THRESHOLDS, ...input.thresholds };
  const observedAt = typeof input.accountObservedAt === "string" && input.accountObservedAt ? input.accountObservedAt : null;
  return [
    ...(input.scan ? scanFindings(input.scan, thresholds) : []),
    ...input.comparisons.map(comparison => periodChangeFinding(comparison, thresholds, observedAt)),
    ...input.comparisons.map(comparison => periodUnavailableFinding(comparison, observedAt)),
  ]
    .filter((finding): finding is InsightFinding => finding !== null)
    .sort((a, b) => FINDING_ORDER.indexOf(a.kind) - FINDING_ORDER.indexOf(b.kind))
    .slice(0, 5);
}

/**
 * One call for the workspace: comparable period deltas, complete-scan
 * concentration/rankings/exceptions, and the descriptive findings over both.
 */
export function buildInsightsAnalysis(input: InsightsAnalysisInput): InsightsAnalysis {
  const thresholds = { ...DEFAULT_INSIGHT_THRESHOLDS, ...input.thresholds };
  const comparisons = compareRewardPeriods(input.daily, input.endsAt);
  const scan = input.scan
    ? buildScanInsights(input.scan.rows, input.scan.complete, { totalLicenses: input.scan.totalLicenses, observedAt: input.scan.observedAt, thresholds })
    : null;
  const findings = buildInsightFindings({
    comparisons,
    scan,
    accountObservedAt: input.accountObservedAt,
    thresholds: input.thresholds,
  });
  return { comparisons, scan, findings, thresholds };
}

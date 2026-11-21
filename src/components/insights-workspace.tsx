import { useEffect, useMemo, useState } from "react";
import { ArrowUpRight, CheckCircle2, CircleAlert, TrendingDown, TrendingUp } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { Button } from "./ui/button";
import { MetricStrip } from "./metric-strip";
import { EarningPerLicenseMetric } from "./earning-per-license-metric";
import { Trend } from "./earnings-trend";
import { RewardAnalytics } from "./reward-analytics";
import { formatDate, formatRewardsUsd as formatRewards, formatTimestampUtc, parseMicros, utcDay } from "../lib/reward-format";
import { buildInsightsSelectionHash } from "../lib/insights-navigation";
import { returnedRewardSummary } from "../lib/insights-summary";
import "./insights-workspace.css";
import { formatUptime } from "../lib/uptime-format";
import { navigateWorkspace, subscribeWorkspaceLocation } from "../lib/workspace-location";
import { operatorContextHref, useOperatorContext } from "../lib/operator-context";
import { parseInsightsState, type InsightsPeriod, type InsightsView } from "../lib/navigation";
import { createLicenseRouteRef } from "../lib/navigation";
import { NetworkIncentivesDetail } from "./network-incentives-workspace";
import { InsightsViewNav } from "./insights-view-nav";
import { InsightSupportDialog } from "./insight-support-dialog";
import { sourceLabel } from "../lib/source-labels";
import { buildInsightsAnalysis, type InsightFinding } from "../lib/insights-findings";
import type { RewardPeriodComparison, ScanEntry } from "../lib/insights-periods";
import type { DashboardSummary, EarningLicenseCounts, StatisticsOverview } from "../lib/bff-client";
import type { EarningLicenseSnapshot } from "../lib/earning-license-series";
import type { FleetScanResource } from "../lib/fleet-scan-resource";
import type { EarningsRange } from "../lib/earnings-series";

type InsightsProps = {
  summary: DashboardSummary;
  summaryMissing: string[];
  statistics?: StatisticsOverview;
  statisticsMissing?: string[];
  statisticsLoading?: boolean;
  earningCounts?: EarningLicenseCounts | null;
  earningHistory?: EarningLicenseSnapshot[];
  identity?: string;
  revision?: number;
  onUnauthorized?: () => void;
  scan?: FleetScanResource;
  view?: InsightsView;
};

const PERIODS = ["7D", "30D", "90D", "All"] as const;
const noop = () => {};
const EMPTY_SCAN: FleetScanResource = { resource: null, data: null, requested: false, refresh: noop, cancel: noop };

function latestRewardDate(daily: DashboardSummary["daily"]) {
  let latest: number | null = null;
  for (const row of daily ?? []) {
    const day = utcDay(row.date);
    if (day !== null && (latest === null || day > latest)) latest = day;
  }
  return latest === null ? new Date().toISOString().slice(0, 10) : new Date(latest).toISOString().slice(0, 10);
}

function averageUptime(rows: StatisticsOverview["licensePerformance"] | undefined) {
  const values = (rows ?? []).map(row => row.uptime7d).filter((value): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1);
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

function periodReason(comparison: RewardPeriodComparison | null, period: EarningsRange) {
  if (!comparison) return period === "All" ? "All returned records have no equal prior window." : "This period is not available from the returned reward records.";
  if (comparison.availability === "prior-empty") return "Prior period totalled $0.00; percentage change is undefined.";
  if (comparison.availability === "current-incomplete") return "Current period is not fully covered by returned UTC-day records.";
  if (comparison.availability === "prior-incomplete") return "Prior comparable period is not fully covered by returned UTC-day records.";
  if (comparison.availability === "invalid-anchor") return "The reward history has no valid UTC-day anchor.";
  return "No comparable period was returned.";
}

function changeValue(comparison: RewardPeriodComparison | null, period: EarningsRange) {
  if (!comparison || !comparison.comparable || comparison.deltaMicros === null) return <span>Unavailable</span>;
  if (comparison.deltaPercent === null) return <span>{formatRewards(comparison.deltaMicros)} <small className="insights-metric-note">difference</small></span>;
  const positive = comparison.deltaPercent >= 0;
  const percent = `${(Math.abs(comparison.deltaPercent) * 100).toFixed(1)}%`;
  return <span className={`insights-change ${positive ? "is-positive" : "is-negative"}`} aria-label={`${positive ? "Up" : "Down"} ${percent} versus prior ${period}`}>
    {positive ? <TrendingUp size={16} aria-hidden="true" /> : <TrendingDown size={16} aria-hidden="true" />} {positive ? "Up" : "Down"} {percent}
  </span>;
}

function FindingRow({ finding, onOpen }: { finding: InsightFinding; onOpen: (finding: InsightFinding) => void }) {
  const Icon = finding.severity === "watch" ? CircleAlert : CheckCircle2;
  return <article className={`insight-finding insight-finding-${finding.severity}`}>
    <span className="insight-finding-icon" aria-hidden="true"><Icon size={16} /></span>
    <div className="min-w-0 flex-1">
      <div className="insight-finding-heading"><h3>{finding.title}</h3><span className="insight-finding-scope">{finding.severity === "watch" ? "Review" : "Context"}</span></div>
      <p>{finding.detail}</p>
      <span className="insight-finding-evidence">Evidence: {finding.kind === "scan-coverage-withheld" ? "current returned performance page" : finding.scope === "scan" ? "complete fleet scan" : "returned UTC-day rewards"}</span>
    </div>
    <button type="button" className="section-link insight-finding-link" aria-haspopup="dialog" aria-label={`${finding.title}: open supporting evidence`} onClick={() => onOpen(finding)}>Open supporting view <ArrowUpRight size={14} aria-hidden="true" /></button>
  </article>;
}

function FindingsSection({ findings, onOpen }: { findings: InsightFinding[]; onOpen: (finding: InsightFinding) => void }) {
  return <section className="insights-findings" aria-labelledby="insights-findings-title">
    <div className="insights-section-heading"><div><h2 id="insights-findings-title">What changed</h2><p className="panel-note">Findings across returned reward windows and the latest fleet evidence.</p></div><span className="insights-section-count">{findings.length ? `${findings.length} finding${findings.length === 1 ? "" : "s"}` : "No material change"}</span></div>
    {findings.length ? <div className="insight-finding-list">{findings.map(finding => <FindingRow key={`${finding.kind}:${finding.title}`} finding={finding} onOpen={onOpen} />)}</div> : <div className="insights-empty-findings"><p>No evidence-backed change or fleet exception is ready to call out for this period.</p><p className="panel-note">Try a complete scan when you need whole-fleet rankings; missing values are never interpreted as zero.</p></div>}
  </section>;
}

function EntryLink({ entry, identity = "anonymous" }: { entry: Omit<ScanEntry, "rewardsMicros"> & { rewardsMicros: bigint | null }; identity?: string }) {
  const label = entry.label === entry.licenseId
    ? entry.licenseId.length > 4 ? `${entry.licenseId.slice(0, 2)}…${entry.licenseId.slice(-2)}` : "Unnamed license"
    : entry.label;
  return <a className="insight-entry-row" href={operatorContextHref("#/nodes", { licenseId: createLicenseRouteRef(identity, entry.licenseId) })}>
    <span className="insight-entry-rank" aria-hidden="true" />
    <span className="min-w-0"><strong>{label}</strong><small>{entry.uptime === null ? "Uptime unavailable" : `${formatUptime(entry.uptime)} 7D uptime`}</small></span>
    <b>{entry.rewardsMicros === null ? "Unavailable" : formatRewards(entry.rewardsMicros)}</b><ArrowUpRight size={14} aria-hidden="true" />
  </a>;
}

function CompleteScanHighlights({ scan, identity = "anonymous" }: { scan: NonNullable<ReturnType<typeof buildInsightsAnalysis>["scan"]>; identity?: string }) {
  const top = scan.rankings?.topRewards.slice(0, 5) ?? [];
  const seen = new Set<string>();
  const exceptions = (scan.exceptions?.entries ?? []).filter(entry => {
    if (seen.has(entry.licenseId)) return false;
    seen.add(entry.licenseId);
    return true;
  }).slice(0, 5);
  return <Card className="insights-scan-highlights">
    <CardHeader><div className="insights-section-heading"><div><CardTitle>Whole-fleet findings</CardTitle><p className="panel-note mt-1">Top contributors and exceptions from the latest complete ownership-checked scan.</p></div>{scan.observedAt && <span className="insights-freshness">Received {formatTimestampUtc(scan.observedAt)} UTC</span>}</div></CardHeader>
    <CardContent><div className="insights-highlight-grid">
      <div><h3>Top contributors</h3>{Boolean(scan.concentration?.unknownRewardRows) && <p className="panel-note mt-2">{scan.concentration?.unknownRewardRows.toLocaleString()} {scan.concentration?.unknownRewardRows === 1 ? "license has" : "licenses have"} unavailable 7D rewards. Ranking excludes these values; scan coverage still includes the licenses.</p>}{top.length ? <div className="insight-entry-list">{top.map(entry => <EntryLink key={entry.licenseId} entry={entry} identity={identity} />)}</div> : <p className="panel-note mt-3">No usable 7D reward rows were returned.</p>}</div>
      <div><h3>Needs investigation</h3>{exceptions.length ? <div className="insight-entry-list">{exceptions.map(entry => <EntryLink key={`${entry.kind}:${entry.licenseId}`} entry={{ licenseId: entry.licenseId, label: entry.label, rewardsMicros: entry.rewardsMicros, uptime: entry.uptime }} identity={identity} />)}</div> : <p className="panel-note mt-3">No flagged, leased-unbound, low-uptime, or zero-reward exceptions were returned.</p>}</div>
    </div><p className="panel-note mt-4 border-t border-[var(--border-soft)] pt-4">{scan.scannedLicenses < 5 ? "Reward concentration is not reported for scans with fewer than five licenses." : scan.concentration?.topShareRatio === null || scan.concentration?.topShareRatio === undefined ? "Reward concentration is unavailable because one or more 7D reward values were not returned." : `The top ${scan.concentration.topCount} licenses account for ${(scan.concentration.topShareRatio * 100).toFixed(1)}% of scanned 7D rewards.`}</p></CardContent>
  </Card>;
}

function DataQuality({ summary, summaryMissing, statistics, statisticsMissing, scan, endsAt }: { summary: DashboardSummary; summaryMissing: string[]; statistics?: StatisticsOverview; statisticsMissing: string[]; scan: FleetScanResource; endsAt: string }) {
  const missing = Array.from(new Set([...summaryMissing, ...statisticsMissing]));
  const rewardStatus = summaryMissing.includes("rewards.daily-statistics") ? "unavailable" : summary.daily.length ? `through ${formatDate(endsAt)} UTC` : "no records returned";
  const fleetStatus = scan.data ? `complete · received ${formatTimestampUtc(scan.data.fetchedAt)} UTC${scan.data.metadataCoverage?.groups === "partial" ? " · group labels unavailable" : ""}` : scan.resource?.loading ? "refreshing" : statistics ? "current snapshot only" : "not run";
  return <details className="insights-data-quality">
    <summary><span className="insights-data-quality-title">Data quality</span><span className="insights-data-quality-summary">Rewards {rewardStatus} · Fleet scan {fleetStatus} · Missing sources {missing.length ? missing.length : "none"}</span></summary>
    <div className="insights-data-quality-body"><dl><div><dt>Reward history</dt><dd>{summaryMissing.includes("rewards.daily-statistics") ? "The daily reward read is unavailable; period comparisons stay withheld." : `Provider UTC-day records ${rewardStatus}. Missing days are not treated as zero.`}</dd></div><div><dt>Fleet evidence</dt><dd>{scan.data ? `Whole-fleet findings use the complete ownership-checked scan shown above.${scan.data.metadataCoverage?.groups === "partial" ? " Group labels are unavailable for some rows; core metrics remain usable." : ""}` : statistics ? "Current performance rows are page-scoped and cannot support fleet-wide rankings. Run full analysis when needed." : "No current fleet snapshot is available."}</dd></div><div><dt>Scan observations</dt><dd>Earning-license observations are discrete NodeHub scan results, not a provider-native daily history and are never interpolated between reads.</dd></div>{missing.length > 0 && <div><dt>Unavailable</dt><dd><ul>{missing.map(source => <li key={source}>{sourceLabel(source)}</li>)}</ul></dd></div>}</dl></div>
  </details>;
}

export function InsightsWorkspace({ summary, summaryMissing, statistics, statisticsMissing = [], statisticsLoading = false, earningCounts, earningHistory: _earningHistory = [], scan, identity = "anonymous", view = "overview" }: InsightsProps) {
  const fleetScan = scan ?? EMPTY_SCAN;
  const { context } = useOperatorContext();
  const [period, setPeriod] = useState<InsightsPeriod>(() => parseInsightsState().period);
  const [supportingFinding, setSupportingFinding] = useState<InsightFinding | null>(null);
  useEffect(() => {
    const sync = () => {
      const next = parseInsightsState();
      if (next.view === view) setPeriod(next.period);
    };
    return subscribeWorkspaceLocation(sync);
  }, [view]);
  const selectPeriod = (next: InsightsPeriod) => {
    setPeriod(next);
    navigateWorkspace(buildInsightsSelectionHash({ view, period: next, context }));
  };
  const endsAt = useMemo(() => latestRewardDate(summary.daily), [summary.daily]);
  const analysis = useMemo(() => buildInsightsAnalysis({
    daily: summary.daily,
    endsAt,
    accountObservedAt: summary.fetchedAt ?? statistics?.fetchedAt ?? null,
    scan: fleetScan.data ? { rows: fleetScan.data.rows, complete: true, totalLicenses: fleetScan.data.totalLicenses, observedAt: fleetScan.data.fetchedAt } : statistics ? { rows: statistics.licensePerformance, complete: false, totalLicenses: statistics.fleetSummary?.[0]?.totalLicenses, observedAt: statistics.fetchedAt } : null,
  }), [endsAt, fleetScan.data, statistics, summary.daily, summary.fetchedAt]);
  const returnedRewards = useMemo(() => returnedRewardSummary(summary.daily), [summary.daily]);
  if (view === "network") return <NetworkIncentivesDetail statistics={statistics} statisticsMissing={statisticsMissing} statisticsLoading={statisticsLoading} />;
  const comparison = analysis.comparisons.find(entry => entry.key === period) ?? null;
  const scannedUptime = averageUptime(fleetScan.data?.rows);
  const currentFleetUptime = statistics?.fleetSummary?.[0]?.avgUptime;
  const fleetUptime = scannedUptime ?? (typeof currentFleetUptime === "number" ? currentFleetUptime : null);
  const fleetUptimeDetail = scannedUptime === null ? (statisticsLoading ? "Current snapshot loading" : "Current returned snapshot only") : "Complete scan · average 7D uptime";
  const earningLicenses = fleetScan.data ? analysis.scan?.concentration?.earningLicenses : earningCounts?.last7Days ?? null;
  const earningDetail = fleetScan.data ? `Complete scan · received ${formatTimestampUtc(fleetScan.data.fetchedAt)} UTC` : earningCounts ? `Complete count · received ${formatTimestampUtc(earningCounts.fetchedAt)} UTC` : "Run full analysis to count the fleet";
  const providerSevenDayRewards = parseMicros(summary.rewardWindows?.last7DaysMicros);
  const currentRewards = period === "All" ? returnedRewards?.total ?? null : comparison?.currentMicros ?? (period === "7D" ? providerSevenDayRewards : null);
  const periodDetail = period === "All" ? returnedRewards ? `${returnedRewards.count} returned UTC-day records · ${returnedRewards.start}–${returnedRewards.end}. Gaps are not treated as zero; lifetime coverage is not verified.` : "Returned records are missing, repeated, or invalid; total withheld." : comparison?.current && comparison.prior ? `${comparison.current.startDate}–${comparison.current.endDate} vs ${comparison.prior.startDate}–${comparison.prior.endDate} UTC` : providerSevenDayRewards !== null && period === "7D" ? "Provider 7D window · prior comparison unavailable" : periodReason(comparison, period);
  return <div className="insights-workspace space-y-5">
    <InsightsViewNav active="overview" context={context} />
    <section className="insights-summary" aria-labelledby="insights-summary-title">
      <div className="insights-summary-heading"><div><h2 id="insights-summary-title">Analysis summary</h2><p className="panel-note">Start with the selected period, then follow the evidence into the fleet.</p></div><div role="group" aria-label="Analysis period" className="insights-periods">{PERIODS.map(value => <Button key={value} size="sm" variant={period === value ? "outline" : "ghost"} aria-pressed={period === value} onClick={() => selectPeriod(value)}>{value}</Button>)}</div></div>
      <MetricStrip label="Analysis summary metrics" className="insights-summary-metrics" items={[{ label: period === "All" ? "Rewards · all returned" : `Rewards · ${period}`, value: formatRewards(currentRewards), details: [periodDetail] }, { label: `Change vs prior ${period}`, value: changeValue(comparison, period), details: [comparison?.comparable ? `Current ${formatRewards(comparison.currentMicros)} · prior ${formatRewards(comparison.priorMicros)}` : periodReason(comparison, period)] }, { label: "Earning licenses", value: earningLicenses === null || earningLicenses === undefined ? "—" : earningLicenses.toLocaleString(), details: [earningDetail] }, { label: "Average 7D uptime", value: formatUptime(fleetUptime), details: [fleetUptimeDetail] }]} />
      <EarningPerLicenseMetric daily={summary.daily} />
    </section>

    <FindingsSection findings={analysis.findings} onOpen={setSupportingFinding} />
    <Trend daily={summary.daily} unavailable={summaryMissing.includes("rewards.daily-statistics")} range={period} onRangeChange={next => { if (next !== "1D") selectPeriod(next); }} analysisMode />

    <section className="insights-fleet-section" aria-labelledby="insights-fleet-title"><div className="insights-section-heading"><div><h2 id="insights-fleet-title">Fleet evidence</h2><p className="panel-note">Insights reads the latest scan when one exists. Start or refresh a complete scan from Nodes.</p></div></div>{analysis.scan?.complete ? <CompleteScanHighlights scan={analysis.scan} identity={identity} /> : <Card className="insights-scan-handoff"><CardHeader><CardTitle>Current snapshot only</CardTitle><p className="panel-note mt-1">The rows here are page-scoped, so whole-fleet rankings and exception counts stay withheld until an ownership-checked scan completes.</p></CardHeader><CardContent><a className="section-link" href={operatorContextHref("#/nodes")}>Open Nodes to run full fleet analysis <ArrowUpRight size={14} aria-hidden="true" /></a></CardContent></Card>}</section>

    <RewardAnalytics daily={summary.daily} compact />
    <DataQuality summary={summary} summaryMissing={summaryMissing} statistics={statistics} statisticsMissing={statisticsMissing} scan={fleetScan} endsAt={endsAt} />
    {supportingFinding && <InsightSupportDialog
      key={`${supportingFinding.kind}:${supportingFinding.title}`}
      finding={supportingFinding}
      comparisons={analysis.comparisons}
      daily={summary.daily}
      endsAt={endsAt}
      scan={analysis.scan}
      performanceRows={fleetScan.data?.rows ?? statistics?.licensePerformance ?? null}
      thresholds={analysis.thresholds}
      identity={identity}
      onClose={() => setSupportingFinding(null)}
    />}
  </div>;
}

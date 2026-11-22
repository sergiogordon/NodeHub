import { ArrowLeft } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { MetricStrip } from "./metric-strip";
import { NetworkAnalytics } from "./network-analytics";
import { ChartSkeleton } from "./ui/chart";
import { Trend } from "./earnings-trend";
import { formatPostedDailyTotal, formatRewardsUsd as formatRewards, formatTimestampUtc } from "../lib/reward-format";
import { formatUptime } from "../lib/uptime-format";
import { operatorContextHref } from "../lib/operator-context";
import type { DashboardSummary, EarningLicenseCounts, StatisticsOverview } from "../lib/bff-client";

const count = (value: number | null | undefined) => value == null ? "—" : value.toLocaleString();

type Props = {
  summary: DashboardSummary;
  summaryMissing: string[];
  statistics?: StatisticsOverview;
  statisticsMissing?: string[];
  statisticsLoading?: boolean;
  earningCounts?: EarningLicenseCounts | null;
};

/**
 * The network detail is kept under Insights so the account-level hourly and
 * withdrawal evidence has one home. It deliberately does not render the
 * account daily trend, KPI strip, or generic action directory that belong to
 * the primary Rewards/Trends workspaces.
 */
export function NetworkIncentivesDetail({ statistics, statisticsMissing = [], statisticsLoading = false }: Pick<Props, "statistics" | "statisticsMissing" | "statisticsLoading">) {
  return <div className="network-incentives-detail space-y-5">
    <div className="network-incentives-detail-heading">
      <a className="section-link" href={operatorContextHref("#/insights")}><ArrowLeft size={14} aria-hidden="true" />Back to Insights</a>
      <h2 className="mt-3 text-lg font-semibold text-[var(--text-strong)]">Network incentive detail</h2>
      <p className="panel-note mt-1">Hourly incentives and withdrawals for this account.</p>
    </div>
    {statistics ? <NetworkAnalytics data={statistics} /> : <Card role={statisticsLoading ? "status" : "alert"} className="table-panel"><CardContent className="p-6 text-sm text-[var(--text-muted)]">{statisticsLoading ? "Network incentive statistics are loading…" : "Network incentive statistics are unavailable for this account."}{statisticsLoading && <ChartSkeleton className="mt-4" height={200} />}</CardContent></Card>}
    {statistics?.licensePerformanceGroupsError && <div role="status" className="state-callout p-4 text-sm">Performance group labels could not be loaded. Hourly and withdrawal figures are unaffected.</div>}
    {statistics && statisticsMissing.length > 0 && <div role="status" className="state-callout p-4 text-sm">Some network statistics are unavailable. Missing values are not shown as zero.</div>}
  </div>;
}

function SemanticsCard({ statistics, loading }: { statistics?: StatisticsOverview; loading: boolean }) {
  const rows = statistics?.incentivesByHour ?? [];
  const last = rows.slice().sort((a, b) => b.hourUtc - a.hourUtc)[0];
  return <Card className="incentive-semantics-panel"><CardHeader><CardTitle>How to read this page</CardTitle><p className="panel-note mt-1">Scope and timing for each metric.</p></CardHeader><CardContent className="pt-4"><div className="incentive-semantics-list"><div><strong>Hourly incentives</strong><small>{loading ? "Loading UTC-hour rows…" : rows.length ? `${rows.length.toLocaleString()} UTC-hour buckets` : "No UTC-hour buckets"}</small></div><div><strong>Account activity</strong><small>Daily rewards use Unetwork’s UTC-day field; missing days are left blank.</small></div><div><strong>Read-only by design</strong><small>No withdrawal, bridge, or transfer starts from this page.</small></div></div>{last && <p className="panel-note mt-4">Latest hour bucket: {String(last.hourUtc).padStart(2, "0")}:00 UTC · {formatRewards(last.sumMicros)} · {count(last.allocationCount)} allocations.</p>}</CardContent></Card>;
}

export function NetworkIncentivesWorkspace({ summary, summaryMissing, statistics, statisticsMissing = [], statisticsLoading = false, earningCounts }: Props) {
  const fleet = statistics?.fleetSummary[0];
  const statisticsUnavailable = statisticsLoading || !statistics;
  return <div className="space-y-5">
    <MetricStrip label="Network incentives summary" items={[
      { label: "Today’s rewards", value: formatPostedDailyTotal(summary.rewardWindows?.todayMicros), details: ["UTC day total", "0 until the daily batch posts"] },
      { label: "Last 7 days", value: formatRewards(summary.rewardWindows?.last7DaysMicros), details: ["Account reward window"] },
      { label: "Hourly buckets", value: statisticsUnavailable ? "—" : count(statistics?.incentivesByHour.length), details: [statisticsLoading ? "Loading statistics" : "Account rows"] },
      { label: "Average uptime", value: formatUptime(fleet?.avgUptime), details: ["Current fleet snapshot"] },
    ]} />
    <div className="incentives-hero-grid"><Card className="incentives-intro-panel"><CardHeader><CardTitle>Incentive activity</CardTitle><p className="panel-note mt-1">Account rewards and network summaries in UTC.</p></CardHeader><CardContent><div className="incentive-intro-copy"><div><p>When rewards were reported and how the account is performing. No token-market quote or projected earnings are added.</p><div className="incentive-intro-facts"><span><strong>{statistics ? "Loaded" : "—"}</strong><small>Network statistics</small></span><span><strong>{earningCounts ? earningCounts.totalLicenses.toLocaleString() : "—"}</strong><small>{earningCounts ? "Licenses in latest complete scan" : "Complete scan not run"}</small></span></div></div></div></CardContent></Card><SemanticsCard statistics={statistics} loading={statisticsLoading} /></div>
    <Trend daily={summary.daily} unavailable={summaryMissing.includes("rewards.daily-statistics")} />
    {statistics ? <NetworkAnalytics data={statistics} /> : <Card role={statisticsLoading ? "status" : "alert"} className="table-panel"><CardContent className="p-6 text-sm text-[var(--text-muted)]">{statisticsLoading ? "Network incentive statistics are loading…" : "Network incentive statistics are unavailable for this account."}{statisticsLoading && <ChartSkeleton className="mt-4" height={200} />}</CardContent></Card>}
    {statistics && statisticsMissing.length > 0 && <div role="status" className="state-callout p-4 text-sm">Some network statistics are unavailable. Missing values are not shown as zero.</div>}
  </div>;
}

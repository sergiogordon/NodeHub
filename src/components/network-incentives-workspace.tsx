import { Activity, ArrowLeft, ArrowUpRight, Clock3, DollarSign, Info, ShieldCheck } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { MetricStrip } from "./metric-strip";
import { NetworkAnalytics } from "./network-analytics";
import { ChartSkeleton } from "./ui/chart";
import { Trend } from "./earnings-trend";
import { WorkspaceActions } from "./workspace-actions";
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
      <p className="panel-note mt-1">Hourly incentives and withdrawal statistics returned for this account.</p>
    </div>
    {statistics ? <NetworkAnalytics data={statistics} /> : <Card role={statisticsLoading ? "status" : "alert"} className="table-panel"><CardContent className="p-6 text-sm text-[var(--text-muted)]">{statisticsLoading ? "Network incentive statistics are loading…" : "Network incentive statistics are unavailable for this account."}{statisticsLoading && <ChartSkeleton className="mt-4" height={200} />}</CardContent></Card>}
    {statistics?.licensePerformanceGroupsError && <div role="status" className="state-callout p-4 text-sm">Performance group labels were not returned. Hourly and withdrawal metrics remain available; group membership stays unreported.</div>}
    {statistics && statisticsMissing.length > 0 && <div role="status" className="state-callout p-4 text-sm">Some network statistics are unavailable. Charts only render returned rows; missing values are not treated as zero.</div>}
  </div>;
}

function SemanticsCard({ statistics, loading }: { statistics?: StatisticsOverview; loading: boolean }) {
  const rows = statistics?.incentivesByHour ?? [];
  const last = rows.slice().sort((a, b) => b.hourUtc - a.hourUtc)[0];
  return <Card className="incentive-semantics-panel"><CardHeader><CardTitle>How to read this page</CardTitle><p className="panel-note mt-1">Every metric keeps the provider’s scope and time semantics visible.</p></CardHeader><CardContent><div className="incentive-semantics-list"><div><span className="incentive-semantics-icon"><Clock3 size={15} aria-hidden="true" /></span><span><strong>Hourly incentives</strong><small>{loading ? "Loading UTC-hour rows…" : rows.length ? `${rows.length.toLocaleString()} returned UTC-hour buckets` : "No UTC-hour buckets returned"}</small></span></div><div><span className="incentive-semantics-icon"><Activity size={15} aria-hidden="true" /></span><span><strong>Account activity</strong><small>Daily rewards use Unetwork’s UTC-day field; missing days remain unreported.</small></span></div><div><span className="incentive-semantics-icon"><ShieldCheck size={15} aria-hidden="true" /></span><span><strong>Read-only by design</strong><small>No withdrawal, bridge, or transfer action is initiated from this page.</small></span></div></div>{last && <p className="panel-note mt-5 border-t border-[var(--border-soft)] pt-4">Latest returned hour bucket: {String(last.hourUtc).padStart(2, "0")}:00 UTC · {formatRewards(last.sumMicros)} · {count(last.allocationCount)} allocations.</p>}</CardContent></Card>;
}

export function NetworkIncentivesWorkspace({ summary, summaryMissing, statistics, statisticsMissing = [], statisticsLoading = false, earningCounts }: Props) {
  const fleet = statistics?.fleetSummary[0];
  const statisticsUnavailable = statisticsLoading || !statistics;
  return <div className="space-y-5">
    <MetricStrip label="Network incentives summary" items={[
      { label: "Today’s rewards", value: formatPostedDailyTotal(summary.rewardWindows?.todayMicros), details: ["Provider UTC-day total", "0 until the daily batch posts"] },
      { label: "Last 7 days", value: formatRewards(summary.rewardWindows?.last7DaysMicros), details: ["Account reward window"] },
      { label: "Hourly buckets", value: statisticsUnavailable ? "—" : count(statistics?.incentivesByHour.length), details: [statisticsLoading ? "Loading statistics" : "Returned account rows"] },
      { label: "Average uptime", value: formatUptime(fleet?.avgUptime), details: ["Current fleet snapshot"] },
    ]} />
    <div className="incentives-hero-grid"><Card className="incentives-intro-panel"><CardHeader><CardTitle>Incentive activity</CardTitle><p className="panel-note mt-1">Account rewards and network-level summaries, in the same UTC-aware view.</p></CardHeader><CardContent><div className="incentive-intro-copy"><span className="incentive-intro-icon" aria-hidden="true"><DollarSign size={21} /></span><div><p>Use this page to understand when rewards were reported and how the account is performing. Values come from the real read projections; no token-market quote or estimated future earning is added.</p><div className="incentive-intro-facts"><span><strong>{statistics ? "Loaded" : "—"}</strong><small>Statistics projection</small></span><span><strong>{earningCounts ? earningCounts.totalLicenses.toLocaleString() : "—"}</strong><small>{earningCounts ? "Licenses in latest complete scan" : "Complete scan not run"}</small></span></div></div></div></CardContent></Card><SemanticsCard statistics={statistics} loading={statisticsLoading} /></div>
    <Trend daily={summary.daily} unavailable={summaryMissing.includes("rewards.daily-statistics")} />
    {statistics ? <NetworkAnalytics data={statistics} /> : <Card role={statisticsLoading ? "status" : "alert"} className="table-panel"><CardContent className="p-6 text-sm text-[var(--text-muted)]">{statisticsLoading ? "Network incentive statistics are loading…" : "Network incentive statistics are unavailable for this account."}{statisticsLoading && <ChartSkeleton className="mt-4" height={200} />}</CardContent></Card>}
    {statistics && statisticsMissing.length > 0 && <div role="status" className="state-callout p-4 text-sm">Some network statistics are unavailable. Charts only render returned rows; missing values are not treated as zero.</div>}
    <WorkspaceActions title="Incentive actions" description="Keep the read-only incentive view connected to the operator workspaces that explain the numbers." actions={[{ label: "Review reward allocations", href: "#/rewards", detail: "Inspect account windows, payouts, and allocation history.", icon: <ArrowUpRight size={15} aria-hidden="true" /> }, { label: "Inspect nodes and uptime", href: "#/nodes", detail: "Open returned per-license performance and history.", icon: <Activity size={15} aria-hidden="true" /> }, { label: "Review bridge activity", href: "#/bridge", detail: "Inspect assets in transit without initiating a transfer.", icon: <ShieldCheck size={15} aria-hidden="true" /> }, { label: "Withdraw rewards", detail: "Withdrawal creation is not enabled until the provider write contract is verified.", disabled: true }]} />
  </div>;
}

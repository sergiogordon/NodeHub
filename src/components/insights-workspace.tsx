import { Activity, ArrowUpRight, Database, Gauge, Layers3, ScanSearch } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { MetricStrip } from "./metric-strip";
import { Trend } from "./earnings-trend";
import { RewardAnalytics } from "./reward-analytics";
import { PerformanceHighlights } from "./performance-highlights";
import { WorkspaceActions } from "./workspace-actions";
import { formatRewardsUsd as formatRewards, formatTimestampUtc } from "../lib/reward-format";
import { formatUptime } from "../lib/uptime-format";
import type { DashboardSummary, EarningLicenseCounts, StatisticsOverview } from "../lib/bff-client";
import type { EarningLicenseSnapshot } from "../lib/earning-license-series";

const count = (value: number | null | undefined) => value == null ? "—" : value.toLocaleString();

type InsightsProps = {
  summary: DashboardSummary;
  summaryMissing: string[];
  statistics?: StatisticsOverview;
  statisticsMissing?: string[];
  statisticsLoading?: boolean;
  earningCounts?: EarningLicenseCounts | null;
  earningHistory?: EarningLicenseSnapshot[];
};

function SignalRow({ icon, label, value, detail }: { icon: React.ReactNode; label: string; value: React.ReactNode; detail: string }) {
  return <div className="insight-signal-row">
    <span className="insight-signal-icon" aria-hidden="true">{icon}</span>
    <span className="min-w-0"><strong>{label}</strong><span>{detail}</span></span>
    <b>{value}</b>
  </div>;
}

function AttributionBoundary() {
  return <Card className="insight-boundary">
    <CardHeader><CardTitle>Attribution boundary</CardTitle><p className="panel-note">Signals NodeHub can and cannot claim from the current provider reads.</p></CardHeader>
    <CardContent>
      <div className="insight-boundary-list">
        <div className="insight-boundary-item is-available"><span aria-hidden="true">✓</span><span><strong>Rewards by UTC day</strong><small>Returned daily records stay aligned with the provider’s calendar-day field.</small></span></div>
        <div className="insight-boundary-item is-available"><span aria-hidden="true">✓</span><span><strong>Per-license performance</strong><small>Returned rows can be searched, ranked, and opened for history.</small></span></div>
        <div className="insight-boundary-item"><span aria-hidden="true">—</span><span><strong>OS and device-family mix</strong><small>Not in the verified NodeHub contract, so no attribution chart is invented.</small></span></div>
        <div className="insight-boundary-item"><span aria-hidden="true">—</span><span><strong>Whole-fleet rankings</strong><small>Require the complete ownership-checked scan, not one paged response.</small></span></div>
      </div>
    </CardContent>
  </Card>;
}

export function InsightsWorkspace({ summary, summaryMissing, statistics, statisticsMissing = [], statisticsLoading = false, earningCounts, earningHistory = [] }: InsightsProps) {
  const fleet = statistics?.fleetSummary[0];
  const performanceUnavailable = statisticsLoading || !statistics || statisticsMissing.includes("statistics.license-performance");
  const historyLabel = earningHistory.length ? `${earningHistory.length.toLocaleString()} observations` : "None recorded";
  return <div className="space-y-5">
    <MetricStrip label="Insights summary" items={[
      { label: "Today’s rewards", value: formatRewards(summary.rewardWindows?.todayMicros), details: ["Provider UTC-day total"] },
      { label: "Last 7 days", value: formatRewards(summary.rewardWindows?.last7DaysMicros), details: ["Account reward window"] },
      { label: "Earning licenses", value: earningCounts ? count(earningCounts.last24h) : "On demand", details: [earningCounts ? `7D ${count(earningCounts.last7Days)} · 30D ${count(earningCounts.last30Days)}` : "Run a complete scan below"] },
      { label: "Average uptime", value: formatUptime(fleet?.avgUptime), details: [statisticsLoading ? "Loading fleet snapshot" : "Current returned snapshot"] },
    ]} />

    <div className="insights-grid">
      <div className="insights-primary">
        <Trend daily={summary.daily} earningHistory={earningHistory} unavailable={summaryMissing.includes("rewards.daily-statistics")} />
        <RewardAnalytics daily={summary.daily} />
      </div>
      <div className="insights-secondary">
        <Card className="insight-signal-panel">
          <CardHeader><CardTitle>Signal coverage</CardTitle><p className="panel-note">A quick read on what the loaded account data supports.</p></CardHeader>
          <CardContent><div className="insight-signal-list">
            <SignalRow icon={<Activity size={15} />} label="Daily reward records" value={summary.daily.length.toLocaleString()} detail="Returned UTC-day rows" />
            <SignalRow icon={<Gauge size={15} />} label="Performance rows" value={performanceUnavailable ? "—" : count(statistics?.licensePerformance.length)} detail={statisticsLoading ? "Loading current page" : "Current page only"} />
            <SignalRow icon={<ScanSearch size={15} />} label="Scan observations" value={historyLabel} detail={earningCounts ? `Latest ${formatTimestampUtc(earningCounts.fetchedAt)}` : "Complete scan history"} />
            <SignalRow icon={<Database size={15} />} label="Upstream reads" value={statistics ? "Loaded" : "—"} detail={statistics ? "Summary + statistics" : "Statistics unavailable"} />
          </div></CardContent>
        </Card>
        <AttributionBoundary />
      </div>
    </div>

    {statistics ? <PerformanceHighlights performance={statistics.licensePerformance} complete={false} /> : <Card role={statisticsLoading ? "status" : "alert"} className="table-panel"><CardHeader><CardTitle>Fleet comparisons</CardTitle></CardHeader><CardContent><p className="py-8 text-sm text-[var(--text-muted)]">{statisticsLoading ? "Fleet performance is loading…" : "Fleet performance is unavailable for this view."}</p></CardContent></Card>}

    <WorkspaceActions title="Insight actions" description="Move from a signal to the account-scoped workspace that can explain it." actions={[
      { label: "Inspect earning licenses", href: "#/trends", detail: "Run a complete scan and record real earning-license observations.", icon: <ScanSearch size={15} aria-hidden="true" /> },
      { label: "Open node performance", href: "#/nodes", detail: "Search returned rows and open per-license reward and uptime history.", icon: <Gauge size={15} aria-hidden="true" /> },
      { label: "Review allocations by task", href: "#/tasks", detail: "Inspect provider task labels on the loaded allocation page.", icon: <Layers3 size={15} aria-hidden="true" /> },
      { label: "Compare network incentives", href: "#/network-incentives", detail: "Review UTC-hour incentives and account payout summaries.", icon: <ArrowUpRight size={15} aria-hidden="true" /> },
    ]} />
  </div>;
}

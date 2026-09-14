import { ArrowRight, FileKey2, Network } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { Trend } from "./earnings-trend";
import { DataTable } from "./data-table";
import { MetricStrip } from "./metric-strip";
import { formatRewardsUsd as formatRewards, formatDate } from "../lib/reward-format";
import { RewardValuationNote } from "./reward-valuation-note";
import type { DashboardSummary, StatisticsOverview } from "../lib/bff-client";
import type { EarningLicenseSnapshot } from "../lib/earning-license-series";
import { WorkspaceActions } from "./workspace-actions";
import { AttentionCenter } from "./attention-center";
import { operatorContextHref } from "../lib/operator-context";
import { sourceLabel } from "../lib/source-labels";

const count = (value: number | null | undefined) => value == null ? "—" : value.toLocaleString();
export function SectionLink({ page, children, className = "" }: { page: "rewards" | "nodes" | "licenses" | "bridge"; children: React.ReactNode; className?: string }) {
  return <a href={operatorContextHref("#/" + page)} className={"section-link " + className}>{children}<ArrowRight size={15} aria-hidden="true" /></a>;
}

export function Overview({ data, missing, demo = false, earningHistory = [], statistics, statisticsMissing = [], statisticsLoading = false, onRetry }: { data: DashboardSummary; missing: string[]; demo?: boolean; earningHistory?: EarningLicenseSnapshot[]; statistics?: StatisticsOverview; statisticsMissing?: string[]; statisticsLoading?: boolean; onRetry?: () => Promise<void> }) {
  const licenses = data.licenseSummary;
  const windows = data.rewardWindows;
  const todayMicros = windows?.todayMicros;
  const todayPositive = todayMicros != null && Number(todayMicros) > 0;
  const ticker: Array<{ key: string; value: string; positive?: boolean }> = [
    { key: "Fleet", value: count(licenses?.totalLicensesCount) },
    { key: "Bound", value: count(licenses?.boundLicensesCount) },
    { key: "Leased", value: count(licenses?.leasedLicensesCount) },
    { key: "Active", value: count(licenses?.activeLicensesCount) },
    { key: "24h", value: (todayPositive ? "+" : "") + formatRewards(todayMicros), positive: todayPositive },
    { key: "7d", value: formatRewards(windows?.last7DaysMicros) },
    { key: "Pending", value: formatRewards(data.pendingMicros) },
    { key: "Transit", value: count(data.bridge.transitAssetCount) },
  ];
  const fleetState = demo ? "synthetic" : missing.length > 0 ? "partial" : "snapshot";
  return <div className="overview-stack">
    <div className="signal-ticker" role="group" aria-label="Fleet status summary">
      <span className="signal-ticker-lead">Fleet · {fleetState}</span>
      {ticker.map(item => <span key={item.key} className="signal-ticker-item">
        <span className="signal-ticker-key">{item.key}</span>
        <span className={"signal-ticker-val" + (item.positive ? " is-pos" : "")}>{item.value}</span>
      </span>)}
    </div>
    <AttentionCenter summary={data} summaryMissing={missing} summaryMissingLabels={missing.map(sourceLabel)} statistics={statistics} statisticsMissing={statisticsMissing} statisticsMissingLabels={statisticsMissing.map(sourceLabel)} statisticsLoading={statisticsLoading} onRetry={onRetry} />
    <MetricStrip label="Account summary" items={[
      { label: "Available rewards", value: formatRewards(data.balanceMicros), details: ["Recorded " + formatRewards(data.recordedMicros), "Pending " + formatRewards(data.pendingMicros)] },
      { label: "Today’s rewards", value: formatRewards(windows?.todayMicros), details: ["This week " + formatRewards(windows?.thisWeekMicros), "UTC daily total"] },
      { label: "Last 7 days", value: formatRewards(windows?.last7DaysMicros), details: ["Account allocations", "USD before fees"] },
      { label: "Leased licenses", value: count(licenses?.leasedLicensesCount), details: ["Total " + count(licenses?.totalLicensesCount), "Active " + count(licenses?.activeLicensesCount)] },
    ]} />
    <RewardValuationNote />
    <div className="overview-grid">
      <Trend daily={data.daily} earningHistory={earningHistory} unavailable={missing.includes("rewards.daily-statistics")} />
      <Card className="network-panel">
        <CardHeader><CardTitle>Your network</CardTitle><p className="panel-note">Current account reach and transfer state</p></CardHeader>
        <CardContent>
          <div className="network-list">
            <SectionLink page="nodes" className="network-row"><span className="flex min-w-0 items-center gap-3"><span className="network-row-icon"><Network size={15} aria-hidden="true" /></span><span className="network-row-label">Bound licenses</span></span><span className="network-row-value">{count(licenses?.boundLicensesCount)}</span></SectionLink>
            <SectionLink page="licenses" className="network-row"><span className="flex min-w-0 items-center gap-3"><span className="network-row-icon"><FileKey2 size={15} aria-hidden="true" /></span><span className="network-row-label">Recently valid licenses</span></span><span className="network-row-value">{count(licenses?.recentlyValidLicensesCount)}</span></SectionLink>
            <SectionLink page="bridge" className="network-row"><span className="flex min-w-0 items-center gap-3"><span className="network-row-icon"><Network size={15} aria-hidden="true" /></span><span className="network-row-label">Assets in transit</span></span><span className="network-row-value">{count(data.bridge.transitAssetCount)}</span></SectionLink>
          </div>
          <div className="mt-3 border-t border-[var(--border-soft)] pt-1"><SectionLink page="nodes">View node performance</SectionLink></div>
        </CardContent>
      </Card>
    </div>
    <Card className="table-panel"><CardHeader className="flex-row flex-wrap items-center justify-between gap-3"><div><CardTitle>Recent payouts</CardTitle><p className="panel-note mt-1">Latest completed reward withdrawals</p></div><SectionLink page="rewards">View rewards and history</SectionLink></CardHeader><CardContent>
      <DataTable label="Recent payouts" unavailable={missing.includes("rewards.withdrawals")} headers={["Date", "Rewards", "Status"]} rows={data.withdrawals.map(row => [formatDate(row.date), formatRewards(row.amountMicros), row.status])} empty="No payouts returned." />
    </CardContent></Card>
    <WorkspaceActions title="Operator shortcuts" description="Keep the everyday monitoring loop in NodeHub, with each destination scoped to the data it actually supports." actions={[{ label: "Manage license inventory", href: "#/licenses", detail: "Search, select, export, and review license-level actions." }, { label: "Inspect fleet performance", href: "#/nodes", detail: "Compare node health and reward windows across returned records." }, { label: "Compare trends", href: "#/trends", detail: "Review account rewards alongside uptime and per-license activity." }, { label: "Review bridge activity", href: "#/bridge", detail: "Inspect network routes and assets currently in transit." }]} />
  </div>;
}

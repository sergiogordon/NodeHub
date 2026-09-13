import { ArrowRight, CalendarDays, CircleDollarSign, FileKey2, Network, TrendingUp } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { Trend } from "./earnings-trend";
import { DataTable } from "./data-table";
import { formatRewardsUsd as formatRewards, formatDate } from "../lib/reward-format";
import { RewardValuationNote } from "./reward-valuation-note";
import type { DashboardSummary } from "../lib/bff-client";

const count = (value: number | null | undefined) => value == null ? "—" : value.toLocaleString();
export function SectionLink({ page, children, className = "" }: { page: "rewards" | "nodes" | "licenses" | "bridge"; children: React.ReactNode; className?: string }) {
  return <a href={"#/" + page} className={"section-link " + className}>{children}<ArrowRight size={15} aria-hidden="true" /></a>;
}

export function Overview({ data, missing }: { data: DashboardSummary; missing: string[] }) {
  const licenses = data.licenseSummary;
  const windows = data.rewardWindows;
  const summary = [
    { label: "Available rewards", value: formatRewards(data.balanceMicros), icon: CircleDollarSign, details: ["Recorded " + formatRewards(data.recordedMicros), "Pending " + formatRewards(data.pendingMicros)] },
    { label: "Today’s rewards", value: formatRewards(windows?.todayMicros), icon: CalendarDays, details: ["This week " + formatRewards(windows?.thisWeekMicros), "UTC daily total"] },
    { label: "Last 7 days", value: formatRewards(windows?.last7DaysMicros), icon: TrendingUp, details: ["Account allocations", "USD before fees"] },
    { label: "Leased licenses", value: count(licenses?.leasedLicensesCount), icon: FileKey2, details: ["Total " + count(licenses?.totalLicensesCount), "Active " + count(licenses?.activeLicensesCount)] },
  ];
  return <div className="overview-stack">
    <section className="stat-rail" aria-label="Account summary">
      {summary.map(({ label, value, icon: Icon, details }) => <div key={label} className="stat-rail-item">
        <div className="stat-rail-topline"><p className="stat-rail-label">{label}</p><span className="stat-rail-icon"><Icon size={15} aria-hidden="true" /></span></div>
        <p className="stat-rail-value break-all tabular-nums">{value}</p>
        <div className="stat-rail-details">{details.map(detail => <span key={detail}>{detail}</span>)}</div>
      </div>)}
    </section>
    <RewardValuationNote />
    <div className="overview-grid">
      <Trend daily={data.daily} unavailable={missing.includes("rewards.daily-statistics")} />
      <Card className="network-panel">
        <CardHeader><CardTitle>Your network</CardTitle><p className="panel-note">Current account reach and transfer state</p></CardHeader>
        <CardContent>
          <div className="network-list">
            <SectionLink page="nodes" className="network-row"><span className="flex min-w-0 items-center gap-3"><span className="network-row-icon"><Network size={15} aria-hidden="true" /></span><span className="network-row-label">Bound licenses</span></span><span className="network-row-value">{count(licenses?.boundLicensesCount)}</span></SectionLink>
            <SectionLink page="licenses" className="network-row"><span className="flex min-w-0 items-center gap-3"><span className="network-row-icon"><FileKey2 size={15} aria-hidden="true" /></span><span className="network-row-label">Recently valid licenses</span></span><span className="network-row-value">{count(licenses?.recentlyValidLicensesCount)}</span></SectionLink>
            <SectionLink page="bridge" className="network-row"><span className="flex min-w-0 items-center gap-3"><span className="network-row-icon"><CircleDollarSign size={15} aria-hidden="true" /></span><span className="network-row-label">Assets in transit</span></span><span className="network-row-value">{count(data.bridge.transitAssetCount)}</span></SectionLink>
          </div>
          <div className="mt-4 border-t border-[var(--border-soft)] pt-2"><SectionLink page="nodes">View node performance</SectionLink></div>
        </CardContent>
      </Card>
    </div>
    <Card className="table-panel mt-5"><CardHeader className="flex-row flex-wrap items-center justify-between gap-3"><div><CardTitle>Recent payouts</CardTitle><p className="panel-note mt-1">Latest completed reward withdrawals</p></div><SectionLink page="rewards">View rewards and history</SectionLink></CardHeader><CardContent>
      <DataTable label="Recent payouts" unavailable={missing.includes("rewards.withdrawals")} headers={["Date", "Rewards", "Status"]} rows={data.withdrawals.map(row => [formatDate(row.date), formatRewards(row.amountMicros), row.status])} empty="No payouts returned." />
    </CardContent></Card>
  </div>;
}

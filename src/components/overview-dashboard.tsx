import { ArrowRight } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { Trend } from "./earnings-trend";
import { DataTable } from "./data-table";
import { formatRewardsUsd as formatRewards, formatDate } from "../lib/reward-format";
import { RewardValuationNote } from "./reward-valuation-note";
import type { DashboardSummary } from "../lib/bff-client";

const count = (value: number | null | undefined) => value == null ? "—" : value.toLocaleString();
export function SectionLink({ page, children }: { page: "rewards" | "nodes" | "licenses" | "bridge"; children: React.ReactNode }) {
  return <a href={"#/" + page} className="inline-flex min-h-11 items-center gap-2 text-sm font-medium text-blue-700 hover:underline">{children}<ArrowRight size={15} aria-hidden="true" /></a>;
}

export function Overview({ data, missing }: { data: DashboardSummary; missing: string[] }) {
  const licenses = data.licenseSummary;
  const windows = data.rewardWindows;
  return <>
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {[
        { label: "Available rewards", value: formatRewards(data.balanceMicros), details: [["Total recorded", formatRewards(data.recordedMicros)], ["Pending", formatRewards(data.pendingMicros)]] },
        { label: "Today’s rewards", value: formatRewards(windows?.todayMicros), details: [["This week", formatRewards(windows?.thisWeekMicros)], ["Period", "As reported by Unetwork"]] },
        { label: "Last 7 days", value: formatRewards(windows?.last7DaysMicros), details: [["Source", "Account reward allocations"], ["Amounts", "USD · before withdrawal fees"]] },
        { label: "Leased licenses", value: count(licenses?.leasedLicensesCount), details: [["Total licenses", count(licenses?.totalLicensesCount)], ["Active licenses", count(licenses?.activeLicensesCount)]] },
      ].map(stat => <Card key={stat.label}><CardContent className="p-6">
        <p className="text-sm font-medium text-slate-600">{stat.label}</p>
        <p className="mt-3 break-all text-3xl font-semibold tracking-tight tabular-nums">{stat.value}</p>
        <dl className="mt-6 space-y-3 border-t border-slate-100 pt-4">{stat.details.map(([label, value]) => <div key={label}><dt className="text-xs text-slate-500">{label}</dt><dd className="mt-1 text-sm font-medium tabular-nums">{value}</dd></div>)}</dl>
      </CardContent></Card>)}
    </div>
    <RewardValuationNote />
    <div className="mt-5 grid gap-5 xl:grid-cols-[minmax(0,2fr)_minmax(260px,1fr)]">
      <Trend daily={data.daily} unavailable={missing.includes("rewards.daily-statistics")} />
      <Card><CardHeader><CardTitle>Your network</CardTitle></CardHeader><CardContent>
        <dl className="space-y-4 text-sm">
          <div className="flex justify-between gap-3"><dt className="text-slate-600">Bound licenses</dt><dd className="font-semibold">{count(licenses?.boundLicensesCount)}</dd></div>
          <div className="flex justify-between gap-3"><dt className="text-slate-600">Recently valid licenses</dt><dd className="font-semibold">{count(licenses?.recentlyValidLicensesCount)}</dd></div>
          <div className="flex justify-between gap-3"><dt className="text-slate-600">Assets in transit</dt><dd className="font-semibold">{count(data.bridge.transitAssetCount)}</dd></div>
        </dl>
        <div className="mt-5 flex flex-col border-t border-slate-100 pt-3"><SectionLink page="nodes">View node performance</SectionLink><SectionLink page="licenses">Browse licenses</SectionLink><SectionLink page="bridge">View bridge activity</SectionLink></div>
      </CardContent></Card>
    </div>
    <Card className="mt-5"><CardHeader className="flex-row flex-wrap items-center justify-between gap-3"><CardTitle>Recent payouts</CardTitle><SectionLink page="rewards">View rewards and history</SectionLink></CardHeader><CardContent>
      <DataTable label="Recent payouts" unavailable={missing.includes("rewards.withdrawals")} headers={["Date", "Rewards", "Status"]} rows={data.withdrawals.map(row => [formatDate(row.date), formatRewards(row.amountMicros), row.status])} empty="No payouts returned." />
    </CardContent></Card>
  </>;
}

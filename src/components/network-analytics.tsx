import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { DataTable } from "./data-table";
import { formatDate, formatRewardsUsd as formatRewards } from "../lib/reward-format";
import type { StatisticsOverview } from "../lib/bff-client";

type HourlyRecord = StatisticsOverview["incentivesByHour"][number];

function hourlyGeometry(rows: HourlyRecord[]) {
  const valid = rows.filter(row => Number.isSafeInteger(row.hourUtc) && Number.isSafeInteger(row.sumMicros));
  const min = Math.min(0, ...valid.map(row => row.sumMicros));
  const max = Math.max(0, ...valid.map(row => row.sumMicros));
  const scale = (value: number) => 190 - ((value - min) / (max - min || 1)) * 140;
  const baseline = scale(0);
  const byHour = new Map(valid.map(row => [row.hourUtc, row]));
  return { valid, min, max, baseline, scale, byHour };
}

function HourlyIncentives({ rows }: { rows: HourlyRecord[] }) {
  const geometry = hourlyGeometry(rows);
  return <Card className="chart-panel">
    <CardHeader><CardTitle>Hourly incentives</CardTitle><p className="panel-note">Returned account incentives grouped by UTC hour.</p></CardHeader>
    <CardContent>
      {!geometry.valid.length ? <p className="py-10 text-center text-sm text-[var(--text-muted)]">Hourly incentives are unavailable or no records were returned.</p> : <>
        <p className="mb-3 text-xs text-[var(--text-muted)]">USD gross reward value · UTC hour · unreturned hours remain unplotted</p>
        <svg className="chart-svg h-auto min-h-40 w-full" viewBox="0 0 790 225" role="img" aria-label="Hourly account incentives in USD">
          {[50, 95, 140, 190].map(y => <line key={y} x1="35" x2="755" y1={y} y2={y} stroke="var(--chart-grid)" strokeDasharray="4 4" />)}
          <line x1="35" x2="755" y1={geometry.baseline} y2={geometry.baseline} stroke="var(--chart-axis)" />
          <text x="27" y="54" textAnchor="end" fontSize="11" fill="var(--chart-label)">{formatRewards(geometry.max)}</text>
          <text x="27" y="194" textAnchor="end" fontSize="11" fill="var(--chart-label)">{formatRewards(geometry.min)}</text>
          {[0, 6, 12, 18, 23].map(hour => <text key={hour} x={35 + hour * 31} y="215" textAnchor={hour === 0 ? "start" : hour === 23 ? "end" : "middle"} fontSize="11" fill="var(--chart-label)">{String(hour).padStart(2, "0")}:00</text>)}
          {[...geometry.byHour.entries()].map(([hour, row]) => {
            const y = geometry.scale(row.sumMicros);
            const x = 28 + hour * 31;
            return <rect key={hour} x={x} y={Math.min(y, geometry.baseline)} width="16" height={Math.abs(geometry.baseline - y)} rx="3" fill="var(--chart-line)" opacity="0.82"><title>{`${String(hour).padStart(2, "0")}:00 UTC · ${formatRewards(row.sumMicros)} · ${row.allocationCount.toLocaleString()} allocations`}</title></rect>;
          })}
        </svg>
        <details className="mt-3 text-sm text-[var(--text-muted)]">
          <summary className="min-h-11 cursor-pointer py-3">View hourly incentive data</summary>
          <DataTable label="Hourly incentives" headers={["Hour (UTC)", "Rewards (USD)", "Allocations"]} rows={geometry.valid.sort((a, b) => a.hourUtc - b.hourUtc).map(row => [`${String(row.hourUtc).padStart(2, "0")}:00`, formatRewards(row.sumMicros), row.allocationCount.toLocaleString()])} empty="No hourly incentives returned." />
        </details>
      </>}
    </CardContent>
  </Card>;
}

function WithdrawalSummary({ rows }: { rows: StatisticsOverview["withdrawalsSummary"] }) {
  const summary = rows[0];
  return <Card className="table-panel">
    <CardHeader><CardTitle>Withdrawal summary</CardTitle><p className="panel-note">Account-level payout totals returned by Unetwork.</p></CardHeader>
    <CardContent>{!summary ? <p className="py-10 text-center text-sm text-[var(--text-muted)]">Withdrawal summary is unavailable.</p> : <dl className="grid gap-4 sm:grid-cols-2">
      <div><dt className="metric-label">Total withdrawn</dt><dd className="metric-value mt-2 text-2xl">{formatRewards(summary.totalWithdrawnMicros)}</dd></div>
      <div><dt className="metric-label">Withdrawals</dt><dd className="metric-value mt-2 text-2xl">{summary.withdrawalCount.toLocaleString()}</dd></div>
      <div><dt className="metric-label">Average withdrawal</dt><dd className="mt-2 text-lg font-semibold tabular-nums text-[var(--text-strong)]">{formatRewards(summary.avgWithdrawalMicros)}</dd></div>
      <div><dt className="metric-label">Pending</dt><dd className="mt-2 text-lg font-semibold tabular-nums text-[var(--text-strong)]">{formatRewards(summary.pendingMicros)} <span className="text-xs font-normal text-[var(--text-subtle)]">({summary.pendingCount.toLocaleString()})</span></dd></div>
      <div className="sm:col-span-2 border-t border-[var(--border-soft)] pt-4"><dt className="metric-label">Last withdrawal</dt><dd className="mt-2 text-sm font-medium tabular-nums text-[var(--text-strong)]">{summary.lastWithdrawalMicros == null ? "—" : formatRewards(summary.lastWithdrawalMicros)} <span className="font-normal text-[var(--text-subtle)]">· {formatDate(summary.lastWithdrawalAt)}</span></dd></div>
    </dl>}</CardContent>
  </Card>;
}

export function NetworkAnalytics({ data }: { data: StatisticsOverview }) {
  return <section aria-label="Network analytics" className="mt-5 grid gap-5 xl:grid-cols-[1.35fr_1fr]">
    <HourlyIncentives rows={data.incentivesByHour ?? []} />
    <WithdrawalSummary rows={data.withdrawalsSummary ?? []} />
  </section>;
}

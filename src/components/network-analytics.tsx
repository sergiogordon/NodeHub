import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { DataTable } from "./data-table";
import { formatDate, formatRewardsUsd as formatRewards } from "../lib/reward-format";
import type { StatisticsOverview } from "../lib/bff-client";
import { ChartEmpty, ChartHeadline, ChartLegend, ChartStat, type ChartConfig } from "./ui/chart";
import { SeriesChart, microsDomain, type SeriesChartPoint } from "./series-chart";

type HourlyRecord = StatisticsOverview["incentivesByHour"][number];

const HOUR_CONFIG: ChartConfig = { primary: { label: "Incentives (USD)", color: "var(--chart-1)" } };
const hourLabel = (hour: number) => `${String(hour).padStart(2, "0")}:00`;

function HourlyIncentives({ rows }: { rows: HourlyRecord[] }) {
  const valid = rows.filter(row => Number.isSafeInteger(row.hourUtc) && row.hourUtc >= 0 && row.hourUtc < 24 && Number.isSafeInteger(row.sumMicros));
  const byHour = new Map(valid.map(row => [row.hourUtc, row]));
  const peak = valid.reduce<HourlyRecord | null>((best, row) => best === null || row.sumMicros > best.sumMicros ? row : best, null);
  const domain = microsDomain(valid.map(row => BigInt(row.sumMicros)));
  const points: SeriesChartPoint[] = Array.from({ length: 24 }, (_, hour) => {
    const row = byHour.get(hour);
    const summary = row ? `${hourLabel(hour)} UTC · ${formatRewards(row.sumMicros)} · ${row.allocationCount.toLocaleString()} allocations` : `${hourLabel(hour)} UTC · no record returned`;
    return {
      key: String(hour),
      slot: hour,
      value: row ? row.sumMicros : null,
      label: summary,
      title: row ? summary : undefined,
      xLabel: hourLabel(hour),
      tooltip: {
        title: `${hourLabel(hour)} UTC`,
        items: row
          ? [{ key: "rewards", label: "Incentives", value: formatRewards(row.sumMicros), series: "primary", indicator: "bar" }, { key: "allocations", label: "Allocations", value: row.allocationCount.toLocaleString(), indicator: "dot", color: "var(--chart-2)", muted: true }]
          : [{ key: "none", label: "No record returned", value: "—", indicator: "dot", color: "var(--chart-2)", muted: true }],
      },
    };
  });
  return <Card className="chart-panel">
    <CardHeader><CardTitle>Hourly incentives</CardTitle><p className="panel-note">Returned account incentives grouped by UTC hour.</p></CardHeader>
    <CardContent>
      {!valid.length ? <ChartEmpty>Hourly incentives are unavailable or no records were returned.</ChartEmpty> : <>
        <div className="chart-summary">
          <div className="chart-summary-stats">
            <ChartHeadline label={`Peak hour · ${hourLabel(peak!.hourUtc)} UTC`} value={formatRewards(peak!.sumMicros)} detail={`${peak!.allocationCount.toLocaleString()} allocations`} />
            <ChartStat label="Hours returned" value={`${valid.length} of 24`} />
          </div>
          <ChartLegend items={[{ key: "rewards", label: "USD gross reward value", indicator: "bar", series: "primary" }]} config={HOUR_CONFIG} />
        </div>
        <SeriesChart config={HOUR_CONFIG} ariaLabel="Hourly account incentives in USD" points={points} slots={24} type="bar" domain={domain} height={232} maxBarWidth={18} xLabelSpacing={48} />
        <p className="chart-footnote">UTC hour · unreturned hours remain unplotted.</p>
        <details className="mt-3 text-sm text-[var(--text-muted)]">
          <summary className="min-h-11 cursor-pointer py-3">View hourly incentive data</summary>
          <DataTable label="Hourly incentives" headers={["Hour (UTC)", "Rewards (USD)", "Allocations"]} rows={[...valid].sort((a, b) => a.hourUtc - b.hourUtc).map(row => [hourLabel(row.hourUtc), formatRewards(row.sumMicros), row.allocationCount.toLocaleString()])} empty="No hourly incentives returned." />
        </details>
      </>}
    </CardContent>
  </Card>;
}

function WithdrawalSummary({ rows }: { rows: StatisticsOverview["withdrawalsSummary"] }) {
  const summary = rows[0];
  return <Card className="table-panel withdrawal-summary">
    <CardHeader><CardTitle>Withdrawal summary</CardTitle><p className="panel-note">Account-level payout totals returned by Unetwork.</p></CardHeader>
    <CardContent>{!summary ? <p className="py-10 text-center text-sm text-[var(--text-muted)]">Withdrawal summary is unavailable.</p> : <dl className="withdrawal-summary-grid">
      <div className="withdrawal-summary-total"><dt className="metric-label">Total withdrawn</dt><dd className="metric-value mt-2">{formatRewards(summary.totalWithdrawnMicros)}</dd></div>
      <div><dt className="metric-label">Withdrawals</dt><dd className="metric-value mt-2">{summary.withdrawalCount.toLocaleString()}</dd></div>
      <div><dt className="metric-label">Average withdrawal</dt><dd className="withdrawal-secondary-value mt-2">{formatRewards(summary.avgWithdrawalMicros)}</dd></div>
      <div><dt className="metric-label">Pending</dt><dd className="withdrawal-secondary-value mt-2">{formatRewards(summary.pendingMicros)} <span className="withdrawal-count">({summary.pendingCount.toLocaleString()})</span></dd></div>
      <div className="withdrawal-summary-last"><dt className="metric-label">Last withdrawal</dt><dd className="mt-2 text-sm font-medium tabular-nums text-[var(--text-strong)]">{summary.lastWithdrawalMicros == null ? "—" : formatRewards(summary.lastWithdrawalMicros)} <span className="font-normal text-[var(--text-subtle)]">· {formatDate(summary.lastWithdrawalAt)}</span></dd></div>
    </dl>}</CardContent>
  </Card>;
}

export function NetworkAnalytics({ data }: { data: StatisticsOverview }) {
  return <section aria-label="Network analytics" className="network-analytics">
    <HourlyIncentives rows={data.incentivesByHour ?? []} />
    <WithdrawalSummary rows={data.withdrawalsSummary ?? []} />
  </section>;
}

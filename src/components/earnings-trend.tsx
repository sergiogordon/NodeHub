import { useMemo, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { Button } from "./ui/button";
import { DataTable } from "./data-table";
import { earningsGeometry, earningsSeries, type DailyEarning, type EarningsRange } from "../lib/earnings-series";
import { formatDate, formatRewardsUsd as formatRewards } from "../lib/reward-format";

const PAGE_SIZE = 25;
const axisLabel = (amount: bigint) => amount > -1000000n && amount < 1000000n ? formatRewards(amount) : new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 2, minimumFractionDigits: 2 }).format(Number(amount) / 1e6);

export function Trend({ daily, unavailable = false, boundedPeriod }: { daily: DailyEarning[]; unavailable?: boolean; boundedPeriod?: string }) {
  const [range, setRange] = useState<EarningsRange>(boundedPeriod ? "All" : "30D");
  const [cumulative, setCumulative] = useState(false);
  const [chartType, setChartType] = useState<"line" | "area" | "bar">("bar");
  const [showData, setShowData] = useState(false);
  const [page, setPage] = useState(1);
  const series = useMemo(() => earningsSeries(daily, range, cumulative), [daily, range, cumulative]);
  const geometry = useMemo(() => earningsGeometry(series.points), [series.points]);
  const pageCount = Math.max(1, Math.ceil(series.points.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const tableRows = showData ? series.points.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE).map(point => [formatDate(point.date), formatRewards(point.amountMicros)]) : [];

  if (unavailable) return <Card><CardHeader><CardTitle>Earnings trend</CardTitle></CardHeader><CardContent><p className="py-10 text-center text-sm text-slate-600">Earnings history is temporarily unavailable.</p></CardContent></Card>;
  return <Card>
    <CardHeader className="gap-3"><div className="flex flex-wrap items-center justify-between gap-3"><CardTitle>Earnings trend</CardTitle>
      <div className="flex flex-wrap gap-3"><label className="flex items-center gap-2 text-xs text-slate-600">Chart<select aria-label="Earnings chart type" value={chartType} onChange={event => setChartType(event.target.value as typeof chartType)} className="min-h-11 rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-700"><option value="bar">Bar</option><option value="line">Line</option><option value="area">Area</option></select></label>
      <label className="flex items-center gap-2 text-xs text-slate-600">View<select aria-label="Earnings view" value={cumulative ? "cumulative" : "daily"} onChange={event => { setCumulative(event.target.value === "cumulative"); setPage(1); }} className="min-h-11 rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-700"><option value="daily">Daily</option><option value="cumulative">Cumulative</option></select></label></div>
    </div>{!boundedPeriod && <div role="group" aria-label="Chart period" className="flex flex-wrap gap-1">
      {(["1D", "7D", "30D", "90D", "All"] as const).map(value => <Button key={value} variant={range === value ? "outline" : "ghost"} size="sm" aria-pressed={range === value} onClick={() => { setRange(value); setPage(1); }}>{value}</Button>)}
    </div>}</CardHeader>
    <CardContent>
      <p className="mb-3 text-xs text-slate-600">USD · UTC dates · {boundedPeriod ? boundedPeriod + " · " : range === "1D" ? "Today so far · daily total, not hourly samples · " : ""}{cumulative ? "Cumulative total of records in this period" : "Daily rewards"}</p>
      {(series.invalidRecords > 0 || series.missingAmounts > 0) && <p role="status" className="mb-3 rounded-lg bg-amber-50 p-3 text-xs leading-5 text-amber-900">Some earnings records are incomplete. Missing values are not counted as zero{cumulative ? "; totals after a missing value are unavailable" : ""}.</p>}
      {geometry.plot.some(point => point.y !== null) ? <>
        <svg className="h-auto min-h-40 w-full" viewBox="0 0 770 215" role="img" aria-label={(cumulative ? "Cumulative" : "Daily") + " rewards for " + (boundedPeriod ?? range) + " · " + chartType + " chart in USD"}>
          {[30, 80, 130, 180].map(y => <line key={y} x1="85" x2="735" y1={y} y2={y} stroke="var(--chart-grid)" strokeDasharray="4 4" />)}
          <line x1="85" x2="735" y1={geometry.zeroY} y2={geometry.zeroY} stroke="var(--chart-axis)" />
          {geometry.max !== geometry.min && <text x="75" y="34" textAnchor="end" fontSize="11" fill="var(--chart-label)">{axisLabel(geometry.max)}</text>}
          <text x="75" y="184" textAnchor="end" fontSize="11" fill="var(--chart-label)">{axisLabel(geometry.min)}</text>
          {chartType === "bar" ? <path d={geometry.bars.map(bar => `M${bar.x},${bar.y}h${bar.width}v${bar.height}h${-bar.width}Z`).join(" ")} fill="var(--chart-line)" opacity="0.8" /> : <>
            {chartType === "area" && <path d={geometry.area} fill="var(--chart-line)" opacity="0.15" />}
            <path d={geometry.line} fill="none" stroke="var(--chart-line)" strokeWidth="2.5" />
            <path d={geometry.markers} fill="none" stroke="var(--chart-line)" strokeWidth="5" strokeLinecap="round" />
          </>}
          {geometry.tooltipPoints.map(point => <circle key={point.date} cx={point.x} cy={point.y!} r="4" fill="transparent"><title>{point.date + ": " + formatRewards(point.amountMicros) + " rewards"}</title></circle>)}
          {series.points.length === 1 ? <text x="410" y="207" textAnchor="middle" fontSize="11" fill="var(--chart-label)">{series.points[0].date}</text> : <>
            <text x="85" y="207" fontSize="11" fill="var(--chart-label)">{series.points[0].date}</text>
            <text x="735" y="207" textAnchor="end" fontSize="11" fill="var(--chart-label)">{series.points.at(-1)?.date}</text>
          </>}
        </svg>
        <p className="mt-2 text-xs text-slate-600">Gaps indicate days without a returned record.</p>
      </> : <p className="py-10 text-center text-sm text-slate-600">{series.missingAmounts || series.invalidRecords ? "Earnings records could not be plotted." : "No earnings recorded in this period."}</p>}
      {series.points.length > 0 && <details className="mt-4 text-sm text-slate-600" open={showData} onToggle={event => setShowData(event.currentTarget.open)}>
        <summary className="min-h-11 cursor-pointer py-3">View earnings data</summary>
        {showData && <><DataTable label="Earnings by UTC day" headers={["Date (UTC)", cumulative ? "Cumulative rewards (USD)" : "Daily rewards (USD)"]} rows={tableRows} />
          {pageCount > 1 && <nav aria-label="Chart data pagination" className="mt-3 flex flex-wrap items-center justify-between gap-3"><span className="text-xs">Page {currentPage} of {pageCount}</span><div className="flex gap-2"><Button variant="outline" size="sm" disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)}>Previous</Button><Button variant="outline" size="sm" disabled={currentPage >= pageCount} onClick={() => setPage(currentPage + 1)}>Next</Button></div></nav>}
        </>}
      </details>}
    </CardContent>
  </Card>;
}

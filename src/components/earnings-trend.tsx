import { useMemo, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { Button } from "./ui/button";
import { DataTable } from "./data-table";
import { CHART_CENTER_X, CHART_END_X, CHART_START_X } from "../lib/chart-layout";
import { earningsGeometry, earningsSeries, type DailyEarning, type EarningsRange } from "../lib/earnings-series";
import { buildObservedEarningLicenseHistory, type EarningLicenseSnapshot } from "../lib/earning-license-series";
import { linePath } from "../lib/chart-paths";
import { formatCompactRewardsUsd, formatDate, formatRewardsUsd as formatRewards } from "../lib/reward-format";

const PAGE_SIZE = 25;
const axisLabel = (amount: bigint) => formatCompactRewardsUsd(amount);
type OverlaySource = "daily-allocations" | "scan-licenses";

type TooltipPoint = {
  key: string;
  label: string;
  x: number;
  y: number;
  rewardY: number | null;
  overlayY: number | null;
  amountMicros: bigint | null;
  overlayCount: number | null;
  overlaySource: OverlaySource | null;
};

function tooltipPosition(point: TooltipPoint) {
  return {
    x: Math.max(92, Math.min(535, point.x - 106)),
    y: Math.max(8, Math.min(112, point.y - 72)),
  };
}

function ChartTooltip({ point }: { point: TooltipPoint | null }) {
  if (!point) return null;
  const position = tooltipPosition(point);
  const overlayText = point.overlayCount === null ? point.overlaySource === "daily-allocations" ? "Reward allocations: unavailable" : point.overlaySource === "scan-licenses" ? "Licenses earning: unavailable" : "Earning count: unavailable" : point.overlaySource === "daily-allocations" ? `${point.overlayCount.toLocaleString()} reward allocations` : `${point.overlayCount.toLocaleString()} licenses earning`;
  return <g data-chart-tooltip="true" role="status" aria-live="polite" pointerEvents="none">
    <rect x={position.x} y={position.y} width="218" height="68" rx="8" fill="var(--surface-elevated)" stroke="var(--border-strong)" />
    <text x={position.x + 12} y={position.y + 17} fontSize="11" fontWeight="600" fill="var(--text-strong)">{point.label}</text>
    <text x={position.x + 12} y={position.y + 36} fontSize="11" fill="var(--text-muted)">Rewards: {point.amountMicros === null ? "Unavailable" : formatRewards(point.amountMicros)}</text>
    <text x={position.x + 12} y={position.y + 54} fontSize="11" fill={point.overlayCount === null ? "var(--text-muted)" : "var(--chart-secondary)"}>{overlayText}</text>
  </g>;
}

function tooltipAriaLabel(point: TooltipPoint) {
  const overlayText = point.overlayCount === null ? point.overlaySource === "daily-allocations" ? "Reward allocations unavailable" : point.overlaySource === "scan-licenses" ? "Licenses earning unavailable" : "Earning count unavailable" : point.overlaySource === "daily-allocations" ? `${point.overlayCount.toLocaleString()} reward allocations` : `${point.overlayCount.toLocaleString()} licenses earning`;
  return `${point.label}. Rewards ${point.amountMicros === null ? "unavailable" : formatRewards(point.amountMicros)}. ${overlayText}.`;
}

function overlayY(value: number | null, maximum: number) {
  if (value === null) return null;
  return 180 - (value / maximum) * 150;
}

export function Trend({
  daily,
  unavailable = false,
  boundedPeriod,
  earningHistory = [],
}: {
  daily: DailyEarning[];
  unavailable?: boolean;
  boundedPeriod?: string;
  earningHistory?: EarningLicenseSnapshot[];
}) {
  const [range, setRange] = useState<EarningsRange>(boundedPeriod ? "All" : "30D");
  const [cumulative, setCumulative] = useState(false);
  const [chartType, setChartType] = useState<"line" | "area" | "bar">("bar");
  const [showData, setShowData] = useState(false);
  const [activePointKey, setActivePointKey] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const observedHistory = useMemo(() => buildObservedEarningLicenseHistory({ daily, history: earningHistory }, "24H"), [daily, earningHistory]);
  const historyByDate = useMemo(() => new Map(observedHistory.map(row => [row.date, row.licenseCount])), [observedHistory]);
  const rewardSeries = useMemo(() => earningsSeries(daily, range, cumulative), [daily, range, cumulative]);
  const dailyAllocationByDate = useMemo(() => new Map(rewardSeries.points.filter(point => point.allocationCount !== null).map(point => [point.date, point.allocationCount as number])), [rewardSeries.points]);
  const hasDailyAllocationData = dailyAllocationByDate.size > 0;
  const scanChartDaily = useMemo(() => {
    const byDate = new Map(daily.map(row => [row.date, row]));
    for (const observation of observedHistory) {
      if (!byDate.has(observation.date)) byDate.set(observation.date, { date: observation.date, amountMicros: null });
    }
    return [...byDate.values()];
  }, [daily, observedHistory]);
  const scanSeries = useMemo(() => earningsSeries(scanChartDaily, range, false), [scanChartDaily, range]);
  const hasScanDataInRange = scanSeries.points.some(point => historyByDate.has(point.date));
  // The scan is the only source that is verified to count distinct licenses.
  // Daily allocationCount values remain useful as a denser fallback, but are
  // never presented as a license count.
  const overlaySource: OverlaySource | null = cumulative ? null : hasScanDataInRange ? "scan-licenses" : hasDailyAllocationData ? "daily-allocations" : null;
  const overlayEnabled = overlaySource !== null;
  const overlayCountByDate = overlaySource === "daily-allocations" ? dailyAllocationByDate : overlaySource === "scan-licenses" ? historyByDate : null;
  const chartDaily = overlaySource === "scan-licenses" ? scanChartDaily : daily;
  const series = useMemo(() => earningsSeries(chartDaily, range, cumulative), [chartDaily, range, cumulative]);
  const geometry = useMemo(() => earningsGeometry(series.points), [series.points]);
  const pageCount = Math.max(1, Math.ceil(rewardSeries.points.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const tableRows = showData ? rewardSeries.points.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE).map(point => [formatDate(point.date), formatRewards(point.amountMicros)]) : [];
  const known = rewardSeries.points.filter(point => point.amountMicros !== null);
  const total = known.length === rewardSeries.points.length && rewardSeries.points.length ? known.reduce((sum, point) => sum + point.amountMicros!, 0n) : null;
  const average = total !== null && rewardSeries.points.length ? total / BigInt(rewardSeries.points.length) : null;
  const maxOverlayCount = Math.max(0, ...series.points.map(point => overlayCountByDate?.get(point.date) ?? 0));
  const overlayAxisMaximum = Math.max(1, maxOverlayCount);
  const overlayPoints = series.points.map((point, index) => {
    const count = overlayCountByDate?.get(point.date) ?? null;
    return count === null ? null : { x: geometry.plot[index].x, y: overlayY(count, overlayAxisMaximum)! };
  });
  const overlayObservedPoints = overlayPoints.filter((point): point is { x: number; y: number } => point !== null);
  const overlayPath = linePath(overlayPoints);
  const tooltipPoints: TooltipPoint[] = series.points.map((point, index) => {
    const rewardY = geometry.plot[index].y;
    const count = overlayCountByDate?.get(point.date) ?? null;
    const countY = overlayEnabled ? overlayY(count, overlayAxisMaximum) : null;
    return { key: point.date, label: formatDate(point.date) + " (UTC)", x: geometry.plot[index].x, y: rewardY ?? countY ?? 180, rewardY, overlayY: countY, amountMicros: point.amountMicros, overlayCount: overlayEnabled ? count : null, overlaySource };
  }).filter(point => point.rewardY !== null || point.overlayY !== null);
  const activeTooltip = tooltipPoints.find(point => point.key === activePointKey) ?? null;
  const latestOverlayEntry = useMemo(() => {
    if (!overlayCountByDate) return null;
    for (let index = series.points.length - 1; index >= 0; index--) {
      const point = series.points[index];
      const count = overlayCountByDate.get(point.date);
      if (count !== undefined) return { date: point.date, count };
    }
    return null;
  }, [series.points, overlayCountByDate]);
  const hasPlottablePoint = geometry.plot.some(point => point.y !== null) || overlayObservedPoints.length > 0;
  const showBarLabels = !overlayEnabled && geometry.bars.length > 0 && geometry.bars.length <= 10 && geometry.bars[0].width >= 22;
  const title = overlaySource === "daily-allocations" ? "Earnings & reward allocations" : overlaySource === "scan-licenses" ? "Earnings & earning licenses" : "Earnings trend";
  const description = overlaySource === "daily-allocations" ? "Daily rewards (bars) and reward allocations reported that day (line)." : overlaySource === "scan-licenses" ? "Daily rewards (bars) and licenses earning in the last 24 hours (line)." : "Reward movement across returned UTC records";

  if (unavailable) return <Card className="chart-panel"><CardHeader><CardTitle>Earnings trend</CardTitle></CardHeader><CardContent><p className="py-10 text-center text-sm text-[var(--text-muted)]">Earnings history is temporarily unavailable.</p></CardContent></Card>;
  return <Card className="chart-panel">
    <CardHeader className="gap-3"><div className="chart-toolbar"><div><CardTitle>{title}</CardTitle><p className="panel-note mt-1">{description}</p></div>
      <div className="chart-controls">{!boundedPeriod && <div role="group" aria-label="Chart period" className="chart-periods">
      {["1D", "7D", "30D", "90D", "All"].map(value => <Button key={value} variant={range === value ? "outline" : "ghost"} size="sm" aria-pressed={range === value} onClick={() => { setRange(value as EarningsRange); setPage(1); }}>{value}</Button>)}
    </div>}<label className="chart-control-label">Chart<select aria-label="Earnings chart type" value={chartType} onChange={event => setChartType(event.target.value as typeof chartType)} className="ui-select"><option value="bar">Bar</option><option value="line">Line</option><option value="area">Area</option></select></label>
      <label className="chart-control-label">View<select aria-label="Earnings view" value={cumulative ? "cumulative" : "daily"} onChange={event => { setCumulative(event.target.value === "cumulative"); setPage(1); }} className="ui-select"><option value="daily">Daily</option><option value="cumulative">Cumulative</option></select></label></div>
    </div></CardHeader>
    <CardContent>
      <div className="chart-meta-row"><p className="text-xs text-[var(--text-muted)]">USD · UTC dates · {boundedPeriod ? boundedPeriod + " · " : range === "1D" ? "Today so far · daily total, not hourly samples · " : ""}{cumulative ? "Cumulative total of records in this period" : "Daily rewards"}</p>{overlayEnabled ? <div className="chart-legend chart-overlay-legend" aria-label="Chart legend"><span><i className="chart-legend-line chart-legend-line-reward" aria-hidden="true" />Rewards</span><span><i className="chart-legend-line chart-legend-line-license" aria-hidden="true" />{overlaySource === "daily-allocations" ? "Reward allocations" : "Licenses earning"}</span></div> : (hasDailyAllocationData || hasScanDataInRange) && cumulative ? <p className="chart-overlay-status">Overlay data is available in Daily view.</p> : <p className="chart-overlay-status">No per-day overlay data is available yet.</p>}</div>
      {(rewardSeries.invalidRecords > 0 || rewardSeries.missingAmounts > 0) && <p role="status" className="state-callout mb-3 p-3 text-xs leading-5">Some earnings records are incomplete. Missing values are not counted as zero{cumulative ? "; totals after a missing value are unavailable" : ""}.</p>}
      {hasPlottablePoint ? <>
        <div className="chart-kpis">
          <div><p className="metric-label">Total rewards</p><p className="metric-value mt-2">{formatRewards(total)}</p></div>
          <div><p className="metric-label">Avg / day</p><p className="metric-value mt-2">{formatRewards(average)}</p></div>
          <div><p className="metric-label">{overlayEnabled ? overlaySource === "daily-allocations" ? "Latest reward allocations" : "Latest licenses earning" : "Returned days"}</p><p className="metric-value mt-2">{overlayEnabled ? latestOverlayEntry?.count.toLocaleString() ?? "—" : rewardSeries.points.length.toLocaleString()}</p>{overlayEnabled && latestOverlayEntry && <p className="chart-kpi-note">{overlaySource === "daily-allocations" ? "On " : "Observed "}{formatDate(latestOverlayEntry.date)}</p>}</div>
        </div>
        <svg className="chart-svg h-auto min-h-40 w-full" viewBox="0 0 770 215" role="img" aria-label={(overlayEnabled ? "Daily rewards and " + (overlaySource === "daily-allocations" ? "reward allocations" : "licenses earning") : cumulative ? "Cumulative rewards" : "Daily rewards") + " for " + (boundedPeriod ?? range) + " · " + chartType + " chart in USD"}>
          <defs><linearGradient id="earnings-reward-bars" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor="var(--chart-bar-top)" /><stop offset="100%" stopColor="var(--chart-bar-bottom)" /></linearGradient></defs>
          {[30, 80, 130, 180].map(y => <line key={y} x1={CHART_START_X} x2={CHART_END_X} y1={y} y2={y} stroke="var(--chart-grid)" strokeDasharray="3 5" />)}
          <line x1={CHART_START_X} x2={CHART_END_X} y1={geometry.zeroY} y2={geometry.zeroY} stroke="var(--chart-axis)" />
          {geometry.max !== geometry.min && <text x="75" y="34" textAnchor="end" fontSize="11" fill="var(--chart-label)" fontFamily="Geist Mono, ui-monospace, monospace">{axisLabel(geometry.max)}</text>}
          <text x="75" y="184" textAnchor="end" fontSize="11" fill="var(--chart-label)" fontFamily="Geist Mono, ui-monospace, monospace">{axisLabel(geometry.min)}</text>
          {overlayEnabled && <><text x="760" y="34" fontSize="11" fill="var(--chart-secondary)" fontFamily="Geist Mono, ui-monospace, monospace">{maxOverlayCount.toLocaleString()}</text><text x="760" y="184" fontSize="11" fill="var(--chart-secondary)" fontFamily="Geist Mono, ui-monospace, monospace">0</text></>}
          {chartType === "bar" ? <>
            {geometry.bars.map(bar => <rect key={bar.date} x={bar.x} y={bar.y} width={bar.width} height={bar.height} rx={Math.min(6, bar.width / 3)} fill="url(#earnings-reward-bars)" opacity={activePointKey && activePointKey !== bar.date ? 0.45 : 1} />)}
            {showBarLabels && geometry.bars.map(bar => bar.amountMicros === null ? null : <text key={`label-${bar.date}`} x={bar.x + bar.width / 2} y={Math.max(14, bar.y - 8)} textAnchor="middle" fontSize="11" fontWeight="500" fontFamily="Geist Mono, ui-monospace, monospace" fill="var(--text-strong)" opacity={activePointKey && activePointKey !== bar.date ? 0.45 : 1}>{axisLabel(bar.amountMicros)}</text>)}
            {overlayEnabled && <><path d={overlayPath} fill="none" stroke="var(--chart-secondary)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />{overlayObservedPoints.map(point => <circle key={`overlay-bar-${point.x}`} cx={point.x} cy={point.y} r="3.5" fill="var(--chart-secondary)" />)}</>}
          </> : <>
            {chartType === "area" && <path d={geometry.area} fill="var(--chart-line)" opacity="0.15" />}
            <path d={geometry.line} fill="none" stroke="var(--chart-line)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
            <path d={geometry.markers} fill="none" stroke="var(--chart-line)" strokeWidth="5" strokeLinecap="round" />
            {overlayEnabled && <><path d={overlayPath} fill="none" stroke="var(--chart-secondary)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />{overlayObservedPoints.map(point => <circle key={`overlay-${point.x}`} cx={point.x} cy={point.y} r="3.5" fill="var(--chart-secondary)" />)}</>}
          </>}
          {activeTooltip && <line x1={activeTooltip.x} x2={activeTooltip.x} y1="28" y2={geometry.zeroY} stroke="var(--chart-secondary)" strokeOpacity="0.55" />}
          {tooltipPoints.map(point => <circle key={`hit-${point.key}`} cx={point.x} cy={point.y} r="18" fill="transparent" tabIndex={0} role="img" aria-label={tooltipAriaLabel(point)} onMouseEnter={() => setActivePointKey(point.key)} onMouseLeave={() => setActivePointKey(null)} onFocus={() => setActivePointKey(point.key)} onBlur={() => setActivePointKey(null)}><title>{point.key + ": " + (point.amountMicros === null ? "Rewards unavailable" : formatRewards(point.amountMicros)) + " rewards"}</title></circle>)}
          <ChartTooltip point={activeTooltip} />
          {series.points.length === 1 ? <text x={CHART_CENTER_X} y="207" textAnchor="middle" fontSize="11" fill="var(--chart-label)">{series.points[0].date}</text> : <>{series.points.length > 0 && <text x={CHART_START_X} y="207" fontSize="11" fill="var(--chart-label)">{series.points[0].date}</text>}<text x={CHART_END_X} y="207" textAnchor="end" fontSize="11" fill="var(--chart-label)">{series.points.at(-1)?.date}</text></>}
        </svg>
        <p className="mt-2 text-xs text-[var(--text-muted)]">{overlaySource === "daily-allocations" ? "The line shows provider-reported reward allocations for each UTC day; it is not a distinct-license count." : overlaySource === "scan-licenses" ? "The green line uses completed 24-hour fleet scans only. Missing scan days remain gaps; no count is interpolated." : "Gaps indicate days without a returned record."}</p>
      </> : <p className="py-10 text-center text-sm text-[var(--text-muted)]">{rewardSeries.missingAmounts || rewardSeries.invalidRecords ? "Earnings records could not be plotted." : hasScanDataInRange ? "No reward or earning-license observations are available in this period." : "No earnings recorded in this period."}</p>}
      {rewardSeries.points.length > 0 && <details className="mt-4 text-sm text-[var(--text-muted)]" open={showData} onToggle={event => setShowData(event.currentTarget.open)}>
        <summary className="min-h-11 cursor-pointer py-3">View earnings data</summary>
        {showData && <><DataTable label="Earnings by UTC day" headers={["Date (UTC)", cumulative ? "Cumulative rewards (USD)" : "Daily rewards (USD)"]} rows={tableRows} />
          {pageCount > 1 && <nav aria-label="Chart data pagination" className="mt-3 flex flex-wrap items-center justify-between gap-3"><span className="text-xs">Page {currentPage} of {pageCount}</span><div className="flex gap-2"><Button variant="outline" size="sm" disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)}>Previous</Button><Button variant="outline" size="sm" disabled={currentPage >= pageCount} onClick={() => setPage(currentPage + 1)}>Next</Button></div></nav>}
        </>}
      </details>}
    </CardContent>
  </Card>;
}

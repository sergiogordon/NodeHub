import { useEffect, useId, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { Button } from "./ui/button";
import { DataTable } from "./data-table";
import { CHART_CENTER_X, CHART_END_X, CHART_START_X } from "../lib/chart-layout";
import { earningsGeometry, earningsSeries, type DailyEarning, type EarningsRange } from "../lib/earnings-series";
import { buildDailyAllocationSeries, pendingStackable, type DailyAllocationPoint } from "../lib/daily-allocations";
import { linePath } from "../lib/chart-paths";
import { formatCompactRewardsUsd, formatDate, formatRewardsUsd as formatRewards, formatTimestampUtc } from "../lib/reward-format";
import { earningsRangeToOperatorWindow, operatorWindowToEarningsRange, useOperatorContext } from "../lib/operator-context";
import { useDailyAllocations } from "./daily-allocations-provider";

const PAGE_SIZE = 25;
const TOOLTIP_WIDTH = 240;
const axisLabel = (amount: bigint) => formatCompactRewardsUsd(amount);
const VALUE_LABEL_GAP = 70;
const AXIS_DIVISIONS = 5;

function dayLabel(date: string) {
  return new Date(date + "T00:00:00.000Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

function valueLabelY(barTop: number, negative: boolean) {
  return negative ? Math.min(198, barTop + 22) : Math.max(13, barTop - 28);
}

function licenseLabelPosition(pointY: number, rewardLabelY: number | null) {
  const candidates = [
    { y: Math.max(32, pointY - 42), side: "above" as const, feasible: pointY >= Math.max(32, pointY - 42) + 30 },
    { y: Math.min(158, pointY + 18), side: "below" as const, feasible: Math.min(158, pointY + 18) >= pointY + 14 },
  ].filter(candidate => candidate.feasible);
  if (rewardLabelY === null || candidates.length < 2) return candidates[0] ?? { y: Math.max(32, pointY - 42), side: "above" as const };
  const overlap = (y: number) => Math.max(0, Math.min(y + 22, rewardLabelY + 4) - Math.max(y, rewardLabelY - 9));
  return candidates.sort((left, right) => overlap(left.y) - overlap(right.y) || (left.side === "above" ? -1 : 1))[0];
}

type TooltipRow = { text: string; tone: "strong" | "muted" | "pending" | "license" };

type TooltipPoint = {
  key: string;
  label: string;
  x: number;
  y: number;
  hitX: number;
  hitWidth: number;
  amountMicros: bigint | null;
  unlockedMicros: bigint | null;
  pendingMicros: bigint | null;
  /** True only when a pending amount exists and cannot be drawn as a stack. */
  pendingUnstacked: boolean;
  licenseCount: number | null;
  soFar: boolean;
};

function tooltipRows(point: TooltipPoint): TooltipRow[] {
  const rows: TooltipRow[] = [{ text: point.label, tone: "strong" }];
  rows.push({ text: `Rewards: ${point.amountMicros === null ? "Unavailable" : formatRewards(point.amountMicros)}`, tone: "muted" });
  if (point.unlockedMicros !== null) rows.push({ text: `Unlocked: ${formatRewards(point.unlockedMicros)}`, tone: "muted" });
  if (point.pendingMicros !== null) rows.push({ text: `Pending: ${formatRewards(point.pendingMicros)}${point.pendingUnstacked ? " · not stacked" : ""}`, tone: "pending" });
  if (point.licenseCount !== null) rows.push({ text: `Earning licenses (UTC day): ${point.licenseCount.toLocaleString()}`, tone: "license" });
  return rows;
}

function tooltipPosition(point: TooltipPoint, height: number) {
  return {
    x: Math.max(92, Math.min(770 - TOOLTIP_WIDTH - 12, point.x - 106)),
    y: Math.max(8, Math.min(215 - height - 6, point.y - 34)),
  };
}

const TOOLTIP_COLOR: Record<TooltipRow["tone"], string> = {
  strong: "var(--text-strong)",
  muted: "var(--text-muted)",
  pending: "var(--chart-pending)",
  license: "var(--chart-secondary)",
};

function ChartTooltip({ point }: { point: TooltipPoint | null }) {
  if (!point) return null;
  const rows = tooltipRows(point);
  const height = 16 + rows.length * 18;
  const position = tooltipPosition(point, height);
  return <g data-chart-tooltip="true" role="status" aria-live="polite" pointerEvents="none">
    <rect x={position.x} y={position.y} width={TOOLTIP_WIDTH} height={height} rx="8" fill="var(--surface-elevated)" stroke="var(--border-strong)" />
    {rows.map((row, index) => <text key={row.text} x={position.x + 12} y={position.y + 18 + index * 18} fontSize="11" fontWeight={row.tone === "strong" ? 600 : 400} fill={TOOLTIP_COLOR[row.tone]}>{row.text}</text>)}
  </g>;
}

function tooltipAriaLabel(point: TooltipPoint) {
  return tooltipRows(point).map(row => row.text).join(". ") + ".";
}

function licenseY(value: number | null, maximum: number) {
  if (value === null) return null;
  return 180 - (value / maximum) * 150;
}

function axisMaximumWithHeadroom(value: bigint, minimumStep = 1n) {
  if (value <= 0n) return minimumStep * BigInt(AXIS_DIVISIONS);
  const padded = (value * 5n + 3n) / 4n;
  const targetStep = (padded + BigInt(AXIS_DIVISIONS - 1)) / BigInt(AXIS_DIVISIONS);
  const magnitude = 10n ** BigInt(targetStep.toString().length - 1);
  const factors = [20n, 25n, 30n, 40n, 50n, 60n, 80n, 100n, 120n, 160n, 200n];
  let step = factors
    .map(factor => (magnitude * factor + 19n) / 20n)
    .find(candidate => candidate >= targetStep) ?? magnitude * 10n;
  if (step < minimumStep) step = minimumStep;
  return step * BigInt(AXIS_DIVISIONS);
}

/**
 * Daily rewards and, when the account allocation read is available, the true
 * UTC-day earning-license count with that day's pending part stacked on the
 * unlocked bar. The allocation total is authoritative for a covered day
 * because it is the same source as its unlocked and pending parts.
 */
export function Trend({
  daily,
  unavailable = false,
  boundedPeriod,
  overview = false,
  range: rangeProp,
  defaultRange,
  onRangeChange,
  analysisMode = false,
  widget,
}: {
  daily: DailyEarning[];
  unavailable?: boolean;
  boundedPeriod?: string;
  /** Compact, read-only presentation used by the Overview command center. */
  overview?: boolean;
  /** Optional controlled period for analysis workspaces. */
  range?: EarningsRange;
  /** Initial period used when the chart is not controlled. */
  defaultRange?: EarningsRange;
  onRangeChange?: (range: EarningsRange) => void;
  /** Keep the chart focused on one visual and the parent summary. */
  analysisMode?: boolean;
  widget?: { title: string; range: EarningsRange; display: "bar" | "line" | "area" };
}) {
  const barFillId = useId().replace(/:/g, "");
  const { context, updateContext } = useOperatorContext();
  const contextRange = operatorWindowToEarningsRange(context.window);
  const [internalRange, setInternalRange] = useState<EarningsRange>(boundedPeriod ? "All" : defaultRange ?? (overview ? "7D" : contextRange));
  const range = widget?.range ?? rangeProp ?? internalRange;
  const [cumulative, setCumulative] = useState(false);
  const [internalChartType, setChartType] = useState<"line" | "area" | "bar">("bar");
  const chartType = widget?.display ?? internalChartType;
  const [showData, setShowData] = useState(false);
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const [pinnedKey, setPinnedKey] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  useEffect(() => {
    if (!widget && !boundedPeriod && !overview && rangeProp === undefined && defaultRange === undefined) setInternalRange(contextRange);
  }, [boundedPeriod, contextRange, defaultRange, overview, rangeProp, widget]);

  const selectRange = (nextRange: EarningsRange) => {
    if (rangeProp === undefined) setInternalRange(nextRange);
    onRangeChange?.(nextRange);
    setPage(1);
    setPinnedKey(null);
    const nextWindow = earningsRangeToOperatorWindow(nextRange);
    if (nextWindow && !widget) updateContext({ window: nextWindow });
  };

  // The account-wide allocation read belongs to the account chart only. A
  // per-license (boundedPeriod) chart keeps the daily-statistics fallback so it
  // can never show account-wide counts next to one license's history.
  const dailyAllocations = useDailyAllocations();
  // Overview uses the same complete account allocation read as Rewards and
  // Trends so its daily license line is based on distinct licenses, not the
  // provider's less-specific allocationCount field. Per-license charts remain
  // on their own daily-statistics source.
  const allocationResource = boundedPeriod ? null : dailyAllocations.resource;
  const allocationReady = Boolean(allocationResource && !allocationResource.loading && !allocationResource.error && !allocationResource.partial && allocationResource.data);
  const allocationFailed = Boolean(allocationResource && !allocationResource.loading && !allocationReady);
  const licensesOnly = Boolean(allocationReady && allocationResource!.data!.licensesOnly);
  const allocationSeries = useMemo(() => buildDailyAllocationSeries(allocationReady && !licensesOnly ? allocationResource!.data : null), [allocationReady, allocationResource, licensesOnly]);
  const licenseWindow = useMemo(() => buildDailyAllocationSeries(licensesOnly ? allocationResource!.data : null), [allocationResource, licensesOnly]);
  const allocationAvailable = allocationReady && !licensesOnly && allocationSeries.points.length > 0;
  const detailByDate = useMemo(() => new Map(allocationSeries.points.map(point => [point.date, point])), [allocationSeries]);
  // The read's own UTC day is "so far" only while it is still the current UTC
  // day. A cached or fixture read from an earlier day is a partial day at read
  // time, and is labelled that way instead of being called today.
  const currentUtcDay = new Date().toISOString().slice(0, 10);
  const openDayLabel = allocationSeries.soFarDate === null
    ? null
    : allocationSeries.soFarDate === currentUtcDay ? "today so far" : "partial day at read";
  const chartDaily = useMemo<DailyEarning[]>(
    () => allocationAvailable ? allocationSeries.points.map(point => ({ date: point.date, amountMicros: point.totalMicros.toString() })) : daily,
    [allocationAvailable, allocationSeries, daily],
  );
  // Cumulative runs keep running totals for the line, while the period KPIs
  // stay on the per-day series so a running total is never summed again.
  const dailySeries = useMemo(() => earningsSeries(chartDaily, range, false), [chartDaily, range]);
  const series = useMemo(() => cumulative ? earningsSeries(chartDaily, range, true) : dailySeries, [cumulative, chartDaily, range, dailySeries]);
  const rawGeometry = useMemo(() => earningsGeometry(series.points), [series.points]);
  const overviewRewardMaximum = overview && rawGeometry.max > 0n ? axisMaximumWithHeadroom(rawGeometry.max, 10000n) : undefined;
  const geometry = useMemo(() => {
    if (!overview && overviewRewardMaximum === undefined) return rawGeometry;
    return earningsGeometry(series.points, {
      ...(overviewRewardMaximum === undefined ? {} : { max: overviewRewardMaximum }),
      ...(overview ? { plotStartX: CHART_START_X + 44, plotEndX: CHART_END_X - 44, maxBarWidth: 66 } : {}),
    });
  }, [overview, overviewRewardMaximum, rawGeometry, series.points]);
  const barsByDate = useMemo(() => new Map(geometry.bars.map(bar => [bar.date, bar])), [geometry.bars]);
  const pageCount = Math.max(1, Math.ceil(series.points.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const known = dailySeries.points.filter(point => point.amountMicros !== null);
  const total = known.length === dailySeries.points.length && dailySeries.points.length ? known.reduce((sum, point) => sum + point.amountMicros!, 0n) : null;
  const average = total !== null && dailySeries.points.length ? total / BigInt(dailySeries.points.length) : null;

  // A license counts once per UTC day, however many task allocations it earned.
  // That set comes only from the allocation scan. Daily-statistics
  // allocationCount is a row count and is never drawn in its place.
  const licenseEnabled = (allocationAvailable || licenseWindow.points.length > 0) && !cumulative;
  const licenseCounts = useMemo(() => {
    const counts = new Map<string, number>();
    if (!licenseEnabled) return counts;
    if (licenseWindow.points.length > 0) {
      for (const point of licenseWindow.points) counts.set(point.date, point.licenseCount);
      return counts;
    }
    for (const point of series.points) {
      const detail = detailByDate.get(point.date);
      if (detail) counts.set(point.date, detail.licenseCount);
    }
    return counts;
  }, [detailByDate, licenseEnabled, licenseWindow.points, series.points]);
  const maxLicenseCount = Math.max(0, ...licenseCounts.values());
  const licenseAxisMaximum = overview
    ? Number(axisMaximumWithHeadroom(BigInt(maxLicenseCount)))
    : Math.max(1, maxLicenseCount);
  const licensePoints = series.points.map((point, index) => {
    const count = licenseCounts.get(point.date);
    return count === undefined ? null : { date: point.date, count, x: geometry.plot[index].x, y: licenseY(count, licenseAxisMaximum)! };
  });
  const licenseObservedPoints = licensePoints.filter((point): point is NonNullable<typeof point> => point !== null);
  const licensePath = linePath(licensePoints);

  const periodPending = useMemo(() => {
    if (!allocationAvailable) return null;
    let pending = 0n;
    let found = false;
    for (const point of series.points) {
      const detail = detailByDate.get(point.date);
      if (detail && detail.pendingMicros > 0n) { pending += detail.pendingMicros; found = true; }
    }
    return found ? pending : null;
  }, [allocationAvailable, series.points, detailByDate]);
  const unstackedDates = useMemo(
    () => series.points.filter(point => {
      const detail = detailByDate.get(point.date);
      return Boolean(detail && detail.pendingMicros !== 0n && !pendingStackable(detail));
    }).map(point => point.date),
    [series.points, detailByDate],
  );
  // A signed day cannot be drawn as one honest stack, so its amber outline
  // carries the split signal while the real values stay in the readout and the
  // data table.
  const pendingSegments: Array<{ date: string; x: number; y: number; width: number; height: number }> = [];
  const unstackedBars: Array<{ date: string; x: number; y: number; width: number; height: number }> = [];
  if (allocationAvailable && !overview && !cumulative && chartType === "bar") {
    for (const point of series.points) {
      const detail: DailyAllocationPoint | undefined = detailByDate.get(point.date);
      const bar = barsByDate.get(point.date);
      if (!detail || !bar || detail.pendingMicros === 0n) continue;
      const unlockedY = geometry.scaleY(detail.unlockedMicros);
      if (pendingStackable(detail)) {
        pendingSegments.push({ date: point.date, x: bar.x, y: bar.y, width: bar.width, height: Math.max(0, unlockedY - bar.y) });
      } else {
        unstackedBars.push({ date: point.date, x: bar.x, y: bar.y, width: bar.width, height: bar.height });
      }
    }
  }

  const tooltipPoints: TooltipPoint[] = series.points.map((point, index) => {
    const rewardY = geometry.plot[index].y;
    const detail = allocationAvailable ? detailByDate.get(point.date) : undefined;
    const count = licenseCounts.get(point.date) ?? null;
    const countY = licenseEnabled ? licenseY(count, licenseAxisMaximum) : null;
    return {
      key: point.date,
      label: formatDate(point.date) + " (UTC)" + (detail?.soFar && openDayLabel ? ` · ${openDayLabel}` : ""),
      x: geometry.plot[index].x,
      y: rewardY ?? countY ?? 180,
      hitX: geometry.hitAreas[index].x,
      hitWidth: geometry.hitAreas[index].width,
      amountMicros: point.amountMicros,
      unlockedMicros: cumulative || !detail ? null : detail.unlockedMicros,
      pendingMicros: cumulative || !detail ? null : detail.pendingMicros,
      pendingUnstacked: Boolean(detail && detail.pendingMicros !== 0n && !pendingStackable(detail)),
      licenseCount: count,
      soFar: Boolean(detail?.soFar),
    };
  }).filter(point => point.amountMicros !== null || point.licenseCount !== null);
  const activePoint = tooltipPoints.find(point => point.key === (pinnedKey ?? hoveredKey)) ?? null;
  const pinnedIndex = activePoint ? series.points.findIndex(point => point.date === activePoint.key) : -1;
  const previousDay = pinnedIndex > 0 ? series.points[pinnedIndex - 1] : null;
  const nextDay = pinnedIndex >= 0 && pinnedIndex < series.points.length - 1 ? series.points[pinnedIndex + 1] : null;
  const hasPlottablePoint = geometry.plot.some(point => point.y !== null) || licenseObservedPoints.length > 0;
  const barGap = geometry.bars.length > 1 ? geometry.bars[1].x - geometry.bars[0].x : VALUE_LABEL_GAP;
  const showEveryValue = chartType === "bar" && (overview ? barGap >= 55 && series.points.length <= 10 : barGap >= VALUE_LABEL_GAP);
  const showEveryDay = chartType === "bar" && series.points.length > 0 && series.points.length <= 8 && barGap >= 64;
  const axisMid = geometry.min + (geometry.max - geometry.min) / 2n;
  const overviewAxisTicks = Array.from({ length: AXIS_DIVISIONS + 1 }, (_, index) => ({
    y: 30 + index * 30,
    reward: geometry.max - (geometry.max - geometry.min) * BigInt(index) / BigInt(AXIS_DIVISIONS),
    licenses: Math.round(licenseAxisMaximum * (AXIS_DIVISIONS - index) / AXIS_DIVISIONS),
  }));
  const gridLines = overview ? [30, 60, 90, 120, 150, 180] : [30, 80, 130, 180];
  const licenseColor = overview ? "var(--chart-overview-license)" : "var(--chart-secondary)";
  const rewardBarTopColor = overview ? "var(--chart-overview-bar-top)" : "var(--chart-line)";
  const rewardBarBottomColor = overview ? "var(--chart-overview-bar-bottom)" : "var(--chart-bar-bottom)";
  const firstDayX = overview ? geometry.plot[0]?.x ?? CHART_START_X : CHART_START_X;
  const lastDayX = overview ? geometry.plot.at(-1)?.x ?? CHART_END_X : CHART_END_X;
  const title = widget?.title ?? (overview ? "Earnings trend" : allocationAvailable && !cumulative ? "Earnings & earning licenses" : "Earnings trend");
  const description = overview ? "Daily rewards · 7D · UTC" : allocationAvailable
    ? cumulative
      ? "Cumulative rewards by UTC day. Each day's total already includes its pending part, so nothing is added twice."
      : overview ? "Daily account rewards and unique earning-license counts by UTC day." : "Daily rewards split into unlocked and pending, with the licenses that earned on each UTC day."
    : widget ? "Daily reward movement · " + widget.range + " · UTC" : overview ? "Daily reward movement across the last 7 UTC days" : "Reward movement across returned UTC records";
  const windowNote = widget ? widget.range + " · " : boundedPeriod ? `${boundedPeriod} · ` : range === "1D" ? openDayLabel === "partial day at read" ? "Partial day at read · " : "Today so far · " : "";
  const statusText = overview && licenseEnabled
    ? "Daily rewards and unique earning-license counts"
    : cumulative
    ? allocationAvailable ? "Cumulative total · pending is inside each day total" : "Cumulative total of records in this period"
    : allocationAvailable ? "Daily totals with pending split out" : "Daily rewards";
  const dataHeaders = cumulative
    ? ["Date (UTC)", "Cumulative rewards (USD)"]
    : allocationAvailable
      ? ["Date (UTC)", "Total rewards (USD)", "Unlocked (USD)", "Pending (USD)", "Earning licenses (UTC day)"]
      : ["Date (UTC)", "Daily rewards (USD)", "Earning licenses (UTC day)"];
  const allocationNote = [
    cumulative
      ? "Pending is inside each day's total. Switch to Daily view for the split and license counts."
      : chartType === "bar"
        ? "Pending stays on the day earned."
        : "Pending is inside each day's total. Switch to Bar for the split.",
    unstackedDates.length > 0 ? `${unstackedDates.length === 1 ? "One day has" : `${unstackedDates.length} days have`} a signed adjustment, so its pending part is outlined instead of stacked.` : "",
    openDayLabel === null ? "" : openDayLabel === "today so far" ? "Today's UTC day is still open." : "The last covered day was still open when this read ran.",
    allocationResource?.data ? `Updated ${formatTimestampUtc(allocationResource.data.coverage.fetchedAt)} UTC.` : "",
  ].filter(Boolean).join(" ");
  const tableRows = showData ? series.points.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE).map(point => {
    const detail = detailByDate.get(point.date);
    const date = formatDate(point.date) + (detail?.soFar && openDayLabel ? ` (${openDayLabel})` : "");
    if (cumulative) return [date, formatRewards(point.amountMicros)];
    if (!allocationAvailable) return [date, formatRewards(point.amountMicros), "Unavailable"];
    return [
      date,
      formatRewards(detail?.totalMicros),
      formatRewards(detail?.unlockedMicros),
      detail === undefined ? "Unavailable" : formatRewards(detail.pendingMicros) + (detail.pendingMicros !== 0n && !pendingStackable(detail) ? " · not stacked" : ""),
      detail === undefined ? "Unavailable" : detail.licenseCount.toLocaleString(),
    ];
  }) : [];

  if (unavailable && !allocationAvailable) return <Card className="chart-panel"><CardHeader><CardTitle>Earnings trend</CardTitle></CardHeader><CardContent><p className="py-10 text-center text-sm text-[var(--text-muted)]">Earnings history is temporarily unavailable.</p></CardContent></Card>;
  return <Card className={overview ? "chart-panel chart-panel-overview" : "chart-panel"}>
    <CardHeader className="gap-3"><div className="chart-toolbar"><div><CardTitle>{title}</CardTitle><p className="panel-note mt-1">{description}</p></div>
      {!overview && !analysisMode && <div className="chart-controls">{!boundedPeriod && <div role="group" aria-label="Chart period" className="chart-periods">
      {["1D", "7D", "30D", "90D", "All"].map(value => <Button key={value} variant={range === value ? "outline" : "ghost"} size="sm" aria-pressed={range === value} onClick={() => selectRange(value as EarningsRange)}>{value}</Button>)}
    </div>}<label className="chart-control-label">Chart<select aria-label="Earnings chart type" value={chartType} onChange={event => setChartType(event.target.value as typeof chartType)} className="ui-select"><option value="bar">Bar</option><option value="line">Line</option><option value="area">Area</option></select></label>
      <label className="chart-control-label">View<select aria-label="Earnings view" value={cumulative ? "cumulative" : "daily"} onChange={event => { setCumulative(event.target.value === "cumulative"); setPage(1); setPinnedKey(null); }} className="ui-select"><option value="daily">Daily</option><option value="cumulative">Cumulative</option></select></label></div>}
    </div></CardHeader>
    <CardContent>
      <div className={overview ? "chart-meta-row chart-meta-row-overview" : "chart-meta-row"}>{!overview && <p className="text-xs text-[var(--text-muted)]">USD · UTC dates · {windowNote}{statusText}</p>}
        <div className="chart-legend chart-overlay-legend" role="group" aria-label="Chart legend">
          {overview && licenseEnabled
            ? <><span><i className={chartType === "bar" ? "chart-legend-swatch chart-legend-swatch-unlocked chart-overview-legend-bar" : "chart-legend-line chart-legend-line-reward"} aria-hidden="true" />Earnings (USD)</span><span><i className="chart-legend-line chart-legend-line-license chart-overview-legend-license" aria-hidden="true" />Licenses earning</span></>
            : allocationAvailable
            ? cumulative
              ? <span><i className="chart-legend-line chart-legend-line-reward" aria-hidden="true" />Rewards (pending included)</span>
              : chartType === "bar"
                ? <><span><i className="chart-legend-swatch chart-legend-swatch-unlocked" aria-hidden="true" />Unlocked</span><span><i className="chart-legend-swatch chart-legend-swatch-pending" aria-hidden="true" />Pending{periodPending === null ? "" : ` ${formatRewards(periodPending)}`}</span>{licenseEnabled && <span><i className="chart-legend-line chart-legend-line-license" aria-hidden="true" />Licenses earning</span>}</>
                : <><span><i className="chart-legend-line chart-legend-line-reward" aria-hidden="true" />Rewards (pending included)</span>{licenseEnabled && <span><i className="chart-legend-line chart-legend-line-license" aria-hidden="true" />Licenses earning</span>}</>
            : chartType === "bar"
              ? <span><i className={overview ? "chart-legend-swatch chart-legend-swatch-unlocked chart-overview-legend-bar" : "chart-legend-swatch chart-legend-swatch-unlocked"} aria-hidden="true" />{overview ? "Earnings (USD)" : "Rewards"}</span>
              : <span><i className="chart-legend-line chart-legend-line-reward" aria-hidden="true" />Rewards</span>}
        </div>
      </div>
      {allocationAvailable && !overview && <p className="chart-overlay-status mb-3">{allocationNote}</p>}
      {!allocationAvailable && allocationResource && allocationResource.loading && <p role="status" className="chart-overlay-status mb-3">Loading license counts…</p>}
      {!allocationAvailable && !licensesOnly && allocationFailed && <p role="alert" className="chart-overlay-status">Unique licenses per day could not be read. Rewards stay on daily statistics. A license is counted once per day, so allocation totals are not shown in its place. <Button variant="outline" size="sm" onClick={dailyAllocations.refresh}><RefreshCw size={13} aria-hidden="true" />Retry license read</Button></p>}
      {(dailySeries.invalidRecords > 0 || dailySeries.missingAmounts > 0) && <p role="status" className="state-callout mb-3 p-3 text-xs leading-5">Some earnings records are incomplete. Missing values are not counted as zero{cumulative ? "; totals after a missing value are unavailable" : ""}.</p>}
      {hasPlottablePoint ? <>
        {!overview && !analysisMode && <div className="chart-kpis">
          <div><p className="metric-label">{cumulative ? "Total in period" : "Total rewards"}</p><p className="metric-value mt-2">{formatRewards(total)}</p></div>
          <div><p className="metric-label">Avg / day</p><p className="metric-value mt-2">{formatRewards(average)}</p></div>
          <div><p className="metric-label">{licenseEnabled ? "Earning licenses" : "Returned days"}</p><p className="metric-value mt-2">{licenseEnabled ? (licenseCounts.get(series.points.at(-1)!.date)?.toLocaleString() ?? "—") : series.points.length.toLocaleString()}</p>{licenseEnabled && <p className="chart-kpi-note">Licenses rewarded {formatDate(series.points.at(-1)!.date)}{detailByDate.get(series.points.at(-1)!.date)?.soFar && openDayLabel ? ` · ${openDayLabel}` : ""}</p>}</div>
        </div>}
        {/* role="group" keeps the per-day controls exposed: role="img" would
            make every descendant button presentational in the accessibility
            tree, so keyboard and screen-reader users would lose the days. */}
        <div className={overview ? "chart-overview-scroll" : undefined} tabIndex={overview ? 0 : undefined} role={overview ? "region" : undefined} aria-label={overview ? "Earnings chart; scroll horizontally to see all dates" : undefined}>
        <svg className="chart-svg h-auto min-h-40 w-full" viewBox={overview ? "0 0 810 232" : "0 0 770 232"} role="group" aria-label={(licenseEnabled ? overview ? "Daily rewards and unique licenses earning" : "Daily rewards with pending split and licenses earning" : cumulative ? "Cumulative rewards" : "Daily rewards") + " for " + (boundedPeriod ?? range) + " · " + chartType + " chart in USD. Each day is a selectable button."}>
          <defs><linearGradient id={barFillId} x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor={rewardBarTopColor} /><stop offset="100%" stopColor={rewardBarBottomColor} /></linearGradient></defs>
          {gridLines.map(y => <line key={y} x1={CHART_START_X} x2={CHART_END_X} y1={y} y2={y} stroke="var(--chart-grid)" strokeDasharray="3 5" />)}
          <line x1={CHART_START_X} x2={CHART_END_X} y1={geometry.zeroY} y2={geometry.zeroY} stroke="var(--chart-axis)" strokeWidth="1.25" />
          {overview && <><line x1={CHART_START_X} x2={CHART_START_X} y1="30" y2="180" stroke="var(--chart-axis)" /><line x1={CHART_END_X} x2={CHART_END_X} y1="30" y2="180" stroke={licenseEnabled ? licenseColor : "var(--chart-axis)"} /></>}
          {overview && geometry.max !== geometry.min ? <>
            {overviewAxisTicks.map(tick => <g key={tick.y}>
              <text className="chart-axis-label" x="72" y={tick.y} textAnchor="end" dominantBaseline="middle">{formatRewards(tick.reward)}</text>
              {licenseEnabled && <text className={`chart-axis-label chart-axis-label-secondary${overview ? " chart-overview-axis-label-secondary" : ""}`} x={CHART_END_X + 12} y={tick.y} textAnchor="start" dominantBaseline="middle">{tick.licenses.toLocaleString()}</text>}
            </g>)}
            <text className="chart-overview-axis-title" x="72" y="14" textAnchor="end">USD</text>
            {licenseEnabled && <text className="chart-overview-axis-title chart-overview-axis-label-secondary" x={CHART_END_X + 12} y="14" textAnchor="start">Licenses</text>}
          </> : <>
            {geometry.max !== geometry.min && <text className="chart-axis-label" x="54" y="16" textAnchor="end">{axisLabel(geometry.max)}</text>}
            {geometry.max !== geometry.min && <text className="chart-axis-label" x="54" y={geometry.scaleY(axisMid) + 4} textAnchor="end">{axisLabel(axisMid)}</text>}
            <text className="chart-axis-label" x="54" y="184" textAnchor="end">{axisLabel(geometry.min)}</text>
            {licenseEnabled && <><text className="chart-axis-label chart-axis-label-secondary" x="766" y="16" textAnchor="end">{licenseAxisMaximum.toLocaleString()}</text><text className="chart-axis-label chart-axis-label-secondary" x="766" y="184" textAnchor="end">0</text></>}
          </>}
          <g className="chart-plot" data-active={activePoint ? "true" : "false"}>
          {chartType === "bar" ? <>
            {!licenseEnabled && !overview && <path d={geometry.line} fill="none" stroke="var(--chart-line)" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />}
            {geometry.bars.map(bar => <rect key={bar.date} className="chart-bar-column" data-active={activePoint?.key === bar.date ? "true" : "false"} x={bar.x} y={bar.y} width={bar.width} height={bar.height} rx="6" fill={`url(#${barFillId})`} />)}
            {pendingSegments.map(segment => <rect key={`pending-${segment.date}`} data-chart-pending={segment.date} x={segment.x} y={segment.y} width={segment.width} height={segment.height} rx="6" fill="var(--chart-pending)" />)}
            {unstackedBars.map(segment => <rect key={`unstacked-${segment.date}`} data-chart-pending-unstacked={segment.date} x={segment.x} y={segment.y} width={segment.width} height={segment.height} rx="6" fill="none" stroke="var(--chart-pending)" strokeDasharray="3 2" />)}
            {licenseEnabled && <><path d={licensePath} fill="none" stroke={licenseColor} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />{licenseObservedPoints.map(point => <g key={`license-bar-${point.date}`}>
              <circle cx={point.x} cy={point.y} r={overview ? "5" : "3.5"} fill={overview ? "var(--surface)" : licenseColor} stroke={overview ? licenseColor : undefined} strokeWidth={overview ? "2" : undefined} />
              {overview && <circle cx={point.x} cy={point.y} r="2" fill={licenseColor} />}
            </g>)}</>}
          </> : <>
            {chartType === "area" && <path d={geometry.area} fill="var(--chart-line)" opacity="0.15" />}
            <path d={geometry.line} fill="none" stroke="var(--chart-line)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
            <path d={geometry.markers} fill="none" stroke="var(--chart-line)" strokeWidth="5" strokeLinecap="round" />
            {licenseEnabled && <><path d={licensePath} fill="none" stroke={licenseColor} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />{licenseObservedPoints.map(point => <circle key={`license-${point.x}`} cx={point.x} cy={point.y} r="3.5" fill={licenseColor} />)}</>}
          </>}
          </g>
          {overview && licenseEnabled && chartType === "bar" && series.points.length <= 10 && licenseObservedPoints.map(point => {
            const label = point.count.toLocaleString();
            const width = Math.max(34, label.length * 7 + 14);
            const bar = barsByDate.get(point.date);
            const amount = series.points.find(item => item.date === point.date)?.amountMicros ?? null;
            const negative = amount !== null && amount < 0n;
            const rewardBaseline = bar && amount !== null && (showEveryValue || activePoint?.key === point.date)
              ? overview && !negative && bar.height >= 24 ? bar.y + 21 : valueLabelY(negative ? bar.y + bar.height : bar.y, negative)
              : null;
            const position = licenseLabelPosition(point.y, rewardBaseline);
            const y = position.y;
            const above = position.side === "above";
            return <g key={`license-label-${point.date}`} aria-hidden="true">
              <line x1={point.x} x2={point.x} y1={above ? y + 26 : point.y + 7} y2={above ? point.y - 7 : y - 5} stroke={licenseColor} strokeDasharray="2 3" strokeOpacity="0.8" />
              <path d={above
                ? `M${point.x - 5},${y + 21} L${point.x},${y + 26} L${point.x + 5},${y + 21} Z`
                : `M${point.x - 5},${y} L${point.x},${y - 5} L${point.x + 5},${y} Z`} fill="var(--surface-raised)" stroke={licenseColor} />
              <rect x={point.x - width / 2} y={y} width={width} height="22" rx="11" fill="var(--surface-raised)" stroke={licenseColor} />
              <text className="chart-overview-license-count" x={point.x} y={y + 15} textAnchor="middle">{label}</text>
            </g>;
          })}
          {activePoint && <line x1={activePoint.x} x2={activePoint.x} y1="28" y2={geometry.zeroY} stroke={licenseColor} strokeOpacity="0.55" />}
          {chartType === "bar" && geometry.bars.map(bar => {
            const amount = series.points.find(point => point.date === bar.date)?.amountMicros ?? null;
            if (amount === null || (!showEveryValue && activePoint?.key !== bar.date)) return null;
            const negative = amount < 0n;
            const anchor = negative ? bar.y + bar.height : bar.y;
            const inside = overview && !negative && bar.height >= 24;
            return <text key={`value-${bar.date}`} className={`chart-value-label${inside ? " chart-overview-value-label" : ""}`} aria-hidden="true" pointerEvents="none" x={bar.x + bar.width / 2} y={inside ? bar.y + 21 : valueLabelY(anchor, negative)} textAnchor="middle">{formatRewards(amount)}</text>;
          })}
          {tooltipPoints.map(point => <rect key={`hit-${point.key}`} className="chart-hit-area" data-chart-day={point.key} x={point.hitX} y="28" width={point.hitWidth} height="152" fill="transparent" pointerEvents="all" tabIndex={0} role="button" aria-pressed={pinnedKey === point.key} aria-label={tooltipAriaLabel(point)} onMouseEnter={() => setHoveredKey(point.key)} onMouseLeave={() => setHoveredKey(null)} onFocus={() => setHoveredKey(point.key)} onBlur={() => setHoveredKey(null)} onClick={() => setPinnedKey(current => current === point.key ? null : point.key)} onKeyDown={event => { if (event.key !== "Enter" && event.key !== " ") return; event.preventDefault(); setPinnedKey(current => current === point.key ? null : point.key); }}><title>{point.key + ": " + (point.amountMicros === null ? "Rewards unavailable" : formatRewards(point.amountMicros)) + " rewards"}</title><desc>{point.licenseCount === null ? "Earning license count unavailable for this UTC day" : "Earning licenses on this UTC day: " + point.licenseCount.toLocaleString()}</desc></rect>)}
          <ChartTooltip point={activePoint} />
          {showEveryDay ? geometry.bars.map(bar => <text key={`day-${bar.date}`} className="chart-day-label" x={bar.x + bar.width / 2} y="220" textAnchor="middle">{dayLabel(bar.date)}</text>) : series.points.length === 1 ? <text className="chart-day-label" x={overview ? geometry.plot[0].x : CHART_CENTER_X} y="220" textAnchor="middle">{series.points[0].date}</text> : <>{series.points.length > 0 && <text className="chart-day-label" x={firstDayX} y="220" textAnchor={overview ? "middle" : "start"}>{series.points[0].date}</text>}<text className="chart-day-label" x={lastDayX} y="220" textAnchor={overview ? "middle" : "end"}>{series.points.at(-1)?.date}</text></>}
        </svg>
        </div>
        {overview && <p className="chart-overview-scroll-note">Scroll the chart horizontally to see all dates.</p>}
        {activePoint && pinnedKey === activePoint.key && <div className="chart-readout" role="status">
          <div className="chart-readout-head"><strong>{activePoint.label}</strong><div className="chart-readout-nav">
            <Button variant="outline" size="sm" aria-label="Previous UTC day" disabled={!previousDay} onClick={() => setPinnedKey(previousDay?.date ?? null)}><ChevronLeft size={14} aria-hidden="true" /></Button>
            <Button variant="outline" size="sm" aria-label="Next UTC day" disabled={!nextDay} onClick={() => setPinnedKey(nextDay?.date ?? null)}><ChevronRight size={14} aria-hidden="true" /></Button>
          </div></div>
          <dl className="chart-readout-grid">
            <div><dt>Total</dt><dd>{formatRewards(activePoint.amountMicros)}</dd></div>
            <div><dt>Unlocked</dt><dd>{activePoint.unlockedMicros === null ? "Unavailable" : formatRewards(activePoint.unlockedMicros)}</dd></div>
            <div><dt>Pending</dt><dd>{activePoint.pendingMicros === null ? "Unavailable" : formatRewards(activePoint.pendingMicros) + (activePoint.pendingUnstacked ? " · not stacked" : "")}</dd></div>
            <div><dt>Earning licenses</dt><dd>{activePoint.licenseCount === null ? "Unavailable" : activePoint.licenseCount.toLocaleString()}</dd></div>
          </dl>
        </div>}
        <p className="mt-2 text-xs text-[var(--text-muted)]">{allocationAvailable ? "Days inside the returned range include true zero days; days outside it stay unreported. Select a day for its totals." : "Gaps indicate days without a returned record."}</p>
      </> : <p className="py-10 text-center text-sm text-[var(--text-muted)]">{dailySeries.missingAmounts || dailySeries.invalidRecords ? "Earnings records could not be plotted." : "No earnings recorded in this period."}</p>}
      {!overview && series.points.length > 0 && <details className="mt-4 text-sm text-[var(--text-muted)]" open={showData} onToggle={event => setShowData(event.currentTarget.open)}>
        <summary className="min-h-11 cursor-pointer py-3">View earnings data</summary>
        {showData && <><DataTable label="Earnings by UTC day" headers={dataHeaders} rows={tableRows} />
          {pageCount > 1 && <nav aria-label="Chart data pagination" className="mt-3 flex flex-wrap items-center justify-between gap-3"><span className="text-xs">Page {currentPage} of {pageCount}</span><div className="flex gap-2"><Button variant="outline" size="sm" disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)}>Previous</Button><Button variant="outline" size="sm" disabled={currentPage >= pageCount} onClick={() => setPage(currentPage + 1)}>Next</Button></div></nav>}
        </>}
      </details>}
    </CardContent>
  </Card>;
}

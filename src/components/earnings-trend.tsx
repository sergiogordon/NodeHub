import { useEffect, useId, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { Button } from "./ui/button";
import { ChartActiveDot, ChartBaseline, ChartLiveBar, ChartValueLabel, VALUE_LABEL_HEADROOM, VALUE_LABEL_LINE_HEADROOM, valueLabelY, ChartContainer, ChartCursor, ChartCursorBand, ChartEmpty, ChartGradient, ChartGrid, ChartHeadline, ChartLegend, ChartStat, ChartSurface, ChartTooltip, ChartXAxis, ChartYAxis, axisWidth, responsiveChartHeight, seriesColor, type ChartConfig, type ChartFrame, type ChartLegendItem, type ChartTooltipItem } from "./ui/chart";
import { DataTable } from "./data-table";
import { DAY_MS, consecutiveOverviewBuckets, earningsGeometry, earningsSeries, mergeOverviewEarnings, overviewEarningsBuckets, type DailyEarning, type EarningsRange } from "../lib/earnings-series";
import { buildDailyAllocationSeries, pendingStackable, type DailyAllocationPoint } from "../lib/daily-allocations";
import { barPath, labelIndices, niceCountTicks, niceMicrosTicks, percentChange, placeValueLabels, smoothAreaPath, smoothLinePath } from "../lib/chart-scale";
import { formatBarValueUsd, formatCompactRewardsUsd, formatDate, formatRewardsUsd as formatRewards, formatTimestampUtc, parseMicros, utcDay } from "../lib/reward-format";
import { earningsRangeToOperatorWindow, operatorWindowToEarningsRange, useOperatorContext } from "../lib/operator-context";
import { useDailyAllocations } from "./daily-allocations-provider";

const PAGE_SIZE = 25;
const RANGE_DAYS: Record<EarningsRange, number | null> = { "1D": 1, "7D": 7, "30D": 30, "90D": 90, All: null };

function dayLabel(date: string) {
  return new Date(date + "T00:00:00.000Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

type TooltipRow = { text: string; tone: "strong" | "muted" | "pending" | "license" };

type TooltipPoint = {
  key: string;
  label: string;
  amountMicros: bigint | null;
  unlockedMicros: bigint | null;
  pendingMicros: bigint | null;
  /** True only when a pending amount exists and cannot be drawn as a stack. */
  pendingUnstacked: boolean;
  licenseCount: number | null;
  soFar: boolean;
  aggregated?: boolean;
};

function tooltipRows(point: TooltipPoint): TooltipRow[] {
  const rows: TooltipRow[] = [{ text: point.label, tone: "strong" }];
  rows.push({ text: `Rewards: ${point.amountMicros === null ? "Unavailable" : formatRewards(point.amountMicros)}`, tone: "muted" });
  if (point.unlockedMicros !== null) rows.push({ text: `Unlocked: ${formatRewards(point.unlockedMicros)}`, tone: "muted" });
  if (point.pendingMicros !== null) rows.push({ text: `Pending: ${formatRewards(point.pendingMicros)}${point.pendingUnstacked ? " · not stacked" : ""}`, tone: "pending" });
  if (point.licenseCount !== null) rows.push({ text: `${point.aggregated ? "Peak recorded daily earning licenses" : "Earning licenses (UTC day)"}: ${point.licenseCount.toLocaleString()}`, tone: "license" });
  return rows;
}

function tooltipAriaLabel(point: TooltipPoint) {
  return tooltipRows(point).map(row => row.text).join(". ") + ".";
}

/**
 * Average reward per complete UTC day against the window before it. Today is
 * still open, so it is left out of both sides; any missing or unparseable day
 * in either window withholds the comparison instead of skewing it.
 */
function averageDailyChange(daily: DailyEarning[], range: EarningsRange, now = new Date()) {
  const days = RANGE_DAYS[range];
  if (days === null || days < 2) return null;
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const byDay = new Map<number, bigint | null>();
  for (const row of daily) {
    const timestamp = utcDay(row.date);
    if (timestamp === null) continue;
    const amount = parseMicros(row.amountMicros);
    const previous = byDay.get(timestamp);
    byDay.set(timestamp, previous === undefined ? amount : previous === null || amount === null ? null : previous + amount);
  }
  const sum = (from: number, count: number) => {
    let total = 0n;
    for (let index = 0; index < count; index++) {
      const amount = byDay.get(from + index * DAY_MS);
      if (amount === undefined || amount === null) return null;
      total += amount;
    }
    return total;
  };
  const completeDays = days - 1;
  const current = sum(today - completeDays * DAY_MS, completeDays);
  const previous = sum(today - (days + days - 1) * DAY_MS, days);
  if (current === null || previous === null) return null;
  const ratio = percentChange(Number(current) / completeDays, Number(previous) / days);
  return ratio === null ? null : { ratio, label: `avg/day vs prior ${range}` };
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
  /** Compact presentation used by the Overview command center. */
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
  const gradientId = useId().replace(/:/g, "");
  const { context, updateContext } = useOperatorContext();
  const contextRange = operatorWindowToEarningsRange(context.window);
  const [internalRange, setInternalRange] = useState<EarningsRange>(boundedPeriod ? "All" : widget?.range ?? defaultRange ?? (overview ? "7D" : contextRange));
  const range = overview ? rangeProp ?? internalRange : widget?.range ?? rangeProp ?? internalRange;
  const [cumulative, setCumulative] = useState(false);
  const [internalChartType, setChartType] = useState<"line" | "area" | "bar">("bar");
  const chartType = widget?.display ?? internalChartType;
  const [metric, setMetric] = useState<"rewards" | "licenses">("rewards");
  const [showData, setShowData] = useState(false);
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const [pinnedKey, setPinnedKey] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  useEffect(() => {
    if (!widget && !boundedPeriod && !overview && rangeProp === undefined && defaultRange === undefined) setInternalRange(contextRange);
  }, [boundedPeriod, contextRange, defaultRange, overview, rangeProp, widget]);
  const configuredRange = widget?.range;
  useEffect(() => {
    if (overview && configuredRange) setInternalRange(configuredRange);
  }, [overview, configuredRange]);

  const selectRange = (nextRange: EarningsRange) => {
    if (rangeProp === undefined) setInternalRange(nextRange);
    onRangeChange?.(nextRange);
    setPage(1);
    setPinnedKey(null);
    const nextWindow = earningsRangeToOperatorWindow(nextRange);
    if (nextWindow && !widget && !overview) updateContext({ window: nextWindow });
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
    () => {
      if (!allocationAvailable) return daily;
      const covered = allocationSeries.points.map(point => ({ date: point.date, amountMicros: point.totalMicros.toString() }));
      return overview && !unavailable ? mergeOverviewEarnings(daily, covered) : covered;
    },
    [allocationAvailable, allocationSeries, daily, overview, unavailable],
  );
  // Cumulative runs keep running totals for the line, while the period KPIs
  // stay on the per-day series so a running total is never summed again.
  const dailySeries = useMemo(() => earningsSeries(chartDaily, range, false), [chartDaily, range]);
  const rawSeries = useMemo(() => cumulative ? earningsSeries(chartDaily, range, true) : dailySeries, [cumulative, chartDaily, range, dailySeries]);
  const buckets = useMemo(() => overviewEarningsBuckets(overview ? rawSeries.points : []), [overview, rawSeries]);
  const aggregated = overview && buckets.granularity !== "daily";
  const series = aggregated ? { ...rawSeries, points: buckets.points } : rawSeries;
  const bounds = useMemo(() => earningsGeometry(series.points), [series.points]);
  const rewardTicks = useMemo(() => niceMicrosTicks(bounds.min, bounds.max), [bounds.max, bounds.min]);
  const pageCount = Math.max(1, Math.ceil(series.points.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const known = dailySeries.points.filter(point => point.amountMicros !== null);
  const total = known.length === dailySeries.points.length && dailySeries.points.length ? known.reduce((sum, point) => sum + point.amountMicros!, 0n) : null;
  const average = total !== null && dailySeries.points.length ? total / BigInt(dailySeries.points.length) : null;
  const change = useMemo(() => cumulative || boundedPeriod ? null : averageDailyChange(chartDaily, range), [boundedPeriod, chartDaily, cumulative, range]);

  // A license counts once per UTC day, however many task allocations it earned.
  // That set comes only from the allocation scan. Daily-statistics
  // allocationCount is a row count and is never drawn in its place.
  const licenseEnabled = (allocationAvailable || licenseWindow.points.length > 0) && !cumulative;
  const licenseCounts = useMemo(() => {
    const counts = new Map<string, number>();
    if (!licenseEnabled) return counts;
    if (licenseWindow.points.length > 0) {
      for (const point of licenseWindow.points) counts.set(point.date, point.licenseCount);
    } else {
      for (const point of dailySeries.points) {
        const detail = detailByDate.get(point.date);
        if (detail) counts.set(point.date, detail.licenseCount);
      }
    }
    if (aggregated) return new Map([...buckets.periods].flatMap(([date, period]) => {
      const observed = period.dates.map(day => counts.get(day)).filter((count): count is number => count !== undefined);
      return observed.length ? [[date, Math.max(...observed)] as const] : [];
    }));
    return counts;
  }, [aggregated, buckets.periods, dailySeries.points, detailByDate, licenseEnabled, licenseWindow.points]);
  const maxLicenseCount = Math.max(0, ...series.points.map(point => licenseCounts.get(point.date) ?? 0));
  const licenseTicks = niceCountTicks(maxLicenseCount);
  // The compact Overview shows one metric at a time instead of two competing
  // axes; the analysis views keep licenses as a quiet secondary line.
  const licensesPrimary = overview && licenseEnabled && metric === "licenses";
  const showLicenseLine = licenseEnabled && !licensesPrimary && !overview;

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
  const splitPending = allocationAvailable && !overview && !cumulative && chartType === "bar" && !licensesPrimary;
  // The open day is the allocation read's own UTC day; without that read the
  // provider's record for the current UTC day is still accumulating.
  const rawOpenDate = allocationAvailable ? allocationSeries.soFarDate : rawSeries.points.at(-1)?.date === currentUtcDay ? currentUtcDay : null;
  const openDate = aggregated && rawOpenDate ? [...buckets.periods].find(([, period]) => period.dates.includes(rawOpenDate))?.[0] ?? null : rawOpenDate;
  const openDateLabel = allocationAvailable ? openDayLabel : openDate ? "today so far" : null;

  const tooltipPoints: TooltipPoint[] = series.points.map(point => {
    const detail = allocationAvailable && !aggregated ? detailByDate.get(point.date) : undefined;
    const period = aggregated ? buckets.periods.get(point.date) : null;
    const count = licenseCounts.get(point.date) ?? null;
    return {
      key: point.date,
      label: (period ? `${formatDate(period.startDate)} – ${formatDate(period.endDate)}` : formatDate(point.date)) + " (UTC)" + (point.date === openDate && openDateLabel ? ` · ${openDateLabel}` : ""),
      amountMicros: point.amountMicros,
      unlockedMicros: cumulative || !detail ? null : detail.unlockedMicros,
      pendingMicros: cumulative || !detail ? null : detail.pendingMicros,
      pendingUnstacked: Boolean(detail && detail.pendingMicros !== 0n && !pendingStackable(detail)),
      licenseCount: count,
      soFar: Boolean(detail?.soFar),
      aggregated,
    };
  });
  const interactivePoints = tooltipPoints.filter(point => point.amountMicros !== null || point.licenseCount !== null);
  const activePoint = interactivePoints.find(point => point.key === (pinnedKey ?? hoveredKey)) ?? null;
  const pinnedIndex = activePoint ? series.points.findIndex(point => point.date === activePoint.key) : -1;
  const previousDay = pinnedIndex > 0 ? series.points[pinnedIndex - 1] : null;
  const nextDay = pinnedIndex >= 0 && pinnedIndex < series.points.length - 1 ? series.points[pinnedIndex + 1] : null;
  const hasPlottablePoint = series.points.some(point => point.amountMicros !== null) || licenseCounts.size > 0;
  const licenseCountsLoading = Boolean(!allocationAvailable && allocationResource && allocationResource.loading);
  // On the analysis pages the chart is already drawn from rewards, so the wait
  // for license counts is a small status beside the legend, not a card-wide line.
  const licenseStatusInline = analysisMode && !overview && hasPlottablePoint && !(unavailable && !allocationAvailable);
  const title = widget?.title ?? "Earnings trend";
  const rangeLabel = range === "All" && overview ? "All returned history" : range;
  const description = overview ? `${licensesPrimary ? aggregated ? "Peak daily earning licenses" : "Unique licenses earning" : aggregated ? `${buckets.granularity === "monthly" ? "Monthly" : "Weekly"} rewards` : "Daily rewards"} · ${rangeLabel} · UTC` : allocationAvailable
    ? cumulative
      ? "Cumulative rewards by UTC day. Each day's total already includes its pending part, so nothing is added twice."
      : "Daily rewards split into unlocked and pending, with the licenses that earned on each UTC day."
    : widget ? "Daily reward movement · " + widget.range + " · UTC" : "Reward movement across returned UTC records";
  const windowNote = widget ? rangeLabel + " · " : boundedPeriod ? `${boundedPeriod} · ` : range === "1D" ? openDayLabel === "partial day at read" ? "Partial day at read · " : "Today so far · " : "";
  const statusText = cumulative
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
  const licenseLabel = aggregated ? "Peak recorded daily licenses" : "Licenses earning";

  const config: ChartConfig = {
    rewards: { label: overview ? "Earnings (USD)" : "Rewards", color: licensesPrimary ? "var(--chart-2)" : "var(--chart-1)" },
    pending: { label: "Pending", color: "var(--chart-pending)" },
    licenses: { label: licenseLabel, color: licensesPrimary ? "var(--chart-1)" : "var(--chart-2)" },
  };
  const legendItems: ChartLegendItem[] = licensesPrimary
    ? [{ key: "licenses", label: aggregated ? "Peak recorded daily licenses" : "Licenses earning", indicator: chartType === "bar" ? "bar" : "line", series: "licenses" }]
    : [
      splitPending
        ? { key: "unlocked", label: "Unlocked", indicator: "bar", series: "rewards" }
        : { key: "rewards", label: allocationAvailable && !overview ? "Rewards (pending included)" : config.rewards.label, indicator: chartType === "bar" ? "bar" : "line", series: "rewards" },
      ...(splitPending ? [{ key: "pending", label: "Pending", indicator: "bar" as const, series: "pending", className: "chart-legend-swatch-pending", detail: periodPending === null ? undefined : formatRewards(periodPending) }] : []),
      ...(showLicenseLine ? [{ key: "licenses", label: "Licenses earning", indicator: "line" as const, series: "licenses" }] : []),
      ...(openDate && chartType === "bar" && series.points.some(point => point.date === openDate) ? [{ key: "open", label: openDateLabel === "partial day at read" ? "Partial day" : "Today so far", indicator: "partial" as const, series: "rewards", className: "chart-indicator-live" }] : []),
    ];
  const latestLicenseDate = [...series.points].reverse().find(point => licenseCounts.has(point.date))?.date ?? null;
  const chartLabel = (licenseEnabled ? overview ? aggregated ? "Rewards and peak recorded daily earning licenses" : "Daily rewards and unique licenses earning" : "Daily rewards with pending split and licenses earning" : cumulative ? "Cumulative rewards" : "Daily rewards") + " for " + (boundedPeriod ?? rangeLabel) + " · " + chartType + ` chart in USD. Each ${aggregated ? "period" : "day"} is a selectable button.`;

  function renderPlot(frame: ChartFrame) {
    const first = series.points[0]?.timestamp ?? 0;
    const last = series.points.at(-1)?.timestamp ?? first;
    const dayCount = aggregated ? series.points.length : Math.max(1, Math.round((last - first) / DAY_MS) + 1);
    const span = Math.max(1, frame.right - frame.left);
    const slot = span / dayCount;
    const inset = chartType === "bar" || dayCount === 1 ? slot / 2 : Math.min(slot / 2, 12);
    const geometry = earningsGeometry(series.points, { max: rewardTicks.max, min: rewardTicks.min, plotStartX: frame.left + inset, plotEndX: frame.right - inset });
    const barWidth = Math.max(2, Math.min(slot * 0.58, overview ? 40 : 30));
    const y = (amount: bigint) => frame.y(geometry.scaleY(amount));
    const zeroY = y(0n);
    const licenseY = (count: number) => frame.y(180 - (count / licenseTicks.max) * 150);
    const xs = geometry.plot.map(point => point.x);
    const pointsFor = (value: (index: number) => number | null) => {
      const points: Array<{ x: number; y: number } | null> = [];
      geometry.plot.forEach((point, index) => {
        const previous = geometry.plot[index - 1];
        if (previous && !consecutiveOverviewBuckets(previous.timestamp, point.timestamp, aggregated ? buckets.granularity : "daily")) points.push(null);
        const v = value(index);
        points.push(v === null ? null : { x: point.x, y: v });
      });
      return points;
    };
    const rewardPoints = pointsFor(index => series.points[index].amountMicros === null ? null : y(series.points[index].amountMicros!));
    const licensePoints = pointsFor(index => { const count = licenseCounts.get(series.points[index].date); return count === undefined ? null : licenseY(count); });
    const primaryPoints = licensesPrimary ? licensePoints : rewardPoints;
    const primaryBaseline = licensesPrimary ? frame.bottom : zeroY;
    const leftTicks = licensesPrimary
      ? licenseTicks.ticks.map(tick => ({ y: licenseY(tick), label: tick.toLocaleString() }))
      : rewardTicks.ticks.map(tick => ({ y: y(tick), label: formatCompactRewardsUsd(tick) }));
    const rightTicks = showLicenseLine ? licenseTicks.ticks.map(tick => ({ y: licenseY(tick), label: tick.toLocaleString() })) : [];
    const xTicks = labelIndices(series.points.length, span, 64).map(index => ({ x: xs[index], label: dayLabel(series.points[index].date) }));
    const activeIndex = activePoint ? series.points.findIndex(point => point.date === activePoint.key) : -1;
    const activeX = activeIndex >= 0 ? xs[activeIndex] : null;
    const hitAreas = geometry.hitAreas.map((area, index) => index === 0 ? { ...area, width: area.width + area.x - frame.left, x: frame.left } : index === geometry.hitAreas.length - 1 ? { ...area, width: frame.right - area.x } : area);
    const tooltipItems: ChartTooltipItem[] = [];
    if (activePoint) {
      const detail = allocationAvailable && !aggregated ? detailByDate.get(activePoint.key) : undefined;
      if (licensesPrimary) tooltipItems.push({ key: "licenses", label: licenseLabel, value: activePoint.licenseCount?.toLocaleString() ?? "—", series: "licenses" });
      tooltipItems.push({ key: "rewards", label: cumulative ? "Cumulative" : detail ? "Total" : "Rewards", value: activePoint.amountMicros === null ? "Unavailable" : formatRewards(activePoint.amountMicros), series: "rewards", indicator: chartType === "bar" ? "bar" : "line", muted: licensesPrimary });
      const pendingShown = activePoint.pendingMicros !== null && activePoint.pendingMicros !== 0n && !licensesPrimary;
      if (pendingShown && activePoint.unlockedMicros !== null) tooltipItems.push({ key: "unlocked", label: "Unlocked", value: formatRewards(activePoint.unlockedMicros), series: "rewards", indicator: "bar" });
      if (pendingShown) tooltipItems.push({ key: "pending", label: activePoint.pendingUnstacked ? "Pending · not stacked" : "Pending", value: formatRewards(activePoint.pendingMicros!), series: "pending", indicator: "bar" });
      if (!licensesPrimary && activePoint.licenseCount !== null) tooltipItems.push({ key: "licenses", label: licenseLabel, value: activePoint.licenseCount.toLocaleString(), series: "licenses", indicator: "line" });
    }
    const valueLabels = showValueLabels ? geometry.bars.map(bar => {
      const amount = series.points.find(point => point.date === bar.date)!.amountMicros!;
      const top = y(amount);
      const negative = top > zeroY;
      return { date: bar.date, x: bar.x + bar.width / 2, text: formatBarValueUsd(amount), value: Number(amount), negative, y: valueLabelY(Math.min(top, zeroY), Math.abs(zeroY - top), negative) };
    }) : [];
    const placedLabels = placeValueLabels(valueLabels, activePoint ? valueLabels.findIndex(label => label.date === activePoint.key) : null, {
      bounds: { minX: 2, maxX: Math.max(3, frame.width - 2), minY: 2, maxY: Math.max(3, frame.height - 2) },
      line: showLicenseLine ? licensePoints : undefined,
    });
    const footer = activePoint && activePoint.key === openDate && openDateLabel ? openDateLabel === "today so far" ? "UTC day still open" : "Partial day at read" : undefined;
    return <>
      {/* role="group" keeps the per-day controls exposed: role="img" would
          make every descendant button presentational in the accessibility
          tree, so keyboard and screen-reader users would lose the days. */}
      <ChartSurface frame={frame} role="group" aria-label={chartLabel}>
        <defs>
          <ChartGradient id={`${gradientId}-bar`} series={licensesPrimary ? "licenses" : "rewards"} from={0.9} to={0.9} />
          <ChartGradient id={`${gradientId}-area`} series={licensesPrimary ? "licenses" : "rewards"} from={0.28} to={0} />
        </defs>
        <ChartGrid frame={frame} ys={leftTicks.map(tick => tick.y).filter(tickY => Math.abs(tickY - primaryBaseline) > 0.5)} />
        <ChartYAxis frame={frame} ticks={leftTicks} />
        {rightTicks.length > 0 && <ChartYAxis frame={frame} ticks={rightTicks} side="right" tone="secondary" />}
        {activeX !== null && chartType === "bar" && <ChartCursorBand frame={frame} x={activeX} width={Math.min(slot, barWidth + 12)} />}
        <g className="chart-plot" data-active={activePoint ? "true" : "false"}>
          {chartType === "bar" ? <>
            {licensesPrimary
              ? geometry.plot.map(point => {
                const count = licenseCounts.get(point.date);
                if (count === undefined) return null;
                const top = licenseY(count);
                return <path key={point.date} className="chart-bar" data-active={activePoint?.key === point.date ? "true" : "false"} data-partial={point.date === openDate ? "true" : undefined} d={barPath(point.x - barWidth / 2, top, barWidth, frame.bottom - top)} fill={`url(#${gradientId}-bar)`} />;
              })
              : geometry.bars.map(bar => {
                const center = bar.x + bar.width / 2;
                const top = y(series.points.find(point => point.date === bar.date)!.amountMicros!);
                const negative = top > zeroY;
                const rectTop = Math.min(top, zeroY);
                const height = Math.abs(zeroY - top);
                const left = center - barWidth / 2;
                const detail: DailyAllocationPoint | undefined = splitPending ? detailByDate.get(bar.date) : undefined;
                const active = activePoint?.key === bar.date ? "true" : "false";
                const partial = bar.date === openDate ? "true" : undefined;
                if (detail && detail.pendingMicros !== 0n && pendingStackable(detail)) {
                  const unlockedTop = y(detail.unlockedMicros);
                  return <g key={bar.date} className="chart-bar" data-active={active} data-partial={partial}>
                    <rect x={left} y={unlockedTop} width={barWidth} height={Math.max(0, zeroY - unlockedTop)} fill={`url(#${gradientId}-bar)`} />
                    <path data-chart-pending={bar.date} d={barPath(left, rectTop, barWidth, Math.max(0, unlockedTop - rectTop))} fill={seriesColor("pending")} />
                    {partial && <ChartLiveBar id={`${gradientId}-live-${bar.date}`} d={barPath(left, rectTop, barWidth, height)} x={left} top={rectTop} width={barWidth} height={height} series="rewards" />}
                    {partial && <path className="chart-bar-partial-outline" d={barPath(left + 0.5, rectTop + 0.5, barWidth - 1, Math.max(0, height - 1))} />}
                  </g>;
                }
                return <g key={bar.date} className="chart-bar" data-active={active} data-partial={partial}>
                  <path d={barPath(left, rectTop, barWidth, height, negative)} fill={`url(#${gradientId}-bar)`} />
                  {partial && !negative && <ChartLiveBar id={`${gradientId}-live-${bar.date}`} d={barPath(left, rectTop, barWidth, height)} x={left} top={rectTop} width={barWidth} height={height} series="rewards" />}
                  {detail && detail.pendingMicros !== 0n && <path data-chart-pending-unstacked={bar.date} d={barPath(left, rectTop, barWidth, height, negative)} fill="none" stroke={seriesColor("pending")} strokeDasharray="3 2" />}
                  {partial && <path className="chart-bar-partial-outline" d={barPath(left + 0.5, rectTop + 0.5, barWidth - 1, Math.max(0, height - 1), negative)} />}
                </g>;
              })}
          </> : <>
            {chartType === "area" && <path d={smoothAreaPath(primaryPoints, primaryBaseline)} fill={`url(#${gradientId}-area)`} />}
            <path className="chart-series-line" d={smoothLinePath(primaryPoints)} stroke={seriesColor(licensesPrimary ? "licenses" : "rewards")} />
          </>}
          {showLicenseLine && <path className="chart-series-line chart-series-line-secondary" d={smoothLinePath(licensePoints)} stroke={seriesColor("licenses")} />}
        </g>
        <ChartBaseline frame={frame} y={primaryBaseline} />
        {valueLabels.map((label, index) => placedLabels.shown.has(index) && <ChartValueLabel key={`value-${label.date}`} x={placedLabels.xs[index]} y={placedLabels.ys[index]} fontSize={placedLabels.fontSize} text={label.text} active={activePoint?.key === label.date} partial={label.date === openDate} />)}
        {activeX !== null && chartType !== "bar" && <ChartCursor frame={frame} x={activeX} />}
        {activeX !== null && chartType !== "bar" && primaryPoints.filter(Boolean).length > 0 && (() => {
          const value = licensesPrimary ? activePoint?.licenseCount ?? null : series.points[activeIndex].amountMicros;
          if (value === null) return null;
          return <ChartActiveDot x={activeX} y={licensesPrimary ? licenseY(value as number) : y(value as bigint)} series={licensesPrimary ? "licenses" : "rewards"} />;
        })()}
        {activeX !== null && showLicenseLine && activePoint?.licenseCount != null && <ChartActiveDot x={activeX} y={licenseY(activePoint.licenseCount)} series="licenses" />}
        <ChartXAxis frame={frame} ticks={xTicks} />
        {interactivePoints.map(point => {
          const area = hitAreas[series.points.findIndex(item => item.date === point.key)];
          return <rect key={`hit-${point.key}`} className="chart-hit-area" data-chart-day={point.key} x={area.x} y={frame.top} width={area.width} height={Math.max(0, frame.bottom - frame.top)} fill="transparent" pointerEvents="all" tabIndex={0} role="button" aria-pressed={pinnedKey === point.key} aria-label={tooltipAriaLabel(point)} onMouseEnter={() => setHoveredKey(point.key)} onMouseLeave={() => setHoveredKey(null)} onFocus={() => setHoveredKey(point.key)} onBlur={() => setHoveredKey(null)} onClick={() => setPinnedKey(current => current === point.key ? null : point.key)} onKeyDown={event => { if (event.key !== "Enter" && event.key !== " ") return; event.preventDefault(); setPinnedKey(current => current === point.key ? null : point.key); }}><title>{(overview && !aggregated ? point.key : point.label) + ": " + (point.amountMicros === null ? "Rewards unavailable" : formatRewards(point.amountMicros)) + " rewards"}</title><desc>{point.licenseCount === null ? `Earning license count unavailable for this UTC ${aggregated ? "period" : "day"}` : (aggregated ? "Peak recorded daily earning licenses in this UTC period: " : "Earning licenses on this UTC day: ") + point.licenseCount.toLocaleString()}</desc></rect>;
        })}
      </ChartSurface>
      {activePoint && activeX !== null && <ChartTooltip frame={frame} x={activeX} title={activePoint.label} items={tooltipItems} footer={footer} />}
    </>;
  }

  const showValueLabels = chartType === "bar" && !licensesPrimary && !cumulative;
  const leftLabels = licensesPrimary ? licenseTicks.ticks.map(tick => tick.toLocaleString()) : rewardTicks.ticks.map(tick => formatCompactRewardsUsd(tick));
  const margin = { top: showValueLabels ? VALUE_LABEL_HEADROOM + (showLicenseLine ? VALUE_LABEL_LINE_HEADROOM : 0) : undefined, left: axisWidth(leftLabels) + 8, right: showLicenseLine ? axisWidth(licenseTicks.ticks.map(tick => tick.toLocaleString())) + 8 : 8 };
  const headline = licensesPrimary
    ? <ChartHeadline label={latestLicenseDate ? `${licenseLabel} · ${aggregated ? tooltipPoints.find(p => p.key === latestLicenseDate)?.label : dayLabel(latestLicenseDate)}` : licenseLabel} value={latestLicenseDate ? licenseCounts.get(latestLicenseDate)!.toLocaleString() : "—"} detail={`Peak ${maxLicenseCount.toLocaleString()} across returned counts`} />
    : <ChartHeadline label={cumulative ? "Total in period" : overview ? `Rewards · ${rangeLabel}` : "Total rewards"} value={formatRewards(total)} change={change} detail={change ? undefined : average !== null && overview ? `${formatRewards(average)} avg/day` : undefined} />;

  return <Card className={overview ? "chart-panel chart-panel-overview" : "chart-panel"}>
    <CardHeader className="gap-3"><div className="chart-toolbar"><div><CardTitle>{title}</CardTitle><p className="panel-note mt-1">{description}</p></div>
      {overview && <div role="group" aria-label="Overview chart period" className="chart-periods">{(["7D", "30D", "90D", "All"] as const).map(value => <Button key={value} variant={range === value ? "outline" : "ghost"} size="sm" aria-pressed={range === value} onClick={() => selectRange(value)}>{value === "All" ? "All time" : value}</Button>)}</div>}
      {overview && licenseEnabled && <div role="group" aria-label="Chart metric" className="chart-periods">
        <Button variant="ghost" size="sm" aria-pressed={metric === "rewards"} onClick={() => setMetric("rewards")}>Earnings</Button>
        <Button variant="ghost" size="sm" aria-pressed={metric === "licenses"} onClick={() => setMetric("licenses")}>Licenses</Button>
      </div>}
      {!overview && !analysisMode && <div className="chart-controls">{!boundedPeriod && <div role="group" aria-label="Chart period" className="chart-periods">
      {["1D", "7D", "30D", "90D", "All"].map(value => <Button key={value} variant={range === value ? "outline" : "ghost"} size="sm" aria-pressed={range === value} onClick={() => selectRange(value as EarningsRange)}>{value}</Button>)}
    </div>}<label className="chart-control-label">Chart<select aria-label="Earnings chart type" value={chartType} onChange={event => setChartType(event.target.value as typeof chartType)} className="ui-select"><option value="bar">Bar</option><option value="line">Line</option><option value="area">Area</option></select></label>
      <label className="chart-control-label">View<select aria-label="Earnings view" value={cumulative ? "cumulative" : "daily"} onChange={event => { setCumulative(event.target.value === "cumulative"); setPage(1); setPinnedKey(null); }} className="ui-select"><option value="daily">Daily</option><option value="cumulative">Cumulative</option></select></label></div>}
    </div></CardHeader>
    <CardContent>
      {overview && range === "All" && <p className="chart-overlay-status">All returned history{dailySeries.points.length ? `: ${formatDate(dailySeries.points[0].date)} – ${formatDate(dailySeries.points.at(-1)!.date)} UTC` : ""}. Provider retention is not verified as lifetime coverage.{aggregated ? ` ${buckets.granularity === "monthly" ? "Monthly" : "Weekly"} bars sum every returned day; license counts show the peak recorded daily count.` : ""}</p>}
      {overview && (range === "90D" || range === "All") && licenseEnabled && <p className="chart-overlay-status">License counts cover returned or cached UTC days only. Older unreported counts remain unavailable.</p>}
      {!licenseStatusInline && licenseCountsLoading && <p role="status" className="chart-overlay-status">Loading license counts…</p>}
      {!allocationAvailable && !licensesOnly && allocationFailed && <p role="alert" className="chart-overlay-status">Unique licenses per day could not be read. Rewards stay on daily statistics. A license is counted once per day, so allocation totals are not shown in its place. <Button variant="outline" size="sm" onClick={dailyAllocations.refresh}><RefreshCw size={13} aria-hidden="true" />Retry license read</Button></p>}
      {(dailySeries.invalidRecords > 0 || dailySeries.missingAmounts > 0) && <p role="status" className="state-callout mb-3 p-3 text-xs leading-5">Some earnings records are incomplete. Missing values are not counted as zero{cumulative ? "; totals after a missing value are unavailable" : ""}.</p>}
      {unavailable && !allocationAvailable ? <ChartEmpty tone="alert">Earnings history is temporarily unavailable.</ChartEmpty> : hasPlottablePoint ? <>
        {!analysisMode && <div className="chart-summary">
          <div className="chart-summary-stats">
            {headline}
            {!overview && <ChartStat label="Avg / day" value={formatRewards(average)} />}
            {!overview && <ChartStat label={licenseEnabled ? "Earning licenses" : "Returned days"} value={licenseEnabled ? (licenseCounts.get(series.points.at(-1)!.date)?.toLocaleString() ?? "—") : series.points.length.toLocaleString()} detail={licenseEnabled ? `Licenses rewarded ${formatDate(series.points.at(-1)!.date)}${detailByDate.get(series.points.at(-1)!.date)?.soFar && openDayLabel ? ` · ${openDayLabel}` : ""}` : undefined} />}
          </div>
          <ChartLegend items={legendItems} config={config} />
        </div>}
        {(!overview || analysisMode) && <div className="chart-legend-row">
          <p className="text-xs text-[var(--text-subtle)]">USD · UTC dates · {windowNote}{statusText}</p>
          {analysisMode && <div className="chart-legend-group"><ChartLegend items={legendItems} config={config} />{licenseStatusInline && <span role="status" className="chart-inline-status">{licenseCountsLoading ? "Licenses per day loading…" : ""}</span>}</div>}
        </div>}
        {allocationAvailable && !overview && <p className="chart-overlay-status">{allocationNote}</p>}
        <ChartContainer config={config} height={responsiveChartHeight(overview ? 236 : 264)} margin={margin}>{renderPlot}</ChartContainer>
        {activePoint && pinnedKey === activePoint.key && <div className="chart-readout" role="status">
          <div className="chart-readout-head"><strong>{activePoint.label}</strong><div className="chart-readout-nav">
            <Button variant="outline" size="sm" aria-label="Previous UTC day" disabled={!previousDay} onClick={() => setPinnedKey(previousDay?.date ?? null)}><ChevronLeft size={14} aria-hidden="true" /></Button>
            <Button variant="outline" size="sm" aria-label="Next UTC day" disabled={!nextDay} onClick={() => setPinnedKey(nextDay?.date ?? null)}><ChevronRight size={14} aria-hidden="true" /></Button>
          </div></div>
          <dl className="chart-readout-grid">
            <div><dt>Total</dt><dd>{formatRewards(activePoint.amountMicros)}</dd></div>
            <div><dt>Unlocked</dt><dd>{activePoint.unlockedMicros === null ? "Unavailable" : formatRewards(activePoint.unlockedMicros)}</dd></div>
            <div><dt>Pending</dt><dd>{activePoint.pendingMicros === null ? "Unavailable" : formatRewards(activePoint.pendingMicros) + (activePoint.pendingUnstacked ? " · not stacked" : "")}</dd></div>
            <div><dt>{aggregated ? "Peak recorded daily licenses" : "Earning licenses"}</dt><dd>{activePoint.licenseCount === null ? "Unavailable" : activePoint.licenseCount.toLocaleString()}</dd></div>
          </dl>
        </div>}
        <p className="chart-footnote">{aggregated ? "Each bar totals its UTC days. Select a period for its breakdown; days with no data are left blank." : allocationAvailable ? "Select a day for its breakdown. Days with no data are left blank, not counted as zero." : "Blank days have no reward record."}</p>
      </> : <ChartEmpty>{dailySeries.missingAmounts || dailySeries.invalidRecords ? "Earnings records could not be plotted." : "No earnings recorded in this period."}</ChartEmpty>}
      {!overview && series.points.length > 0 && <details className="mt-4 text-sm text-[var(--text-muted)]" open={showData} onToggle={event => setShowData(event.currentTarget.open)}>
        <summary className="min-h-11 cursor-pointer py-3">View earnings data</summary>
        {showData && <><DataTable label="Earnings by UTC day" headers={dataHeaders} rows={tableRows} />
          {pageCount > 1 && <nav aria-label="Chart data pagination" className="mt-3 flex flex-wrap items-center justify-between gap-3"><span className="text-xs">Page {currentPage} of {pageCount}</span><div className="flex gap-2"><Button variant="outline" size="sm" disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)}>Previous</Button><Button variant="outline" size="sm" disabled={currentPage >= pageCount} onClick={() => setPage(currentPage + 1)}>Next</Button></div></nav>}
        </>}
      </details>}
    </CardContent>
  </Card>;
}

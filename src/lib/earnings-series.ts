// Explicit extensions keep this module loadable by Node's TypeScript support,
// which the client contract tests use to import `bff-client.ts` directly.
import { CHART_END_X, CHART_MAX_BAR_WIDTH, CHART_START_X } from "./chart-layout.ts";
import { parseMicros, utcDay } from "./reward-format.ts";

export type EarningsRange = "1D" | "7D" | "30D" | "90D" | "All";
export type DailyEarning = { date: string; amountMicros: string | null; allocationCount?: number | null };
export type EarningsPoint = { date: string; timestamp: number; amountMicros: bigint | null; allocationCount: number | null };
export const DAY_MS = 86400000;

/** Prefer the complete allocation total on days it covers, keeping every
 * statistics day outside that bounded read. Never add both sources together. */
export function mergeOverviewEarnings(daily: DailyEarning[], allocations: DailyEarning[]) {
  const covered = new Set(allocations.map(point => point.date));
  return [...daily.filter(point => !covered.has(point.date)), ...allocations];
}

export function consecutiveOverviewBuckets(previous: number, next: number, granularity: "daily" | "weekly" | "monthly") {
  if (granularity !== "monthly") return next - previous === (granularity === "weekly" ? 7 : 1) * DAY_MS;
  const date = new Date(previous);
  return next === Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
}

function isAllocationCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function earningsSeries(daily: DailyEarning[], range: EarningsRange, cumulative: boolean, now = new Date()) {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const days = range === "1D" ? 1 : range === "7D" ? 7 : range === "30D" ? 30 : range === "90D" ? 90 : Infinity;
  const cutoff = today - (days - 1) * DAY_MS;
  const byDay = new Map<number, EarningsPoint>();
  let invalidRecords = 0;
  for (const row of daily) {
    const timestamp = utcDay(row.date);
    if (timestamp === null || timestamp > today) { invalidRecords++; continue; }
    if (timestamp < cutoff) continue;
    const amount = parseMicros(row.amountMicros);
    const count = isAllocationCount(row.allocationCount) ? row.allocationCount : null;
    const previous = byDay.get(timestamp);
    byDay.set(timestamp, {
      date: row.date,
      timestamp,
      amountMicros: previous ? previous.amountMicros === null || amount === null ? null : previous.amountMicros + amount : amount,
      allocationCount: previous
        ? previous.allocationCount === null || count === null ? null : previous.allocationCount + count
        : count,
    });
  }
  const points = [...byDay.values()].sort((a, b) => a.timestamp - b.timestamp);
  let total = 0n, known = true;
  for (const point of points) {
    if (point.amountMicros === null) known = false;
    else total += point.amountMicros;
    if (cumulative) point.amountMicros = known ? total : null;
  }
  return { points, invalidRecords, missingAmounts: points.filter(point => point.amountMicros === null).length };
}

/** Overview presentation only. Accounting totals remain on the daily series.
 * Never omit a returned day or turn an unknown amount into zero. */
export function overviewEarningsBuckets(points: EarningsPoint[]) {
  const granularity: "daily" | "weekly" | "monthly" = points.length > 730 ? "monthly" : points.length > 120 ? "weekly" : "daily";
  const periods = new Map<string, { startDate: string; endDate: string; dates: string[] }>();
  const buckets = new Map<string, EarningsPoint>();
  for (const point of points) {
    const date = new Date(point.timestamp);
    const timestamp = granularity === "monthly" ? Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1)
      : granularity === "weekly" ? point.timestamp - ((date.getUTCDay() + 6) % 7) * DAY_MS : point.timestamp;
    const key = new Date(timestamp).toISOString().slice(0, 10);
    const previous = buckets.get(key);
    buckets.set(key, { date: key, timestamp, amountMicros: previous ? previous.amountMicros === null || point.amountMicros === null ? null : previous.amountMicros + point.amountMicros : point.amountMicros, allocationCount: null });
    const period = periods.get(key);
    if (period) { period.endDate = point.date; period.dates.push(point.date); }
    else periods.set(key, { startDate: point.date, endDate: point.date, dates: [point.date] });
  }
  return { granularity, points: [...buckets.values()], periods };
}

// BigInt arithmetic keeps labels/totals exact. Only bounded chart coordinates
// become floating point. Missing days or values start a new line segment.
export function earningsGeometry(points: EarningsPoint[], options: { max?: bigint; min?: bigint; plotStartX?: number; plotEndX?: number; maxBarWidth?: number } = {}) {
  let min = 0n, max = 0n;
  for (const point of points) if (point.amountMicros !== null) {
    if (point.amountMicros < min) min = point.amountMicros;
    if (point.amountMicros > max) max = point.amountMicros;
  }
  if (options.max !== undefined && options.max > max) max = options.max;
  if (options.min !== undefined && options.min < min) min = options.min;
  // A sub-cent reward must not fill an entire chart whose axes both say $0.00.
  if (max > 0n && max < 10000n) max = 10000n;
  if (min < 0n && min > -10000n) min = -10000n;
  const span = max - min || 1n;
  const y = (amount: bigint) => 180 - Number((amount - min) * 150000000n / span) / 1000000;
  const first = points[0]?.timestamp ?? 0, last = points.at(-1)?.timestamp ?? first;
  const plotStartX = options.plotStartX ?? CHART_START_X;
  const plotEndX = options.plotEndX ?? CHART_END_X;
  const plotSpanX = plotEndX - plotStartX;
  const centerX = plotStartX + plotSpanX / 2;
  const maxBarWidth = options.maxBarWidth ?? CHART_MAX_BAR_WIDTH;
  const plot = points.map(point => ({ ...point, x: first === last ? centerX : plotStartX + (point.timestamp - first) / (last - first) * plotSpanX, y: point.amountMicros === null ? null : y(point.amountMicros) }));
  let previous: typeof plot[number] | undefined;
  const line: string[] = [];
  for (const point of plot) {
    if (point.y === null) { previous = undefined; continue; }
    const connected = previous && point.timestamp - previous.timestamp === DAY_MS;
    line.push(`${connected ? "L" : "M"}${point.x},${point.y}`);
    previous = point;
  }
  const valid = plot.filter(point => point.y !== null);
  // One SVG path marks every observed day, without thousands of DOM nodes.
  const markers = valid.map(point => `M${point.x},${point.y}h0.01`).join(" ");
  const segments: typeof plot[] = [];
  for (const point of plot) {
    if (point.y === null) continue;
    const segment = segments.at(-1);
    if (!segment || point.timestamp - segment.at(-1)!.timestamp !== DAY_MS) segments.push([point]);
    else segment.push(point);
  }
  const area = segments.map(segment => `M${segment[0].x},${y(0n)} ` + segment.map(p => `L${p.x},${p.y}`).join(" ") + ` L${segment.at(-1)!.x},${y(0n)} Z`).join(" ");
  const barWidth = first === last ? maxBarWidth : Math.max(1.5, Math.min(maxBarWidth, plotSpanX * DAY_MS / (last - first) * 0.72));
  const bars = valid.map(point => ({ date: point.date, x: point.x - barWidth / 2, y: Math.min(point.y!, y(0n)), width: barWidth, height: Math.abs(point.y! - y(0n)) }));
  // Partition the plotted x-axis into one large, forgiving hit area per
  // returned day. This makes bar hover work even when a bar is short, sparse,
  // or has no reward value but does have a scan observation.
  const hitAreas = plot.map((point, index) => {
    const slotLeft = index === 0 ? plotStartX : (plot[index - 1]!.x + point.x) / 2;
    const slotRight = index === plot.length - 1 ? plotEndX : (point.x + plot[index + 1]!.x) / 2;
    const left = Math.max(plotStartX, Math.min(slotLeft, point.x - barWidth / 2));
    const right = Math.min(plotEndX, Math.max(slotRight, point.x + barWidth / 2));
    return { date: point.date, x: left, width: Math.max(1, right - left) };
  });
  const stride = Math.max(1, Math.ceil(valid.length / 120));
  // `scaleY` lets a caller map a second, same-scale series (for example the
  // unlocked part of a stacked bar) onto the exact axis this geometry used.
  return { line: line.join(" "), area, bars, markers, plot, hitAreas, tooltipPoints: valid.filter((_, index) => index % stride === 0 || index === valid.length - 1), min, max, zeroY: y(0n), scaleY: y };
}

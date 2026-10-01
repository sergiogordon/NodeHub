import { useState } from "react";
import { formatRewardsUsd as formatRewards, parseMicros, utcDay } from "../lib/reward-format";
import { formatUptime } from "../lib/uptime-format";
import type { LicenseHistoryData } from "../lib/bff-client";
import { CHART_CENTER_X, CHART_END_X, CHART_SPAN_X, CHART_START_X } from "../lib/chart-layout";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";

type ChartType = "bar" | "line" | "area";
type Point = {
  date: string;
  day: number;
  reward: bigint | null;
  uptime: number | null;
  allocationCount: number;
  x: number;
  rewardY: number | null;
  uptimeY: number | null;
};

const CHART_BOTTOM_Y = 180;

function path(points: Point[], field: "rewardY" | "uptimeY") {
  let previous: Point | null = null;
  return points.flatMap(point => {
    const y = point[field];
    if (y === null) {
      previous = null;
      return [];
    }
    const connected = previous !== null && point.day - previous.day === 86400000;
    previous = point;
    return [(connected ? "L" : "M") + point.x + "," + y];
  }).join(" ");
}

function area(points: Point[], field: "rewardY" | "uptimeY", baseline: number) {
  const segments: Point[][] = [];
  let segment: Point[] = [];
  for (const point of points) {
    if (point[field] === null) {
      if (segment.length) segments.push(segment);
      segment = [];
      continue;
    }
    const previous = segment.at(-1);
    if (previous && point.day - previous.day !== 86400000) {
      segments.push(segment);
      segment = [];
    }
    segment.push(point);
  }
  if (segment.length) segments.push(segment);
  return segments.map(group => `M${group[0].x},${baseline} ${group.map(point => `L${point.x},${point[field]}`).join(" ")} L${group.at(-1)!.x},${baseline} Z`).join(" ");
}

function rewardBounds(points: Array<{ reward: bigint | null }>) {
  let min = 0n;
  let max = 0n;
  for (const point of points) {
    if (point.reward === null) continue;
    if (point.reward < min) min = point.reward;
    if (point.reward > max) max = point.reward;
  }
  if (max > 0n && max < 10000n) max = 10000n;
  if (min < 0n && min > -10000n) min = -10000n;
  return { min, max };
}

function rewardY(value: bigint, min: bigint, max: bigint) {
  const span = max - min || 1n;
  return CHART_BOTTOM_Y - Number((value - min) * 150n / span);
}

function buildPoints(data: LicenseHistoryData) {
  const start = utcDay(data.startDate);
  const end = utcDay(data.endDate);
  if (start === null || end === null || start > end) return { points: [] as Point[], min: 0n, max: 0n, zeroY: CHART_BOTTOM_Y };
  const raw = data.daily.flatMap(row => {
    const day = utcDay(row.date);
    if (day === null || day < start || day > end) return [];
    const uptime = typeof row.uptime === "number" && Number.isFinite(row.uptime) && row.uptime >= 0 && row.uptime <= 1 ? row.uptime : null;
    return [{ date: row.date, day, reward: parseMicros(row.amountMicros), uptime, allocationCount: row.allocationCount }];
  }).sort((a, b) => a.day - b.day);
  const bounds = rewardBounds(raw);
  return {
    min: bounds.min,
    max: bounds.max,
    zeroY: rewardY(0n, bounds.min, bounds.max),
    points: raw.map(row => ({
      ...row,
      x: start === end ? CHART_CENTER_X : CHART_START_X + (row.day - start) / (end - start) * CHART_SPAN_X,
      rewardY: row.reward === null ? null : rewardY(row.reward, bounds.min, bounds.max),
      uptimeY: row.uptime === null ? null : CHART_BOTTOM_Y - row.uptime * 150,
    })),
  };
}

export function LicensePerformanceChart({ data, widget, rewardLabel = "Rewards" }: { data: LicenseHistoryData; rewardLabel?: string; widget?: { title: string; display: "bar" | "line" | "area" } }) {
  const [internalChartType, setChartType] = useState<ChartType>("bar");
  const chartType = widget?.display ?? internalChartType;
  const geometry = buildPoints(data);
  const plotted = geometry.points.some(point => point.rewardY !== null || point.uptimeY !== null);
  const barWidth = geometry.points.length <= 1 ? 24 : Math.max(1, Math.min(18, CHART_SPAN_X / geometry.points.length * 0.55));
  const rewardPath = path(geometry.points, "rewardY");
  const uptimePath = path(geometry.points, "uptimeY");

  return <Card className="chart-panel">
    <CardHeader className="gap-3"><div className="chart-toolbar"><div><CardTitle>{widget?.title ?? "Reward & uptime correlation"}</CardTitle><p className="panel-note mt-1">Daily license performance across the selected UTC window.</p></div>{!widget && <label className="chart-control-label">Chart<select aria-label="License performance chart type" value={chartType} onChange={event => setChartType(event.target.value as ChartType)} className="ui-select"><option value="bar">Bar</option><option value="line">Line</option><option value="area">Area</option></select></label>}</div></CardHeader>
    <CardContent>
      <p className="panel-note mb-3">{rewardLabel} use the left USD axis; uptime uses the right percentage axis. A gap means that value was not reported for that day.</p>
      {!plotted ? <p className="py-8 text-sm text-[var(--text-muted)]">No reward or uptime records returned for this period.</p> : <>
        <div className="chart-legend mb-3 flex flex-wrap gap-4 text-xs" aria-label="License performance chart legend"><span className="inline-flex items-center gap-2"><i className="h-2.5 w-2.5 rounded-full bg-[var(--chart-line)]" aria-hidden="true" />{rewardLabel} (USD)</span><span className="inline-flex items-center gap-2"><i className="h-2.5 w-2.5 rounded-full bg-[var(--chart-secondary)]" aria-hidden="true" />Uptime</span></div>
        <svg className="chart-svg h-auto min-h-40 w-full" viewBox="0 0 770 225" role="img" aria-label={`Daily license uptime and ${rewardLabel.toLowerCase()} ${chartType} chart for the last ${data.days} days`}>
          {[30, 80, 130, 180].map(y => <line key={y} x1={CHART_START_X} x2={CHART_END_X} y1={y} y2={y} stroke="var(--chart-grid)" strokeDasharray="4 4" />)}
          <line x1={CHART_START_X} x2={CHART_END_X} y1={geometry.zeroY} y2={geometry.zeroY} stroke="var(--chart-axis)" />
          <text x="75" y="34" textAnchor="end" fontSize="11" fill="var(--chart-label)">{formatRewards(geometry.max)}</text><text x="75" y="184" textAnchor="end" fontSize="11" fill="var(--chart-label)">{formatRewards(geometry.min)}</text>
          <text x="745" y="34" fontSize="11" fill="var(--chart-label)">100%</text><text x="745" y="184" fontSize="11" fill="var(--chart-label)">0%</text>
          {chartType === "bar" ? <>
            {geometry.points.map(point => <rect key={point.date} x={point.x - barWidth / 2} y={point.rewardY === null ? geometry.zeroY : Math.min(point.rewardY, geometry.zeroY)} width={barWidth} height={point.rewardY === null ? 0 : Math.abs(point.rewardY - geometry.zeroY)} rx="3" fill="var(--chart-bar)"><title>{`${point.date} · ${rewardLabel}: ${point.reward === null ? "Unavailable" : formatRewards(point.reward)} · ${point.uptime === null ? "Uptime unavailable" : formatUptime(point.uptime)} · ${point.allocationCount.toLocaleString()} allocations`}</title></rect>)}
            <path d={uptimePath} fill="none" stroke="var(--chart-secondary)" strokeWidth="2.25" />
            {geometry.points.flatMap(point => point.uptimeY === null ? [] : [<circle key={`uptime-bar-${point.date}`} cx={point.x} cy={point.uptimeY} r="3" fill="var(--chart-secondary)" />])}
          </> : <>
            {chartType === "area" && <><path d={area(geometry.points, "rewardY", geometry.zeroY)} fill="var(--chart-line)" opacity="0.14" /><path d={area(geometry.points, "uptimeY", CHART_BOTTOM_Y)} fill="var(--chart-secondary)" opacity="0.14" /></>}
            <path d={rewardPath} fill="none" stroke="var(--chart-line)" strokeWidth="2.5" /><path d={uptimePath} fill="none" stroke="var(--chart-secondary)" strokeWidth="2.5" />
            {geometry.points.flatMap(point => point.rewardY === null ? [] : [<circle key={`reward-${point.date}`} cx={point.x} cy={point.rewardY} r="3.5" fill="var(--chart-line)"><title>{`${point.date} · ${rewardLabel}: ${formatRewards(point.reward!)} · ${point.allocationCount.toLocaleString()} allocations`}</title></circle>])}
            {geometry.points.flatMap(point => point.uptimeY === null ? [] : [<circle key={`uptime-${point.date}`} cx={point.x} cy={point.uptimeY} r="3.5" fill="var(--chart-secondary)"><title>{`${point.date} · ${formatUptime(point.uptime!)}`}</title></circle>])}
          </>}
          {geometry.points.length === 1 ? <text x={CHART_CENTER_X} y="207" textAnchor="middle" fontSize="11" fill="var(--chart-label)">{geometry.points[0].date}</text> : <><text x={CHART_START_X} y="207" fontSize="11" fill="var(--chart-label)">{data.startDate}</text><text x={CHART_END_X} y="207" textAnchor="end" fontSize="11" fill="var(--chart-label)">{data.endDate}</text></>}
        </svg>
      </>}
    </CardContent>
  </Card>;
}

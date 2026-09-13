import { useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { formatRewardsUsd as formatRewards } from "../lib/reward-format";
import { buildEarningLicenseWindows, type DailyRewardRecord, type EarningLicenseWindowCounts, type RewardWindowSummary } from "../lib/earning-license-series";

type ChartType = "bar" | "line" | "area";

function path(points: Array<{ x: number; y: number }>) {
  return points.map((point, index) => `${index ? "L" : "M"}${point.x},${point.y}`).join(" ");
}

function area(points: Array<{ x: number; y: number }>, baseline: number) {
  return points.length ? `M${points[0].x},${baseline} ${path(points)} L${points.at(-1)!.x},${baseline} Z` : "";
}

function scale(value: number | null, minimum: number, maximum: number) {
  if (value === null) return null;
  const span = maximum - minimum || 1;
  return 180 - ((value - minimum) / span) * 150;
}

function rewardNumber(value: bigint | null) {
  if (value === null) return null;
  const dollars = Number(value) / 1e6;
  return Number.isFinite(dollars) ? dollars : null;
}

export function EarningLicenseChart({
  daily,
  rewardWindows,
  counts,
  dailyUnavailable = false,
}: {
  daily: DailyRewardRecord[] | null;
  rewardWindows?: RewardWindowSummary | null;
  counts?: EarningLicenseWindowCounts | null;
  dailyUnavailable?: boolean;
}) {
  const [chartType, setChartType] = useState<ChartType>("bar");
  const rows = buildEarningLicenseWindows({ daily, rewardWindows, counts });
  const rewardValues = rows.map(row => rewardNumber(row.rewardsMicros)).filter((value): value is number => value !== null);
  const licenseValues = rows.map(row => row.licenseCount).filter((value): value is number => value !== null && Number.isFinite(value));
  const minRewards = Math.min(0, ...rewardValues);
  const maxRewards = Math.max(0, ...rewardValues);
  const maxLicenses = Math.max(0, ...licenseValues);
  const rewardBaseline = scale(0, minRewards, maxRewards) ?? 180;
  const plotted = rows.map((row, index) => ({
    row,
    x: 150 + index * 290,
    rewardY: scale(rewardNumber(row.rewardsMicros), minRewards, maxRewards),
    licenseY: scale(row.licenseCount, 0, maxLicenses),
  }));
  const rewardPoints = plotted.flatMap(point => point.rewardY === null ? [] : [{ x: point.x - 18, y: point.rewardY }]);
  const licensePoints = plotted.flatMap(point => point.licenseY === null ? [] : [{ x: point.x + 18, y: point.licenseY }]);
  const canPlot = rewardPoints.length > 0 || licensePoints.length > 0;

  return <Card className="chart-panel mt-5">
    <CardHeader className="gap-3"><div className="chart-toolbar"><div><CardTitle>Earnings &amp; earning licenses</CardTitle><p className="panel-note mt-1">Compare reward value with unique licenses that earned in each provider window.</p></div><label className="chart-control-label">Chart<select aria-label="Earning-license chart type" value={chartType} onChange={event => setChartType(event.target.value as ChartType)} className="ui-select"><option value="bar">Bar</option><option value="line">Line</option><option value="area">Area</option></select></label></div></CardHeader>
    <CardContent>
      <p className="panel-note mb-4">Rewards are USD from returned account records. License counts are unique licenses with positive net rewards after a complete fleet scan. The 24H count is rolling; the reward value uses Unetwork’s UTC-day field.</p>
      {!counts ? <p role="status" className="empty-state rounded-lg border border-dashed border-[var(--border-strong)] p-5 text-sm">Run the complete earning-license scan above to populate this comparison. Until both sources are available, NodeHub does not draw a guessed license trend.</p> : !canPlot ? <p role="status" className="empty-state rounded-lg border border-dashed border-[var(--border-strong)] p-5 text-sm">The account returned no plottable reward records for these windows. License counts remain available above.</p> : <>
        {dailyUnavailable && <p role="status" className="state-callout mb-3 p-3 text-xs leading-5">Daily reward history is unavailable for some windows. Missing reward values are shown as —; the license counts remain from the completed fleet scan.</p>}
        <div className="chart-legend mb-3 flex flex-wrap gap-4 text-xs" aria-label="Chart legend"><span className="inline-flex items-center gap-2"><i className="h-2.5 w-2.5 rounded-full bg-[var(--chart-line)]" aria-hidden="true" />Rewards (USD)</span><span className="inline-flex items-center gap-2"><i className="h-2.5 w-2.5 rounded-full bg-[var(--chart-secondary)]" aria-hidden="true" />Earning licenses</span></div>
        <svg className="chart-svg h-auto min-h-40 w-full" viewBox="0 0 860 235" role="img" aria-label={`Rewards and earning licenses by ${chartType} chart for 24H, 7D and 30D`}>
          {[30, 80, 130, 180].map(y => <line key={y} x1="95" x2="805" y1={y} y2={y} stroke="var(--chart-grid)" strokeDasharray="4 4" />)}
          <text x="88" y="34" textAnchor="end" fontSize="11" fill="var(--chart-label)">{formatRewards(String(Math.round(maxRewards * 1e6)))}</text>
          <text x="88" y="184" textAnchor="end" fontSize="11" fill="var(--chart-label)">$0.00</text>
          <text x="812" y="34" fontSize="11" fill="var(--chart-label)">{maxLicenses.toLocaleString()}</text>
          <text x="812" y="184" fontSize="11" fill="var(--chart-label)">0</text>
          {chartType === "bar" ? plotted.map(point => <g key={point.row.key}><rect x={point.x - 30} y={point.rewardY === null ? rewardBaseline : Math.min(point.rewardY, rewardBaseline)} width="24" height={point.rewardY === null ? 0 : Math.abs(rewardBaseline - point.rewardY)} rx="3" fill="var(--chart-line)" opacity="0.82"><title>{`${point.row.label}: ${point.row.rewardsMicros === null ? "Rewards unavailable" : formatRewards(point.row.rewardsMicros)} · ${point.row.licenseCount === null ? "License count unavailable" : `${point.row.licenseCount.toLocaleString()} licenses`}`}</title></rect><rect x={point.x + 6} y={point.licenseY ?? 180} width="24" height={point.licenseY === null ? 0 : 180 - point.licenseY} rx="3" fill="var(--chart-secondary)" opacity="0.82"><title>{`${point.row.label}: ${point.row.licenseCount === null ? "License count unavailable" : `${point.row.licenseCount.toLocaleString()} licenses`} · ${point.row.rewardsMicros === null ? "Rewards unavailable" : formatRewards(point.row.rewardsMicros)}`}</title></rect></g>) : <>
            {chartType === "area" && <><path d={area(rewardPoints, rewardBaseline)} fill="var(--chart-line)" opacity="0.14" /><path d={area(licensePoints, 180)} fill="var(--chart-secondary)" opacity="0.14" /></>}
            <path d={path(rewardPoints)} fill="none" stroke="var(--chart-line)" strokeWidth="2.5" />
            <path d={path(licensePoints)} fill="none" stroke="var(--chart-secondary)" strokeWidth="2.5" />
            {rewardPoints.map(point => <circle key={`reward-${point.x}`} cx={point.x} cy={point.y} r="4" fill="var(--chart-line)" />)}
            {licensePoints.map(point => <circle key={`license-${point.x}`} cx={point.x} cy={point.y} r="4" fill="var(--chart-secondary)" />)}
          </>}
          {plotted.map(point => <text key={`label-${point.row.key}`} x={point.x} y="207" textAnchor="middle" fontSize="11" fill="var(--chart-label)">{point.row.label}</text>)}
        </svg>
        <div className="mt-3 grid gap-3 sm:grid-cols-3">{rows.map(row => <div key={row.key} className="metric-inset rounded-xl border border-[var(--border)] p-4"><p className="metric-label">{row.label}</p><p className="metric-value mt-2 text-lg">{row.rewardsMicros === null ? "—" : formatRewards(row.rewardsMicros)}</p><p className="panel-note mt-1">{row.licenseCount === null ? "License count unavailable" : `${row.licenseCount.toLocaleString()} earning licenses`}</p></div>)}</div>
        <p className="panel-note mt-4">This comparison is not a historical daily license-count series. NodeHub will not interpolate missing provider history.</p>
      </>}
    </CardContent>
  </Card>;
}

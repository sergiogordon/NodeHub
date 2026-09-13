import { useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { DataTable } from "./data-table";
import { formatCompactRewardsUsd, formatDate, formatRewardsUsd as formatRewards, formatTimestampUtc, utcDay } from "../lib/reward-format";
import { buildEarningLicenseWindows, buildObservedEarningLicenseHistory, observedHistoryWindow, type DailyRewardRecord, type EarningLicenseHistoryWindow, type EarningLicenseSnapshot, type EarningLicenseWindowCounts, type EarningWindowKey, type RewardWindowSummary } from "../lib/earning-license-series";
import { areaPath, linePath } from "../lib/chart-paths";

type ChartType = "bar" | "line" | "area";

type ChartTooltipPoint = {
  key: string;
  label: string;
  x: number;
  y: number;
  rewardsMicros: bigint | null;
  licenseCount: number | null;
  licenseLabel: string;
};

function tooltipPosition(point: ChartTooltipPoint) {
  return {
    x: Math.max(96, Math.min(635, point.x - 110)),
    y: Math.max(8, Math.min(116, point.y - 78)),
  };
}

function ChartTooltip({ point }: { point: ChartTooltipPoint | null }) {
  if (!point) return null;
  const position = tooltipPosition(point);
  return <g data-chart-tooltip="true" role="status" aria-live="polite" pointerEvents="none">
    <rect x={position.x} y={position.y} width="220" height="62" rx="8" fill="var(--surface-elevated)" stroke="var(--border-strong)" />
    <text x={position.x + 12} y={position.y + 17} fontSize="11" fontWeight="600" fill="var(--text-strong)">{point.label}</text>
    <text x={position.x + 12} y={position.y + 35} fontSize="11" fill="var(--text-muted)">Earned: {point.rewardsMicros === null ? "Unavailable" : formatRewards(point.rewardsMicros)}</text>
    <text x={position.x + 12} y={position.y + 52} fontSize="11" fill="var(--text-muted)">{point.licenseCount === null ? "Earning licenses: unavailable" : `${point.licenseCount.toLocaleString()} ${point.licenseLabel}`}</text>
  </g>;
}

function tooltipAriaLabel(point: ChartTooltipPoint) {
  return `${point.label}. Earned ${point.rewardsMicros === null ? "unavailable" : formatRewards(point.rewardsMicros)}. ${point.licenseCount === null ? "Earning license count unavailable" : `${point.licenseCount.toLocaleString()} ${point.licenseLabel}`}.`;
}

function scale(value: number | null, minimum: number, maximum: number) {
  if (value === null) return null;
  const span = maximum - minimum || 1;
  return 180 - ((value - minimum) / span) * 150;
}

function rewardBounds(rows: Array<{ rewardsMicros: bigint | null }>) {
  let min = 0n;
  let max = 0n;
  for (const row of rows) {
    if (row.rewardsMicros === null) continue;
    if (row.rewardsMicros < min) min = row.rewardsMicros;
    if (row.rewardsMicros > max) max = row.rewardsMicros;
  }
  // Keep a visible one-cent scale for sub-cent rewards without converting
  // the source integer into an imprecise floating-point value.
  if (max > 0n && max < 10000n) max = 10000n;
  if (min < 0n && min > -10000n) min = -10000n;
  return { min, max };
}

function rewardY(value: bigint | null, min: bigint, max: bigint) {
  if (value === null) return null;
  const span = max - min || 1n;
  return 180 - Number((value - min) * 150n / span);
}

function observedRewardBounds(rows: Array<{ rewardsMicros: bigint | null }>) {
  let min = 0n;
  let max = 0n;
  for (const row of rows) {
    if (row.rewardsMicros === null) continue;
    if (row.rewardsMicros < min) min = row.rewardsMicros;
    if (row.rewardsMicros > max) max = row.rewardsMicros;
  }
  if (max > 0n && max < 10000n) max = 10000n;
  if (min < 0n && min > -10000n) min = -10000n;
  return { min, max };
}

function ObservedHistory({ daily, history, chartType }: { daily: DailyRewardRecord[] | null; history?: EarningLicenseSnapshot[] | null; chartType: ChartType }) {
  const [historyWindow, setHistoryWindow] = useState<EarningLicenseHistoryWindow>("7D");
  const [activePointKey, setActivePointKey] = useState<string | null>(null);
  const allRows = buildObservedEarningLicenseHistory({ daily, history }, historyWindow);
  const licenseCountLabel = historyWindow === "24H" ? "24H earning licenses" : historyWindow === "30D" ? "30D earning licenses" : "7D earning licenses";
  if (!allRows.length) return <p role="status" className="mt-5 rounded-lg border border-dashed border-[var(--border-strong)] p-4 text-sm text-[var(--text-muted)]">No completed NodeHub scan snapshots exist yet. Run a full earning-license scan to start a real history; NodeHub will not backfill or interpolate days.</p>;
  const windowed = observedHistoryWindow(allRows, historyWindow);
  const rows = windowed.points;
  if (!rows.length) return <section aria-label="Observed earning-license history" className="mt-6 border-t border-[var(--border-soft)] pt-5"><div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="text-base font-semibold text-[var(--text-strong)]">Observed earning-license trend</h3><p className="panel-note mt-1">No completed scan snapshot falls inside the selected {historyWindow} window. Run a full scan to record a real observation.</p></div><label className="chart-control-label"><span>History window</span><select aria-label="Earning-license history window" className="ui-select" value={historyWindow} onChange={event => setHistoryWindow(event.target.value as EarningLicenseHistoryWindow)}><option value="24H">24H</option><option value="7D">7D</option><option value="30D">30D</option></select></label></div></section>;
  const rewardRange = observedRewardBounds(rows);
  const maxLicenses = Math.max(0, ...rows.map(row => row.licenseCount));
  const first = utcDay(windowed.startDate!)!;
  const last = utcDay(windowed.endDate!)!;
  const xFor = (date: string) => first === last ? 430 : 110 + ((utcDay(date)! - first) / (last - first)) * 650;
  const plotted = rows.map(row => ({ row, x: xFor(row.date), rewardY: rewardY(row.rewardsMicros, rewardRange.min, rewardRange.max), licenseY: scale(row.licenseCount, 0, maxLicenses) }));
  const rewardPoints = plotted.map(point => point.rewardY === null ? null : { x: point.x - 7, y: point.rewardY });
  const licensePoints = plotted.map(point => point.licenseY === null ? null : { x: point.x + 7, y: point.licenseY });
  const rewardObservedPoints = rewardPoints.filter((point): point is { x: number; y: number } => point !== null);
  const licenseObservedPoints = licensePoints.filter((point): point is { x: number; y: number } => point !== null);
  const rewardBaseline = rewardY(0n, rewardRange.min, rewardRange.max) ?? 180;
  const labels = windowed.startDate === windowed.endDate ? [windowed.startDate!] : [windowed.startDate!, windowed.endDate!];
  const tooltipPoints: ChartTooltipPoint[] = plotted.map(point => ({ key: point.row.date, label: formatDate(point.row.date) + " (UTC)", x: point.x, y: point.rewardY ?? point.licenseY ?? 180, rewardsMicros: point.row.rewardsMicros, licenseCount: point.row.licenseCount, licenseLabel: licenseCountLabel }));
  const activeTooltip = tooltipPoints.find(point => point.key === activePointKey) ?? null;
  return <section aria-label="Observed earning-license history" className="mt-6 border-t border-[var(--border-soft)] pt-5">
    <div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="text-base font-semibold text-[var(--text-strong)]">Observed earning-license trend</h3><p className="panel-note mt-1">Each point is the latest complete fleet scan observed on that UTC date. The selected {historyWindow} series uses the provider’s matching rolling window; rewards use the provider’s UTC-day record. Missing scan days remain gaps.</p></div><div className="flex flex-wrap items-end gap-4"><label className="chart-control-label"><span>History window</span><select aria-label="Earning-license history window" className="ui-select" value={historyWindow} onChange={event => setHistoryWindow(event.target.value as EarningLicenseHistoryWindow)}><option value="24H">24H</option><option value="7D">7D</option><option value="30D">30D</option></select></label><div className="chart-legend flex flex-wrap gap-4 text-xs" aria-label="Observed trend legend"><span className="inline-flex items-center gap-2"><i className="h-2.5 w-2.5 rounded-full bg-[var(--chart-line)]" aria-hidden="true" />Rewards (USD)</span><span className="inline-flex items-center gap-2"><i className="h-2.5 w-2.5 rounded-full bg-[var(--chart-secondary)]" aria-hidden="true" />{licenseCountLabel}</span></div></div></div>
    <svg className="chart-svg mt-4 h-auto min-h-40 w-full" viewBox="0 0 860 235" role="img" aria-label={`Observed rewards and ${licenseCountLabel} by ${chartType} chart`}>
      {[30, 80, 130, 180].map(y => <line key={y} x1="80" x2="790" y1={y} y2={y} stroke="var(--chart-grid)" strokeDasharray="4 4" />)}
      <text x="73" y="34" textAnchor="end" fontSize="11" fill="var(--chart-label)">{formatCompactRewardsUsd(rewardRange.max)}</text><text x="73" y="184" textAnchor="end" fontSize="11" fill="var(--chart-label)">{formatCompactRewardsUsd(rewardRange.min)}</text>
      <text x="797" y="34" fontSize="11" fill="var(--chart-label)">{maxLicenses.toLocaleString()}</text><text x="797" y="184" fontSize="11" fill="var(--chart-label)">0</text>
          {chartType === "bar" ? <>
            {plotted.map(point => <rect key={point.row.date} x={point.x - 14} y={point.rewardY === null ? rewardBaseline : Math.min(point.rewardY, rewardBaseline)} width="18" height={point.rewardY === null ? 0 : Math.abs(rewardBaseline - point.rewardY)} rx="3" fill="var(--chart-bar)"><title>{`${point.row.date}: ${point.row.rewardsMicros === null ? "Rewards unavailable" : formatRewards(point.row.rewardsMicros)} · ${point.row.licenseCount.toLocaleString()} ${licenseCountLabel}`}</title></rect>)}
            <path d={linePath(licensePoints)} fill="none" stroke="var(--chart-secondary)" strokeWidth="2.25" />
            {licenseObservedPoints.map(point => <circle key={`observed-license-bar-${point.x}`} cx={point.x} cy={point.y} r="3.5" fill="var(--chart-secondary)" />)}
          </> : <>
        {chartType === "area" && <><path d={areaPath(rewardPoints, rewardBaseline)} fill="var(--chart-line)" opacity="0.14" /><path d={areaPath(licensePoints, 180)} fill="var(--chart-secondary)" opacity="0.14" /></>}
        <path d={linePath(rewardPoints)} fill="none" stroke="var(--chart-line)" strokeWidth="2.5" /><path d={linePath(licensePoints)} fill="none" stroke="var(--chart-secondary)" strokeWidth="2.5" />
        {rewardObservedPoints.map(point => <circle key={`observed-reward-${point.x}`} cx={point.x} cy={point.y} r="3.5" fill="var(--chart-line)" />)}{licenseObservedPoints.map(point => <circle key={`observed-license-${point.x}`} cx={point.x} cy={point.y} r="3.5" fill="var(--chart-secondary)" />)}
          </>}
          {tooltipPoints.map(point => <circle key={`observed-hit-${point.key}`} cx={point.x} cy={point.y} r="18" fill="transparent" tabIndex={0} role="img" aria-label={tooltipAriaLabel(point)} onMouseEnter={() => setActivePointKey(point.key)} onMouseLeave={() => setActivePointKey(null)} onFocus={() => setActivePointKey(point.key)} onBlur={() => setActivePointKey(null)} />)}
          {labels.map((label, index) => <text key={label} x={index === 0 ? 90 : 780} y="207" textAnchor={index === 0 ? "start" : "end"} fontSize="11" fill="var(--chart-label)">{formatDate(label)}</text>)}
          <ChartTooltip point={activeTooltip} />
        </svg>
    <details className="mt-3 text-sm text-[var(--text-muted)]"><summary className="min-h-11 cursor-pointer py-3">View scan observations</summary><DataTable label="Earning-license scan observations" headers={["Observed (UTC)", "24H", "7D", "30D", "Rewards (USD)"]} rows={rows.map(row => { const snapshot = history?.find(candidate => candidate.date === row.date); return [formatTimestampUtc(row.observedAt), snapshot?.last24h.toLocaleString() ?? "—", snapshot?.last7Days.toLocaleString() ?? "—", snapshot?.last30Days.toLocaleString() ?? "—", row.rewardsMicros === null ? "—" : formatRewards(row.rewardsMicros)]; })} empty="No scan observations returned." /></details>
  </section>;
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
  const [windowKey, setWindowKey] = useState<EarningWindowKey | "ALL">("ALL");
  const [activePointKey, setActivePointKey] = useState<string | null>(null);
  const rows = buildEarningLicenseWindows({ daily, rewardWindows, counts });
  const chartRows = windowKey === "ALL" ? rows : rows.filter(row => row.key === windowKey);
  const rewardRange = rewardBounds(chartRows);
  const licenseValues = chartRows.map(row => row.licenseCount).filter((value): value is number => value !== null && Number.isFinite(value));
  const maxLicenses = Math.max(0, ...licenseValues);
  const rewardBaseline = rewardY(0n, rewardRange.min, rewardRange.max) ?? 180;
  const plotted = chartRows.map((row, index) => ({
    row,
    x: 150 + index * 290,
    rewardY: rewardY(row.rewardsMicros, rewardRange.min, rewardRange.max),
    licenseY: scale(row.licenseCount, 0, maxLicenses),
  }));
  const rewardPoints = plotted.map(point => point.rewardY === null ? null : { x: point.x - 18, y: point.rewardY });
  const licensePoints = plotted.map(point => point.licenseY === null ? null : { x: point.x + 18, y: point.licenseY });
  const rewardObservedPoints = rewardPoints.filter((point): point is { x: number; y: number } => point !== null);
  const licenseObservedPoints = licensePoints.filter((point): point is { x: number; y: number } => point !== null);
  const canPlot = rewardObservedPoints.length > 0 || licenseObservedPoints.length > 0;
  const tooltipPoints: ChartTooltipPoint[] = plotted.map(point => ({ key: point.row.key, label: point.row.label, x: point.x, y: point.rewardY ?? point.licenseY ?? 180, rewardsMicros: point.row.rewardsMicros, licenseCount: point.row.licenseCount, licenseLabel: "earning licenses" }));
  const activeTooltip = tooltipPoints.find(point => point.key === activePointKey) ?? null;

  return <Card className="chart-panel mt-5">
    <CardHeader className="gap-3"><div className="chart-toolbar"><div><CardTitle>Earnings &amp; earning licenses</CardTitle><p className="panel-note mt-1">Compare reward value with unique licenses that earned in each provider window.</p></div><div className="chart-controls"><label className="chart-control-label">Window<select aria-label="Earning-license chart window" value={windowKey} onChange={event => setWindowKey(event.target.value as EarningWindowKey | "ALL")} className="ui-select"><option value="ALL">All windows</option><option value="24H">24H</option><option value="7D">7D</option><option value="30D">30D</option></select></label><label className="chart-control-label">Chart<select aria-label="Earning-license chart type" value={chartType} onChange={event => setChartType(event.target.value as ChartType)} className="ui-select"><option value="bar">Bar</option><option value="line">Line</option><option value="area">Area</option></select></label></div></div></CardHeader>
    <CardContent>
      <p className="panel-note mb-4">Rewards are USD from returned account records. License counts are unique licenses with positive net rewards after a complete fleet scan. The 24H count is rolling; the reward value uses Unetwork’s UTC-day field.</p>
      {!counts ? <p role="status" className="empty-state rounded-lg border border-dashed border-[var(--border-strong)] p-5 text-sm">Run the complete earning-license scan above to populate this comparison. Until both sources are available, NodeHub does not draw a guessed license trend.</p> : !canPlot ? <p role="status" className="empty-state rounded-lg border border-dashed border-[var(--border-strong)] p-5 text-sm">The account returned no plottable reward records for these windows. License counts remain available above.</p> : <>
        {dailyUnavailable && <p role="status" className="state-callout mb-3 p-3 text-xs leading-5">Daily reward history is unavailable for some windows. Missing reward values are shown as —; the license counts remain from the completed fleet scan.</p>}
        <div className="chart-legend mb-3 flex flex-wrap gap-4 text-xs" aria-label="Chart legend"><span className="inline-flex items-center gap-2"><i className="h-2.5 w-2.5 rounded-full bg-[var(--chart-line)]" aria-hidden="true" />Rewards (USD)</span><span className="inline-flex items-center gap-2"><i className="h-2.5 w-2.5 rounded-full bg-[var(--chart-secondary)]" aria-hidden="true" />Earning licenses</span></div>
        <svg className="chart-svg h-auto min-h-40 w-full" viewBox="0 0 860 235" role="img" aria-label={`Rewards and earning licenses by ${chartType} chart for ${windowKey === "ALL" ? "24H, 7D and 30D" : windowKey}`}>
          {[30, 80, 130, 180].map(y => <line key={y} x1="95" x2="805" y1={y} y2={y} stroke="var(--chart-grid)" strokeDasharray="4 4" />)}
          <text x="88" y="34" textAnchor="end" fontSize="11" fill="var(--chart-label)">{formatRewards(rewardRange.max)}</text>
          <text x="88" y="184" textAnchor="end" fontSize="11" fill="var(--chart-label)">{formatRewards(rewardRange.min)}</text>
          <text x="812" y="34" fontSize="11" fill="var(--chart-label)">{maxLicenses.toLocaleString()}</text>
          <text x="812" y="184" fontSize="11" fill="var(--chart-label)">0</text>
          {chartType === "bar" ? <>
            {plotted.map(point => <rect key={point.row.key} x={point.x - 22} y={point.rewardY === null ? rewardBaseline : Math.min(point.rewardY, rewardBaseline)} width="28" height={point.rewardY === null ? 0 : Math.abs(rewardBaseline - point.rewardY)} rx="4" fill="var(--chart-bar)"><title>{`${point.row.label}: ${point.row.rewardsMicros === null ? "Rewards unavailable" : formatRewards(point.row.rewardsMicros)} · ${point.row.licenseCount === null ? "License count unavailable" : `${point.row.licenseCount.toLocaleString()} licenses`}`}</title></rect>)}
            <path d={linePath(licensePoints)} fill="none" stroke="var(--chart-secondary)" strokeWidth="2.5" />
            {licenseObservedPoints.map(point => <circle key={`license-bar-${point.x}`} cx={point.x} cy={point.y} r="4" fill="var(--chart-secondary)" />)}
          </> : <>
            {chartType === "area" && <><path d={areaPath(rewardPoints, rewardBaseline)} fill="var(--chart-line)" opacity="0.14" /><path d={areaPath(licensePoints, 180)} fill="var(--chart-secondary)" opacity="0.14" /></>}
            <path d={linePath(rewardPoints)} fill="none" stroke="var(--chart-line)" strokeWidth="2.5" />
            <path d={linePath(licensePoints)} fill="none" stroke="var(--chart-secondary)" strokeWidth="2.5" />
            {rewardObservedPoints.map(point => <circle key={`reward-${point.x}`} cx={point.x} cy={point.y} r="4" fill="var(--chart-line)" />)}
            {licenseObservedPoints.map(point => <circle key={`license-${point.x}`} cx={point.x} cy={point.y} r="4" fill="var(--chart-secondary)" />)}
          </>}
          {tooltipPoints.map(point => <circle key={`hit-${point.key}`} cx={point.x} cy={point.y} r="22" fill="transparent" tabIndex={0} role="img" aria-label={tooltipAriaLabel(point)} onMouseEnter={() => setActivePointKey(point.key)} onMouseLeave={() => setActivePointKey(null)} onFocus={() => setActivePointKey(point.key)} onBlur={() => setActivePointKey(null)} />)}
          {plotted.map(point => <text key={`label-${point.row.key}`} x={point.x} y="207" textAnchor="middle" fontSize="11" fill="var(--chart-label)">{point.row.label}</text>)}
          <ChartTooltip point={activeTooltip} />
        </svg>
        <div className="mt-3 grid gap-3 sm:grid-cols-3">{rows.map(row => <div key={row.key} className="metric-inset rounded-xl border border-[var(--border)] p-4"><p className="metric-label">{row.label}</p><p className="metric-value mt-2 text-lg">{row.rewardsMicros === null ? "—" : formatRewards(row.rewardsMicros)}</p><p className="panel-note mt-1">{row.licenseCount === null ? "License count unavailable" : `${row.licenseCount.toLocaleString()} earning licenses`}</p></div>)}</div>
        <ObservedHistory daily={daily} history={counts?.history} chartType={chartType} />
      </>}
    </CardContent>
  </Card>;
}

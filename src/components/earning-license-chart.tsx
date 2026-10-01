import { useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { Button } from "./ui/button";
import { ChartEmpty, ChartLegend, ChartStat, type ChartConfig } from "./ui/chart";
import { DataTable } from "./data-table";
import { SeriesChart, countDomain, microsDomain, type SeriesChartPoint, type SeriesChartType } from "./series-chart";
import { formatBarValueUsd, formatDate, formatRewardsUsd as formatRewards, formatTimestampUtc, utcDay } from "../lib/reward-format";
import { DAY_MS } from "../lib/earnings-series";
import { buildEarningLicenseWindows, buildObservedEarningLicenseHistory, observedHistoryWindow, type DailyRewardRecord, type EarningLicenseHistoryWindow, type EarningLicenseSnapshot, type EarningLicenseWindowCounts, type EarningWindowKey, type RewardWindowSummary } from "../lib/earning-license-series";

type Metric = "rewards" | "licenses";

const METRIC_LABEL: Record<Metric, string> = { rewards: "Rewards (USD)", licenses: "Earning licenses" };

function metricConfig(metric: Metric, licenseLabel = "Earning licenses"): ChartConfig {
  return { primary: { label: metric === "rewards" ? "Rewards (USD)" : licenseLabel, color: "var(--chart-1)" } };
}

function shortDay(date: string) {
  return new Date(date + "T00:00:00.000Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

function pointAriaLabel(label: string, rewardsMicros: bigint | null, licenseCount: number | null, licenseLabel: string) {
  return `${label}. Earned ${rewardsMicros === null ? "unavailable" : formatRewards(rewardsMicros)}. ${licenseCount === null ? "Earning license count unavailable" : `${licenseCount.toLocaleString()} ${licenseLabel}`}.`;
}

function tooltipItems(metric: Metric, rewardsMicros: bigint | null, licenseCount: number | null, licenseLabel: string) {
  const rewards = { key: "rewards", label: "Earned", value: rewardsMicros === null ? "Unavailable" : formatRewards(rewardsMicros), series: metric === "rewards" ? "primary" : undefined, color: metric === "rewards" ? undefined : "var(--chart-2)", indicator: "bar" as const, muted: metric !== "rewards" };
  const licenses = { key: "licenses", label: licenseLabel, value: licenseCount === null ? "Unavailable" : licenseCount.toLocaleString(), series: metric === "licenses" ? "primary" : undefined, color: metric === "licenses" ? undefined : "var(--chart-2)", indicator: "bar" as const, muted: metric !== "licenses" };
  return metric === "rewards" ? [rewards, licenses] : [licenses, rewards];
}

function WindowSelect({ value, onChange }: { value: EarningLicenseHistoryWindow; onChange: (value: EarningLicenseHistoryWindow) => void }) {
  return <label className="chart-control-label"><span>History window</span><select aria-label="Earning-license history window" className="ui-select" value={value} onChange={event => onChange(event.target.value as EarningLicenseHistoryWindow)}><option value="24H">24H</option><option value="7D">7D</option><option value="30D">30D</option></select></label>;
}

function ObservedHistory({ daily, history, chartType, metric: metricChoice }: { daily: DailyRewardRecord[] | null; history?: EarningLicenseSnapshot[] | null; chartType: SeriesChartType; metric: Metric }) {
  const [historyWindow, setHistoryWindow] = useState<EarningLicenseHistoryWindow>("7D");
  const allRows = buildObservedEarningLicenseHistory({ daily, history }, historyWindow);
  const licenseCountLabel = historyWindow === "24H" ? "24H earning licenses" : historyWindow === "30D" ? "30D earning licenses" : "7D earning licenses";
  if (!allRows.length) return <ChartEmpty className="mt-6">No completed NodeHub scan snapshots exist yet. Run a full earning-license scan to start a real history; NodeHub will not backfill or interpolate days.</ChartEmpty>;
  const windowed = observedHistoryWindow(allRows, historyWindow);
  const rows = windowed.points;
  const metric: Metric = metricChoice === "rewards" && rows.length > 0 && rows.every(row => row.rewardsMicros === null) ? "licenses" : metricChoice;
  const heading = <div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="text-sm font-semibold text-[var(--text-strong)]">Observed earning-license trend</h3><p className="panel-note mt-1">{rows.length ? `Each point is the latest complete fleet scan observed on that UTC date. The selected ${historyWindow} series uses the provider’s matching rolling window; rewards use the provider’s UTC-day record. Missing scan days remain gaps.` : `No completed scan snapshot falls inside the selected ${historyWindow} window. Run a full scan to record a real observation.`}</p></div><WindowSelect value={historyWindow} onChange={setHistoryWindow} /></div>;
  if (!rows.length) return <section aria-label="Observed earning-license history" className="mt-6 border-t border-[var(--border-soft)] pt-5">{heading}</section>;
  const first = utcDay(windowed.startDate!)!;
  const last = utcDay(windowed.endDate!)!;
  const slots = Math.round((last - first) / DAY_MS) + 1;
  const points: SeriesChartPoint[] = rows.map((row, index) => {
    const day = utcDay(row.date)!;
    return {
      key: row.date,
      slot: Math.round((day - first) / DAY_MS),
      value: metric === "rewards" ? row.rewardsMicros === null ? null : Number(row.rewardsMicros) : row.licenseCount,
      gapBefore: index > 0 && day - utcDay(rows[index - 1].date)! !== DAY_MS,
      label: pointAriaLabel(formatDate(row.date) + " (UTC)", row.rewardsMicros, row.licenseCount, licenseCountLabel),
      title: `${row.date}: ${row.rewardsMicros === null ? "Rewards unavailable" : formatRewards(row.rewardsMicros)} · ${row.licenseCount.toLocaleString()} ${licenseCountLabel}`,
      xLabel: shortDay(row.date),
      valueLabel: metric === "rewards" && row.rewardsMicros !== null ? formatBarValueUsd(row.rewardsMicros) : undefined,
      tooltip: { title: formatDate(row.date) + " (UTC)", items: tooltipItems(metric, row.rewardsMicros, row.licenseCount, licenseCountLabel), footer: `Scan observed ${formatTimestampUtc(row.observedAt)} UTC` },
    };
  });
  const config = metricConfig(metric, licenseCountLabel);
  return <section aria-label="Observed earning-license history" className="mt-6 border-t border-[var(--border-soft)] pt-5">
    {heading}
    <ChartLegend className="mt-4 mb-3" config={config} label="Observed trend legend" items={[{ key: "primary", label: metric === "rewards" ? "Rewards (USD)" : licenseCountLabel, indicator: chartType === "bar" ? "bar" : "line", series: "primary" }]} />
    <SeriesChart config={config} ariaLabel={`Observed ${metric === "rewards" ? "rewards" : licenseCountLabel} by ${chartType} chart`} points={points} slots={slots} type={chartType} domain={metric === "rewards" ? microsDomain(rows.map(row => row.rewardsMicros)) : countDomain(rows.map(row => row.licenseCount))} focusMode="points" height={220} />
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
  const [chartType, setChartType] = useState<SeriesChartType>("bar");
  const [windowKey, setWindowKey] = useState<EarningWindowKey | "ALL">("ALL");
  // Rewards and license counts are different units, so the chart shows one
  // at a time on its own axis; the other stays in the tooltip and the stats.
  const [metricChoice, setMetric] = useState<Metric>("rewards");
  const rows = buildEarningLicenseWindows({ daily, rewardWindows, counts });
  const chartRows = windowKey === "ALL" ? rows : rows.filter(row => row.key === windowKey);
  const rewardsAvailable = chartRows.some(row => row.rewardsMicros !== null);
  const licensesAvailable = chartRows.some(row => row.licenseCount !== null);
  // A metric with no returned value is never drawn as an empty axis.
  const metric: Metric = metricChoice === "rewards" && !rewardsAvailable && licensesAvailable ? "licenses" : metricChoice === "licenses" && !licensesAvailable ? "rewards" : metricChoice;
  const metricAvailable: Record<Metric, boolean> = { rewards: rewardsAvailable, licenses: licensesAvailable };
  const canPlot = chartRows.some(row => row.rewardsMicros !== null || row.licenseCount !== null);
  const points: SeriesChartPoint[] = chartRows.map((row, index) => ({
    key: row.key,
    slot: index,
    value: metric === "rewards" ? row.rewardsMicros === null ? null : Number(row.rewardsMicros) : row.licenseCount,
    label: pointAriaLabel(row.label, row.rewardsMicros, row.licenseCount, "earning licenses"),
    title: `${row.label}: ${row.rewardsMicros === null ? "Rewards unavailable" : formatRewards(row.rewardsMicros)} · ${row.licenseCount === null ? "License count unavailable" : `${row.licenseCount.toLocaleString()} licenses`}`,
    xLabel: row.label,
    valueLabel: metric === "rewards" && row.rewardsMicros !== null ? formatBarValueUsd(row.rewardsMicros) : undefined,
    tooltip: { title: row.label, items: tooltipItems(metric, row.rewardsMicros, row.licenseCount, "Earning licenses") },
  }));
  const config = metricConfig(metric);

  return <Card className="chart-panel mt-5">
    <CardHeader className="gap-3"><div className="chart-toolbar"><div><CardTitle>Earnings &amp; earning licenses</CardTitle><p className="panel-note mt-1">Compare reward value with unique licenses that earned in each provider window.</p></div><div className="chart-controls">
      <div role="group" aria-label="Chart metric" className="chart-periods">{(["rewards", "licenses"] as const).map(value => <Button key={value} variant="ghost" size="sm" aria-pressed={metric === value} disabled={Boolean(counts) && !metricAvailable[value]} title={Boolean(counts) && !metricAvailable[value] ? `${METRIC_LABEL[value]} not returned for these windows` : undefined} onClick={() => setMetric(value)}>{METRIC_LABEL[value]}</Button>)}</div>
      <label className="chart-control-label">Window<select aria-label="Earning-license chart window" value={windowKey} onChange={event => setWindowKey(event.target.value as EarningWindowKey | "ALL")} className="ui-select"><option value="ALL">All windows</option><option value="24H">24H</option><option value="7D">7D</option><option value="30D">30D</option></select></label>
      <label className="chart-control-label">Chart<select aria-label="Earning-license chart type" value={chartType} onChange={event => setChartType(event.target.value as SeriesChartType)} className="ui-select"><option value="bar">Bar</option><option value="line">Line</option><option value="area">Area</option></select></label>
    </div></div></CardHeader>
    <CardContent>
      <p className="panel-note mb-4">Rewards are USD from returned account records. License counts are unique licenses with positive net rewards after a complete fleet scan. The 24H count is rolling; the reward value uses Unetwork’s UTC-day field.</p>
      {!counts ? <ChartEmpty>Run the complete earning-license scan above to populate this comparison. Until both sources are available, NodeHub does not draw a guessed license trend.</ChartEmpty> : !canPlot ? <ChartEmpty>The account returned no plottable reward records for these windows. License counts remain available above.</ChartEmpty> : <>
        {dailyUnavailable && <p role="status" className="state-callout mb-3 p-3 text-xs leading-5">Daily reward history is unavailable for some windows. Missing reward values are shown as —; the license counts remain from the completed fleet scan.</p>}
        <div className="chart-window-stats">{rows.map(row => <ChartStat key={row.key} label={row.label} value={row.rewardsMicros === null ? "—" : formatRewards(row.rewardsMicros)} detail={row.licenseCount === null ? "License count unavailable" : `${row.licenseCount.toLocaleString()} earning licenses`} />)}</div>
        <ChartLegend className="mb-3" config={config} items={[{ key: "primary", label: METRIC_LABEL[metric], indicator: chartType === "bar" ? "bar" : "line", series: "primary" }]} />
        <SeriesChart config={config} ariaLabel={`${METRIC_LABEL[metric]} by ${chartType} chart for ${windowKey === "ALL" ? "24H, 7D and 30D" : windowKey}`} points={points} slots={Math.max(1, points.length)} type={chartType} domain={metric === "rewards" ? microsDomain(chartRows.map(row => row.rewardsMicros)) : countDomain(chartRows.map(row => row.licenseCount))} focusMode="points" height={220} maxBarWidth={56} />
        <ObservedHistory daily={daily} history={counts?.history} chartType={chartType} metric={metric} />
      </>}
    </CardContent>
  </Card>;
}

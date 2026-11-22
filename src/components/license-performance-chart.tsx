import { useState } from "react";
import { formatBarValueUsd, formatRewardsUsd as formatRewards, formatDate, parseMicros, utcDay } from "../lib/reward-format";
import { formatUptime } from "../lib/uptime-format";
import type { LicenseHistoryData } from "../lib/bff-client";
import { DAY_MS } from "../lib/earnings-series";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { ChartEmpty, ChartHeadline, ChartLegend, ChartStat, type ChartConfig } from "./ui/chart";
import { PERCENT_DOMAIN, SeriesChart, microsDomain, type SeriesChartPoint, type SeriesChartType } from "./series-chart";

function dayLabel(date: string) {
  return new Date(date + "T00:00:00.000Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

function buildRows(data: LicenseHistoryData) {
  const start = utcDay(data.startDate);
  const end = utcDay(data.endDate);
  if (start === null || end === null || start > end) return { rows: [], slots: 1 };
  const rows = data.daily.flatMap(row => {
    const day = utcDay(row.date);
    if (day === null || day < start || day > end) return [];
    const uptime = typeof row.uptime === "number" && Number.isFinite(row.uptime) && row.uptime >= 0 && row.uptime <= 1 ? row.uptime : null;
    return [{ date: row.date, day, reward: parseMicros(row.amountMicros), uptime, allocationCount: row.allocationCount }];
  }).sort((a, b) => a.day - b.day);
  return { rows, slots: Math.round((end - start) / DAY_MS) + 1, start };
}

export function LicensePerformanceChart({ data, widget, rewardLabel = "Rewards", fold = false }: { data: LicenseHistoryData; rewardLabel?: string; /** Trends: collapse the chart behind a disclosure. Ignored for dashboard widgets. */ fold?: boolean; widget?: { title: string; display: "bar" | "line" | "area" } }) {
  const [internalChartType, setChartType] = useState<SeriesChartType>("bar");
  const chartType = widget?.display ?? internalChartType;
  const { rows, slots, start } = buildRows(data);
  const plotted = rows.some(row => row.reward !== null || row.uptime !== null);
  const config: ChartConfig = {
    primary: { label: `${rewardLabel} (USD)`, color: "var(--chart-1)" },
    secondary: { label: "Uptime", color: "var(--chart-2)" },
  };
  const points: SeriesChartPoint[] = rows.map((row, index) => {
    const summary = `${row.date} · ${rewardLabel}: ${row.reward === null ? "Unavailable" : formatRewards(row.reward)} · ${row.uptime === null ? "Uptime unavailable" : formatUptime(row.uptime)} · ${row.allocationCount.toLocaleString()} allocations`;
    return {
      key: row.date,
      slot: Math.round((row.day - start!) / DAY_MS),
      value: row.reward === null ? null : Number(row.reward),
      secondary: row.uptime,
      gapBefore: index > 0 && row.day - rows[index - 1].day !== DAY_MS,
      label: summary,
      title: summary,
      xLabel: dayLabel(row.date),
      valueLabel: row.reward === null ? undefined : formatBarValueUsd(row.reward),
      tooltip: {
        title: formatDate(row.date) + " (UTC)",
        items: [
          { key: "reward", label: rewardLabel, value: row.reward === null ? "Unavailable" : formatRewards(row.reward), series: "primary", indicator: chartType === "bar" ? "bar" : "line" },
          { key: "uptime", label: "Uptime", value: row.uptime === null ? "Not reported" : formatUptime(row.uptime), series: "secondary", indicator: "line" },
          { key: "allocations", label: "Allocations", value: row.allocationCount.toLocaleString(), indicator: "dot", color: "var(--chart-tick)", muted: true },
        ],
      },
    };
  });
  const rewards = rows.map(row => row.reward);
  const total = rows.length && rewards.every(value => value !== null) ? rewards.reduce((sum: bigint, value) => sum + value!, 0n) : null;
  const uptimes = rows.flatMap(row => row.uptime === null ? [] : [row.uptime]);
  const averageUptime = uptimes.length ? uptimes.reduce((sum, value) => sum + value, 0) / uptimes.length : null;

  const summary = !plotted ? <ChartEmpty>No reward or uptime records returned for this period.</ChartEmpty> : <>
    <div className="chart-summary">
      <div className="chart-summary-stats">
        <ChartHeadline label={`${rewardLabel} · ${data.days} days`} value={formatRewards(total)} />
        <ChartStat label="Avg uptime" value={averageUptime === null ? "—" : formatUptime(averageUptime)} />
      </div>
      <ChartLegend config={config} label="License performance chart legend" items={[
        { key: "reward", label: `${rewardLabel} (USD)`, indicator: chartType === "bar" ? "bar" : "line", series: "primary" },
        { key: "uptime", label: "Uptime", indicator: "line", series: "secondary" },
      ]} />
    </div>
    <SeriesChart config={config} ariaLabel={`Daily license uptime and ${rewardLabel.toLowerCase()} ${chartType} chart for the last ${data.days} days`} points={points} slots={slots} type={chartType} domain={microsDomain(rewards)} secondaryDomain={PERCENT_DOMAIN} />
    <p className="chart-footnote">{rewardLabel} use the left USD axis, uptime the right percentage axis. Gaps are days with no report.</p>
  </>;
  if (!widget && fold) return <details className="trends-disclosure trends-fold" aria-label="Reward and uptime correlation">
    <summary>Reward &amp; uptime correlation<span className="trends-fold-note">Last {data.days} days</span></summary>
    <div className="trends-block">
      <label className="trends-field">Chart<select aria-label="License performance chart type" value={chartType} onChange={event => setChartType(event.target.value as SeriesChartType)} className="ui-select"><option value="bar">Bar</option><option value="line">Line</option><option value="area">Area</option></select></label>
      {summary}
    </div>
  </details>;
  if (!widget) return <section className="trends-block">
    <header className="trends-block-head"><div><h3>Reward &amp; uptime correlation</h3><p className="panel-note">Daily rewards and uptime for the selected window.</p></div><label className="trends-field">Chart<select aria-label="License performance chart type" value={chartType} onChange={event => setChartType(event.target.value as SeriesChartType)} className="ui-select"><option value="bar">Bar</option><option value="line">Line</option><option value="area">Area</option></select></label></header>
    {summary}
  </section>;
  return <Card className="chart-panel">
    <CardHeader className="gap-3"><div className="chart-toolbar"><div><CardTitle>{widget.title}</CardTitle><p className="panel-note mt-1">Daily license performance across the selected UTC window.</p></div></div></CardHeader>
    <CardContent>{summary}</CardContent>
  </Card>;
}

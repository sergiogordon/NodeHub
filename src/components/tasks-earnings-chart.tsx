import { useState } from "react";
import { ChartContainer, ChartCursorBand, ChartEmpty, ChartLegend, ChartSkeleton, ChartSurface, ChartTooltip, type ChartConfig } from "./ui/chart";
import { formatRewards, formatRewardsUsd } from "../lib/reward-format";
import type { TaskReportBucket } from "../lib/bff-client";

const STACK_COLORS: Record<string, string> = {
  __telemetry__: "var(--chart-1)",
  cli_task: "color-mix(in srgb, var(--chart-1) 42%, #8eb7ff)",
  __other__: "color-mix(in srgb, var(--text-strong) 32%, var(--surface))",
};

function stackColor(key: string, index: number) {
  return STACK_COLORS[key] ?? `color-mix(in srgb, var(--chart-1) ${70 - index * 12}%, var(--text-strong))`;
}

function money(micros: string) {
  return `${formatRewardsUsd(micros)} · ${formatRewards(micros)}`;
}

export function TasksEarningsChart({ series, note, loading }: { series: TaskReportBucket[] | null; note?: string; loading: boolean }) {
  const [active, setActive] = useState<number | null>(null);
  if (loading || !series) return <ChartSkeleton label="Loading task earnings" height={200} />;
  const rank = (key: string) => key === "cli_task" ? 0 : key === "__other__" ? 1 : key === "__telemetry__" ? 2 : 3;
  const keys = [...new Set(series.flatMap(bucket => bucket.stacks.map(stack => stack.key)))].sort((left, right) => rank(left) - rank(right));
  const config: ChartConfig = Object.fromEntries(keys.map((key, index) => {
    const label = series.flatMap(bucket => bucket.stacks).find(stack => stack.key === key)?.label ?? key;
    return [key, { label, color: stackColor(key, index) }];
  }));
  if (!series.length || series.every(bucket => bucket.stacks.length === 0)) {
    return <ChartEmpty>No task earnings in this Central Time window.</ChartEmpty>;
  }
  const totals = series.map(bucket => bucket.stacks.reduce((sum, stack) => sum + Number(stack.micros), 0));
  const max = Math.max(...totals, 1);
  const hover = active === null ? null : series[active];
  return <figure className="tasks-chart">
    <ChartContainer config={config} height={200} margin={{ top: 8, right: 8, bottom: 28, left: 4 }} aria-label="Task earnings over time">
      {frame => {
        const plotWidth = Math.max(1, frame.right - frame.left);
        const plotHeight = Math.max(1, frame.bottom - frame.top);
        const slot = plotWidth / series.length;
        const barWidth = Math.max(2, Math.min(18, slot * 0.62));
        return <>
          <ChartSurface frame={frame} role="img" aria-label={note ?? "Stacked task earnings"}>
            {series.map((bucket, index) => {
              const x = frame.left + slot * index + (slot - barWidth) / 2;
              let cursor = frame.bottom;
              return <g key={bucket.key}>
                {bucket.stacks.map(stack => {
                  const height = (Number(stack.micros) / max) * plotHeight;
                  cursor -= height;
                  return <rect key={stack.key} x={x} y={cursor} width={barWidth} height={Math.max(height, 0)} fill={stackColor(stack.key, keys.indexOf(stack.key))} rx={1} />;
                })}
                <rect
                  x={frame.left + slot * index}
                  y={frame.top}
                  width={slot}
                  height={plotHeight}
                  fill="transparent"
                  tabIndex={0}
                  role="button"
                  aria-label={`${bucket.label}: ${bucket.stacks.map(stack => `${stack.label} ${money(stack.micros)}`).join(", ") || "no earnings"}`}
                  onPointerEnter={() => setActive(index)}
                  onFocus={() => setActive(index)}
                  onBlur={() => setActive(current => current === index ? null : current)}
                  onPointerLeave={() => setActive(current => current === index ? null : current)}
                />
              </g>;
            })}
            {series.map((bucket, index) => {
              const maxLabels = frame.width < 560 ? 3 : 6;
              const step = Math.max(1, Math.ceil(series.length / maxLabels));
              if (index % step !== 0) return null;
              const x = frame.left + slot * index + slot / 2;
              const text = frame.width < 560 ? bucket.label.replace(/^Week of /, "") : bucket.label;
              return <text key={bucket.key} x={x} y={frame.height - 8} textAnchor="middle" className="chart-tick">{text}</text>;
            })}
          </ChartSurface>
          {hover && active !== null && <ChartCursorBand frame={frame} x={frame.left + slot * active} width={slot} />}
          {hover && active !== null && <ChartTooltip
            frame={frame}
            x={frame.left + slot * active + slot / 2}
            title={hover.label}
            items={hover.stacks.map(stack => ({ key: stack.key, label: stack.label, value: money(stack.micros), indicator: "bar", color: stackColor(stack.key, keys.indexOf(stack.key)) }))}
          />}
        </>;
      }}
    </ChartContainer>
    <ChartLegend items={keys.map(key => ({ key, label: config[key].label, indicator: "bar", color: config[key].color }))} label="Task earnings legend" />
    {note && <p className="tasks-chart-note">{note}</p>}
  </figure>;
}

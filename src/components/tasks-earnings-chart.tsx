import { useState } from "react";
import { ChartBaseline, ChartContainer, ChartCursorBand, ChartEmpty, ChartGrid, ChartLegend, ChartSkeleton, ChartSurface, ChartTooltip, ChartYAxis, axisWidth, type ChartConfig } from "./ui/chart";
import { formatCompactRewardsUsd, formatRewards, formatRewardsUsd } from "../lib/reward-format";
import type { TaskReportBucket } from "../lib/bff-client";
import { niceMicrosTicks } from "../lib/chart-scale";

// Distinct hues first, so a swatch can be matched to its segment at a glance.
// Stack order (bottom first) matches legend order, which is the fallback cue.
const STACK_PALETTE = [
  "var(--chart-1)",
  "var(--chart-pending)",
  "color-mix(in srgb, var(--text-strong) 62%, var(--surface))",
  "color-mix(in srgb, var(--chart-1) 38%, var(--surface))",
  "color-mix(in srgb, var(--chart-pending) 40%, var(--surface))",
];

function stackColor(index: number) {
  return STACK_PALETTE[index % STACK_PALETTE.length];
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
    return [key, { label, color: stackColor(index) }];
  }));
  if (!series.length || series.every(bucket => bucket.stacks.length === 0)) {
    return <ChartEmpty>No task earnings in this Central Time window.</ChartEmpty>;
  }
  const totals = series.map(bucket => bucket.stacks.reduce((sum, stack) => sum + Number(stack.micros), 0));
  const nice = niceMicrosTicks(0n, BigInt(Math.round(Math.max(...totals, 0))));
  const max = Number(nice.max) || 1;
  const tickLabels = nice.ticks.map(tick => ({ value: Number(tick), label: formatCompactRewardsUsd(tick) }));
  const left = axisWidth(tickLabels.map(tick => tick.label)) + 4;
  const order = (stacks: TaskReportBucket["stacks"]) => [...stacks].sort((a, b) => keys.indexOf(a.key) - keys.indexOf(b.key));
  const hover = active === null ? null : series[active];
  return <figure className="tasks-chart">
    <ChartContainer config={config} height={200} margin={{ top: 10, right: 8, bottom: 28, left }} aria-label="Task earnings over time">
      {frame => {
        const plotWidth = Math.max(1, frame.right - frame.left);
        const plotHeight = Math.max(1, frame.bottom - frame.top);
        const slot = plotWidth / series.length;
        const barWidth = Math.max(2, Math.min(18, slot * 0.62));
        const y = (value: number) => frame.bottom - (value / max) * plotHeight;
        return <>
          <ChartSurface frame={frame} role="group" aria-label={note ? `Task earnings over time. ${note}` : "Task earnings over time"}>
            <ChartGrid frame={frame} ys={tickLabels.filter(tick => tick.value > 0).map(tick => y(tick.value))} />
            <ChartBaseline frame={frame} y={frame.bottom} />
            <ChartYAxis frame={frame} ticks={tickLabels.map(tick => ({ y: y(tick.value), label: tick.label }))} />
            {series.map((bucket, index) => {
              const x = frame.left + slot * index + (slot - barWidth) / 2;
              let cursor = frame.bottom;
              return <g key={bucket.key}>
                {order(bucket.stacks).map(stack => {
                  const height = (Number(stack.micros) / max) * plotHeight;
                  cursor -= height;
                  return <rect key={stack.key} x={x} y={cursor} width={barWidth} height={Math.max(height, 0)} fill={stackColor(keys.indexOf(stack.key))} stroke="var(--surface)" strokeWidth={1} />;
                })}
                <rect
                  x={frame.left + slot * index}
                  y={frame.top}
                  width={slot}
                  height={plotHeight}
                  fill="transparent"
                  tabIndex={0}
                  role="img"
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
            items={order(hover.stacks).reverse().map(stack => ({ key: stack.key, label: stack.label, value: money(stack.micros), indicator: "bar", color: stackColor(keys.indexOf(stack.key)) }))}
          />}
        </>;
      }}
    </ChartContainer>
    <ChartLegend items={keys.map(key => ({ key, label: config[key].label, indicator: "bar", color: config[key].color }))} label="Task earnings legend" />
    {note && <p className="tasks-chart-note">{note}</p>}
  </figure>;
}

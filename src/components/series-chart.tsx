import { useId, useState, type PointerEvent } from "react";
import { ChartActiveDot, ChartBaseline, ChartLiveBar, ChartValueLabel, VALUE_LABEL_HEADROOM, VALUE_LABEL_LINE_HEADROOM, valueLabelY, ChartContainer, ChartCursor, ChartCursorBand, ChartGradient, ChartGrid, ChartSurface, ChartTooltip, ChartXAxis, ChartYAxis, axisWidth, responsiveChartHeight, seriesColor, useChartNavigation, type ChartConfig, type ChartFrame, type ChartTooltipItem } from "./ui/chart";
import { barPath, labelIndices, placeValueLabels, niceCountTicks, niceMicrosTicks, smoothAreaPath, smoothLinePath } from "../lib/chart-scale";
import { formatCompactRewardsUsd } from "../lib/reward-format";

export type SeriesChartType = "bar" | "line" | "area";

export type SeriesChartPoint = {
  key: string;
  /** Position on the x axis: a category index or a day offset from the first day. */
  slot: number;
  value: number | null;
  secondary?: number | null;
  /** Breaks both lines before this point, so an unreported day stays a gap. */
  gapBefore?: boolean;
  partial?: boolean;
  /** Accessible name for the point; also announced while navigating. */
  label: string;
  /** Native SVG title text, kept for browser tooltips and assistive tooling. */
  title?: string;
  xLabel: string;
  /** Compact value drawn above the bar in bar mode; lines never get point labels. */
  valueLabel?: string;
  tooltip: { title: string; items: ChartTooltipItem[]; footer?: string };
};

export type SeriesDomain = { min: number; max: number; ticks: Array<{ value: number; label: string }> };

/** Round USD ticks computed on exact micros; only the pixel scale becomes a float. */
export function microsDomain(values: Array<bigint | null>): SeriesDomain {
  let min = 0n, max = 0n;
  for (const value of values) if (value !== null) { if (value < min) min = value; if (value > max) max = value; }
  const nice = niceMicrosTicks(min, max);
  return { min: Number(nice.min), max: Number(nice.max), ticks: nice.ticks.map(tick => ({ value: Number(tick), label: formatCompactRewardsUsd(tick) })) };
}

export function countDomain(values: Array<number | null>): SeriesDomain {
  const nice = niceCountTicks(Math.max(0, ...values.filter((value): value is number => value !== null)));
  return { min: 0, max: nice.max, ticks: nice.ticks.map(tick => ({ value: tick, label: tick.toLocaleString() })) };
}

/** Uptime is a fixed 0–100% scale so two licenses always read the same way. */
export const PERCENT_DOMAIN: SeriesDomain = { min: 0, max: 1, ticks: [0, 0.5, 1].map(value => ({ value, label: `${value * 100}%` })) };

/**
 * One primary series (bars, line, or area) with an optional quiet secondary
 * line on its own right-hand scale. `points` focus mode exposes every point as
 * a tab stop for short series; `arrows` keeps one tab stop and steps with the
 * arrow keys for dense ones.
 */
export function SeriesChart({
  config,
  ariaLabel,
  points,
  slots,
  type,
  domain,
  secondaryDomain,
  focusMode = "arrows",
  height = 248,
  maxBarWidth = 30,
  xLabelSpacing = 64,
}: {
  config: ChartConfig;
  ariaLabel: string;
  points: SeriesChartPoint[];
  slots: number;
  type: SeriesChartType;
  domain: SeriesDomain;
  secondaryDomain?: SeriesDomain;
  focusMode?: "points" | "arrows";
  height?: number;
  maxBarWidth?: number;
  xLabelSpacing?: number;
}) {
  const gradientId = useId().replace(/:/g, "");
  const [hovered, setHovered] = useState<string | null>(null);
  const navigation = useChartNavigation(points.length);
  const activeKey = focusMode === "arrows" ? navigation.active === null ? null : points[navigation.active]?.key ?? null : hovered;
  const active = points.find(point => point.key === activeKey) ?? null;
  const hasSecondary = Boolean(secondaryDomain) && points.some(point => point.secondary !== undefined && point.secondary !== null);
  const showValueLabels = type === "bar" && points.some(point => point.valueLabel !== undefined && point.value !== null);
  const margin = {
    top: showValueLabels ? VALUE_LABEL_HEADROOM + (hasSecondary ? VALUE_LABEL_LINE_HEADROOM : 0) : undefined,
    left: axisWidth(domain.ticks.map(tick => tick.label)) + 8,
    right: hasSecondary ? axisWidth(secondaryDomain!.ticks.map(tick => tick.label)) + 8 : 8,
  };

  function render(frame: ChartFrame) {
    const span = Math.max(1, frame.right - frame.left);
    const band = span / Math.max(1, slots);
    const x = (slot: number) => frame.left + (slot + 0.5) * band;
    const scale = (value: number, d: SeriesDomain) => frame.bottom - ((value - d.min) / (d.max - d.min || 1)) * (frame.bottom - frame.top);
    const y = (value: number) => scale(value, domain);
    const y2 = (value: number) => scale(value, secondaryDomain!);
    const zeroY = y(Math.max(domain.min, Math.min(domain.max, 0)));
    const xs = points.map(point => x(point.slot));
    const line = (value: (point: SeriesChartPoint) => number | null, map: (value: number) => number) => {
      const out: Array<{ x: number; y: number } | null> = [];
      points.forEach((point, index) => {
        if (point.gapBefore) out.push(null);
        const v = value(point);
        out.push(v === null || v === undefined ? null : { x: xs[index], y: map(v) });
      });
      return out;
    };
    const primaryLine = line(point => point.value, y);
    const secondaryLine = hasSecondary ? line(point => point.secondary ?? null, y2) : [];
    const barWidth = Math.max(2, Math.min(band * 0.58, maxBarWidth));
    const activeIndex = active ? points.indexOf(active) : -1;
    const activeX = activeIndex >= 0 ? xs[activeIndex] : null;
    const xTicks = labelIndices(points.length, span, xLabelSpacing).map(index => ({ x: xs[index], label: points[index].xLabel }));
    const interactive = focusMode === "points";
    const valueLabels = showValueLabels ? points.flatMap((point, index) => {
      if (point.value === null || point.valueLabel === undefined) return [];
      const top = y(point.value);
      const negative = top > zeroY;
      return [{ key: point.key, x: xs[index], text: point.valueLabel, value: point.value, partial: point.partial, negative, y: valueLabelY(Math.min(top, zeroY), Math.abs(zeroY - top), negative) }];
    }) : [];
    const placedLabels = placeValueLabels(valueLabels, active ? valueLabels.findIndex(label => label.key === active.key) : null, {
      bounds: { minX: 2, maxX: Math.max(3, frame.width - 2), minY: 2, maxY: Math.max(3, frame.height - 2) },
      line: hasSecondary ? secondaryLine : undefined,
    });
    return <>
      <ChartSurface frame={frame} role={interactive ? "group" : "img"} aria-label={ariaLabel} {...(interactive ? {} : { onPointerMove: (event: PointerEvent<SVGSVGElement>) => navigation.pointerMove(event, xs), onPointerLeave: navigation.pointerLeave })}>
        <defs>
          <ChartGradient id={`${gradientId}-bar`} series="primary" from={0.95} to={0.6} />
          <ChartGradient id={`${gradientId}-area`} series="primary" from={0.28} to={0} />
        </defs>
        <ChartGrid frame={frame} ys={domain.ticks.map(tick => y(tick.value)).filter(tickY => Math.abs(tickY - zeroY) > 0.5)} />
        <ChartYAxis frame={frame} ticks={domain.ticks.map(tick => ({ y: y(tick.value), label: tick.label }))} />
        {hasSecondary && <ChartYAxis frame={frame} side="right" tone="secondary" ticks={secondaryDomain!.ticks.map(tick => ({ y: y2(tick.value), label: tick.label }))} />}
        {activeX !== null && type === "bar" && <ChartCursorBand frame={frame} x={activeX} width={Math.min(band, barWidth + 12)} />}
        <g className="chart-plot" data-active={active ? "true" : "false"}>
          {type === "bar" ? points.map((point, index) => {
            if (point.value === null) return null;
            const top = y(point.value);
            const negative = top > zeroY;
            const rectTop = Math.min(top, zeroY);
            const heightPx = Math.max(point.value === 0 ? 0 : 1, Math.abs(zeroY - top));
            const d = barPath(xs[index] - barWidth / 2, negative ? rectTop : Math.min(rectTop, zeroY - heightPx), barWidth, heightPx, negative);
            if (!point.partial) return <path key={point.key} className="chart-bar" data-active={point.key === activeKey ? "true" : "false"} d={d} fill={`url(#${gradientId}-bar)`} />;
            const barTop = negative ? rectTop : Math.min(rectTop, zeroY - heightPx);
            return <g key={point.key} className="chart-bar" data-active={point.key === activeKey ? "true" : "false"} data-partial="true">
              <path d={d} fill={`url(#${gradientId}-bar)`} />
              {!negative && <ChartLiveBar id={`${gradientId}-live-${point.key}`} d={d} x={xs[index] - barWidth / 2} top={barTop} width={barWidth} height={heightPx} series="primary" />}
              <path className="chart-bar-partial-outline" d={barPath(xs[index] - barWidth / 2 + 0.5, barTop + 0.5, barWidth - 1, Math.max(0, heightPx - 1), negative)} />
            </g>;
          }) : <>
            {type === "area" && <path d={smoothAreaPath(primaryLine, zeroY)} fill={`url(#${gradientId}-area)`} />}
            <path className="chart-series-line" d={smoothLinePath(primaryLine)} stroke={seriesColor("primary")} />
          </>}
          {hasSecondary && <path className="chart-series-line chart-series-line-secondary" d={smoothLinePath(secondaryLine)} stroke={seriesColor("secondary")} />}
        </g>
        <ChartBaseline frame={frame} y={zeroY} />
        {valueLabels.map((label, index) => placedLabels.shown.has(index) && <ChartValueLabel key={`value-${label.key}`} x={placedLabels.xs[index]} y={placedLabels.ys[index]} fontSize={placedLabels.fontSize} text={label.text} active={label.key === activeKey} partial={label.partial} />)}
        {activeX !== null && type !== "bar" && <ChartCursor frame={frame} x={activeX} />}
        {active && activeX !== null && type !== "bar" && active.value !== null && <ChartActiveDot x={activeX} y={y(active.value)} series="primary" />}
        {active && activeX !== null && hasSecondary && active.secondary != null && <ChartActiveDot x={activeX} y={y2(active.secondary)} series="secondary" />}
        <ChartXAxis frame={frame} ticks={xTicks} />
        {points.map((point, index) => {
          const left = Math.max(frame.left, xs[index] - band / 2);
          const width = Math.min(frame.right, xs[index] + band / 2) - left;
          const handlers = { onMouseEnter: () => setHovered(point.key), onMouseLeave: () => setHovered(null) };
          return interactive
            ? <rect key={`hit-${point.key}`} className="chart-hit-area" data-chart-hit={point.key} x={left} y={frame.top} width={Math.max(1, width)} height={Math.max(0, frame.bottom - frame.top)} tabIndex={0} role="img" aria-label={point.label} {...handlers} onFocus={() => setHovered(point.key)} onBlur={() => setHovered(null)}>{point.title && <title>{point.title}</title>}</rect>
            : point.title ? <rect key={`hit-${point.key}`} className="chart-hit-area" data-chart-hit={point.key} x={left} y={frame.top} width={Math.max(1, width)} height={Math.max(0, frame.bottom - frame.top)} aria-hidden="true"><title>{point.title}</title></rect> : null;
        })}
      </ChartSurface>
      {active && activeX !== null && <ChartTooltip frame={frame} x={activeX} title={active.tooltip.title} items={active.tooltip.items} footer={active.tooltip.footer} />}
    </>;
  }

  return <>
    <ChartContainer config={config} height={responsiveChartHeight(height)} margin={margin} {...(focusMode === "arrows" ? { ...navigation.wrapperProps, role: "group", "aria-label": `${ariaLabel}. Use the left and right arrow keys to read each point.` } : {})}>{render}</ChartContainer>
    {focusMode === "arrows" && <p className="sr-only" aria-live="polite">{navigation.focused && active ? active.label : ""}</p>}
  </>;
}

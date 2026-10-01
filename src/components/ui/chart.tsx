import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type HTMLAttributes, type KeyboardEvent, type PointerEvent, type ReactNode, type SVGProps } from "react";
import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import { cn } from "../../lib/utils";

/**
 * A series is declared once and every primitive reads its color from the
 * `--color-<key>` variable the container sets, so the accent token flows
 * through the plot, tooltip, and legend without a hardcoded hue.
 */
export type ChartConfig = Record<string, { label: string; color: string }>;
export type ChartIndicator = "bar" | "line" | "dashed" | "dot" | "partial";

/**
 * Pixel geometry for one measured chart. Series are computed in the shared
 * 30–180 layout band and mapped into the plot with `y`.
 */
export type ChartFrame = {
  width: number;
  height: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
  y: (layoutY: number) => number;
};

const LAYOUT_TOP = 30;
const LAYOUT_BOTTOM = 180;
const DEFAULT_WIDTH = 720;
const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

const ChartContext = createContext<{ config: ChartConfig } | null>(null);

export function useChart() {
  const context = useContext(ChartContext);
  if (!context) throw new Error("useChart must be used within a <ChartContainer />");
  return context;
}

export function seriesColor(key: string) {
  return `var(--color-${key})`;
}

/** Room for the longest tick label at the 11px tick size. */
export function axisWidth(labels: string[]) {
  const longest = labels.reduce((max, label) => Math.max(max, label.length), 0);
  return Math.ceil(longest * 6.4) + 10;
}

function useMeasuredWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(DEFAULT_WIDTH);
  useIsomorphicLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const update = () => {
      const next = Math.round(element.clientWidth);
      if (next > 0) setWidth(current => current === next ? current : next);
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { ref, width };
}

export function ChartContainer({
  config,
  height = 240,
  margin,
  className,
  style,
  children,
  ...props
}: Omit<HTMLAttributes<HTMLDivElement>, "children"> & {
  config: ChartConfig;
  /** A fixed height, or one derived from the measured width for narrow screens. */
  height?: number | ((width: number) => number);
  margin?: { left?: number; right?: number; top?: number; bottom?: number };
  children: (frame: ChartFrame) => ReactNode;
}) {
  const { ref, width } = useMeasuredWidth();
  const resolvedHeight = typeof height === "function" ? height(width) : height;
  const frame = useMemo<ChartFrame>(() => {
    const height = resolvedHeight;
    const top = margin?.top ?? 10;
    const bottom = height - (margin?.bottom ?? 28);
    return {
      width,
      height,
      left: margin?.left ?? 8,
      right: width - (margin?.right ?? 8),
      top,
      bottom,
      y: layoutY => top + ((layoutY - LAYOUT_TOP) / (LAYOUT_BOTTOM - LAYOUT_TOP)) * (bottom - top),
    };
  }, [resolvedHeight, margin?.bottom, margin?.left, margin?.right, margin?.top, width]);
  const colors = useMemo(() => Object.fromEntries(Object.entries(config).map(([key, item]) => [`--color-${key}`, item.color])), [config]);
  const contextValue = useMemo(() => ({ config }), [config]);
  return <ChartContext.Provider value={contextValue}>
    <div ref={ref} data-slot="chart" className={cn("chart-container", className)} style={{ ...colors, ...style } as CSSProperties} {...props}>
      {children(frame)}
    </div>
  </ChartContext.Provider>;
}

export function ChartSurface({ frame, className, children, ...props }: SVGProps<SVGSVGElement> & { frame: ChartFrame }) {
  return <svg className={cn("chart-surface", className)} viewBox={`0 0 ${frame.width} ${frame.height}`} width={frame.width} height={frame.height} {...props}>{children}</svg>;
}

export function ChartGrid({ frame, ys }: { frame: ChartFrame; ys: number[] }) {
  return <g className="chart-grid" aria-hidden="true">
    {ys.map(y => <line key={y} x1={frame.left} x2={frame.right} y1={y} y2={y} />)}
  </g>;
}

export function ChartBaseline({ frame, y }: { frame: ChartFrame; y: number }) {
  return <line className="chart-baseline" aria-hidden="true" x1={frame.left} x2={frame.right} y1={y} y2={y} />;
}

export function ChartYAxis({ frame, ticks, side = "left", tone = "default" }: { frame: ChartFrame; ticks: Array<{ y: number; label: string }>; side?: "left" | "right"; tone?: "default" | "secondary" }) {
  const x = side === "left" ? frame.left - 8 : frame.right + 8;
  return <g className={cn("chart-y-axis", tone === "secondary" && "chart-y-axis-secondary")}>
    {ticks.map(tick => <text key={`${tick.y}-${tick.label}`} className="chart-tick" x={x} y={tick.y} textAnchor={side === "left" ? "end" : "start"} dominantBaseline="middle">{tick.label}</text>)}
  </g>;
}

export function ChartXAxis({ frame, ticks }: { frame: ChartFrame; ticks: Array<{ x: number; label: string }> }) {
  return <g className="chart-x-axis">
    {ticks.map((tick, index) => {
      const anchor = ticks.length > 1 && tick.x - frame.left < 24 ? "start" : ticks.length > 1 && frame.right - tick.x < 24 ? "end" : "middle";
      return <text key={`${tick.x}-${index}`} className="chart-tick" x={tick.x} y={frame.bottom + 18} textAnchor={anchor}>{tick.label}</text>;
    })}
  </g>;
}

export function ChartCursor({ frame, x }: { frame: ChartFrame; x: number }) {
  return <line className="chart-cursor" aria-hidden="true" x1={x} x2={x} y1={frame.top} y2={frame.bottom} />;
}

export function ChartCursorBand({ frame, x, width }: { frame: ChartFrame; x: number; width: number }) {
  return <rect className="chart-cursor-band" aria-hidden="true" x={x - width / 2} y={frame.top} width={width} height={Math.max(0, frame.bottom - frame.top)} rx="4" />;
}

/** Shorter plots on phones keep the chart and its summary in one viewport. */
export function responsiveChartHeight(base: number) {
  return (width: number) => width < 480 ? Math.round(base * 0.8) : base;
}

/**
 * A bar's at-a-glance value. Decorative for assistive technology: the exact
 * amount is already in each point's accessible name and in the tooltip.
 */
export function ChartValueLabel({ x, y, text, active = false, partial = false, fontSize = 11 }: { x: number; y: number; text: string; active?: boolean; partial?: boolean; fontSize?: number }) {
  return <text className="chart-value-label" aria-hidden="true" data-active={active ? "true" : undefined} data-partial={partial ? "true" : undefined} x={x} y={y} textAnchor="middle" style={fontSize === 11 ? undefined : { fontSize }}>{text}</text>;
}

/**
 * "Still growing" treatment for the open day's bar: an accent glow that
 * breathes and a soft highlight rising inside the bar, both clipped to the
 * bar's own shape. Opacity and transform only, driven by CSS keyframes; the
 * whole overlay is removed under prefers-reduced-motion.
 */
export function ChartLiveBar({ id, d, x, top, width, height, series }: { id: string; d: string; x: number; top: number; width: number; height: number; series: string }) {
  if (width <= 0 || height <= 0) return null;
  const sweep = Math.min(height, Math.max(18, height * 0.35));
  return <g className="chart-live" aria-hidden="true">
    <defs>
      <clipPath id={`${id}-clip`}><path d={d} /></clipPath>
      <linearGradient id={`${id}-sweep`} x1="0" x2="0" y1="0" y2="1">
        <stop offset="0%" stopColor="var(--chart-live-highlight)" stopOpacity="0" />
        <stop offset="55%" stopColor="var(--chart-live-highlight)" stopOpacity="0.65" />
        <stop offset="100%" stopColor="var(--chart-live-highlight)" stopOpacity="0" />
      </linearGradient>
    </defs>
    <path className="chart-live-glow" d={d} fill={seriesColor(series)} />
    <g clipPath={`url(#${id}-clip)`}>
      <rect className="chart-live-sweep" x={x} y={top + height} width={width} height={sweep} fill={`url(#${id}-sweep)`} style={{ "--chart-live-rise": `${-(height + sweep)}px` } as CSSProperties} />
    </g>
  </g>;
}

/** Top room for value labels over the tallest bar. */
export const VALUE_LABEL_HEADROOM = 24;
/** Extra room so a label can lift clear of a secondary line without clipping. */
export const VALUE_LABEL_LINE_HEADROOM = 18;

/** Baseline for a value label: just above a positive bar, just below a negative one. */
export function valueLabelY(top: number, height: number, negative: boolean) {
  return negative ? top + height + 13 : top - 6;
}

export function ChartActiveDot({ x, y, series }: { x: number; y: number; series: string }) {
  return <circle className="chart-active-dot" aria-hidden="true" cx={x} cy={y} r="4" fill={seriesColor(series)} />;
}

/** Vertical fill that fades toward the baseline: subtle on bars, soft on areas. */
export function ChartGradient({ id, series, from = 0.95, to = 0.55 }: { id: string; series: string; from?: number; to?: number }) {
  return <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
    <stop offset="0%" stopColor={seriesColor(series)} stopOpacity={from} />
    <stop offset="100%" stopColor={seriesColor(series)} stopOpacity={to} />
  </linearGradient>;
}

export type ChartTooltipItem = { key: string; label: string; value: string; indicator?: ChartIndicator; series?: string; color?: string; muted?: boolean };

/**
 * The hover/focus readout. It is decorative for assistive technology: every
 * focusable point already carries the same values in its accessible name.
 */
export function ChartTooltip({ frame, x, title, items, footer }: { frame: ChartFrame; x: number; title: string; items: ChartTooltipItem[]; footer?: string }) {
  const width = Math.min(232, frame.width - 16);
  const flip = x + 14 + width > frame.width;
  const left = Math.max(4, flip ? x - 14 - width : x + 14);
  return <div className="chart-tooltip" aria-hidden="true" data-chart-tooltip="true" style={{ left, top: frame.top, width }}>
    <p className="chart-tooltip-title">{title}</p>
    <dl className="chart-tooltip-items">
      {items.map(item => <div key={item.key} className={cn("chart-tooltip-item", item.muted && "is-muted")}>
        <dt><ChartIndicatorMark indicator={item.indicator ?? "dot"} color={item.color ?? (item.series ? seriesColor(item.series) : "currentColor")} />{item.label}</dt>
        <dd>{item.value}</dd>
      </div>)}
    </dl>
    {footer && <p className="chart-tooltip-footer">{footer}</p>}
  </div>;
}

export function ChartIndicatorMark({ indicator, color, className }: { indicator: ChartIndicator; color: string; className?: string }) {
  return <i aria-hidden="true" className={cn("chart-indicator", `chart-indicator-${indicator}`, className)} style={{ "--indicator": color } as CSSProperties} />;
}

export type ChartLegendItem = { key: string; label: string; indicator: ChartIndicator; series?: string; color?: string; detail?: string; className?: string };

/** Pass the chart's config when the legend renders outside its ChartContainer. */
export function ChartLegend({ items, config, label = "Chart legend", className }: { items: ChartLegendItem[]; config?: ChartConfig; label?: string; className?: string }) {
  if (!items.length) return null;
  return <div role="group" aria-label={label} className={cn("chart-legend", className)}>
    {items.map(item => <span key={item.key} className="chart-legend-item">
      <ChartIndicatorMark indicator={item.indicator} color={item.color ?? (item.series ? config?.[item.series]?.color ?? seriesColor(item.series) : "currentColor")} className={item.className} />
      {item.detail ? `${item.label} ${item.detail}` : item.label}
    </span>)}
  </div>;
}

/** The figure a chart leads with, plus an optional honest period change. */
export function ChartHeadline({ label, value, change, detail }: { label: string; value: string; change?: { ratio: number; label: string } | null; detail?: string }) {
  const direction = change ? change.ratio > 0.0005 ? "up" : change.ratio < -0.0005 ? "down" : "flat" : null;
  return <div className="chart-headline">
    <p className="chart-headline-label">{label}</p>
    <p className="chart-headline-value">{value}</p>
    {(change || detail) && <p className="chart-headline-meta">
      {change && <span className="chart-change" data-direction={direction}>
        {direction === "up" ? <ArrowUpRight size={13} aria-hidden="true" /> : direction === "down" ? <ArrowDownRight size={13} aria-hidden="true" /> : null}
        {(change.ratio > 0 ? "+" : change.ratio < 0 ? "−" : "") + Math.abs(change.ratio * 100).toFixed(1) + "%"}
        <span className="chart-change-label">{change.label}</span>
      </span>}
      {detail && <span>{detail}</span>}
    </p>}
  </div>;
}

export function ChartStat({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return <div className="chart-stat"><p className="chart-stat-label">{label}</p><p className="chart-stat-value">{value}</p>{detail && <p className="chart-kpi-note">{detail}</p>}</div>;
}

/** Pass `label` to announce loading; omit it when a nearby status already does. */
export function ChartSkeleton({ label, height = 240, className }: { label?: string; height?: number; className?: string }) {
  return <div role={label ? "status" : undefined} aria-hidden={label ? undefined : true} className={cn("chart-skeleton", className)} style={{ height }}>
    {label && <span className="sr-only">{label}</span>}
    <div className="chart-skeleton-bars" aria-hidden="true">
      {[46, 62, 54, 70, 58, 76, 64, 82, 68, 74, 60, 88].map((size, index) => <i key={index} style={{ height: `${size}%` }} />)}
    </div>
  </div>;
}

export function ChartEmpty({ children, className, tone = "status" }: { children: ReactNode; className?: string; tone?: "status" | "alert" }) {
  return <p role={tone} className={cn("chart-empty", className)}>{children}</p>;
}

/**
 * Hover and arrow-key navigation for a chart whose plot is a single image.
 * The wrapper is the focus target, so the image name stays intact while each
 * step is announced through a polite live region.
 */
export function useChartNavigation(count: number) {
  const [active, setActive] = useState<number | null>(null);
  const [focused, setFocused] = useState(false);
  const clamp = useCallback((index: number) => Math.max(0, Math.min(count - 1, index)), [count]);
  const pointerMove = useCallback((event: PointerEvent<SVGSVGElement>, xs: number[]) => {
    if (!xs.length) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const scale = rect.width ? event.currentTarget.viewBox.baseVal.width / rect.width : 1;
    const x = (event.clientX - rect.left) * scale;
    let best = 0;
    for (let index = 1; index < xs.length; index++) if (Math.abs(xs[index] - x) < Math.abs(xs[best] - x)) best = index;
    setActive(best);
  }, []);
  const onKeyDown = useCallback((event: KeyboardEvent<HTMLElement>) => {
    if (!count) return;
    const keys: Record<string, (current: number | null) => number | null> = {
      ArrowRight: current => clamp((current ?? -1) + 1),
      ArrowLeft: current => clamp((current ?? count) - 1),
      Home: () => 0,
      End: () => count - 1,
      Escape: () => null,
    };
    const next = keys[event.key];
    if (!next) return;
    event.preventDefault();
    setActive(current => next(current));
  }, [clamp, count]);
  return {
    active: active !== null && active < count ? active : null,
    focused,
    pointerMove,
    pointerLeave: () => { if (!focused) setActive(null); },
    wrapperProps: {
      tabIndex: count ? 0 : undefined,
      onKeyDown,
      onFocus: () => setFocused(true),
      onBlur: () => { setFocused(false); setActive(null); },
    },
  };
}

// Lightweight, dependency-free chart primitives for the concept prototypes.
// They inherit color from `currentColor` and a few CSS vars, so each design
// variation can restyle them purely through its wrapper.

import { useId } from "react";

const W = 100;
const H = 100;

function scale(data: number[]) {
  const min = Math.min(...data);
  const max = Math.max(...data);
  const span = max - min || 1;
  const pad = span * 0.12;
  const lo = min - pad;
  const hi = max + pad;
  const range = hi - lo || 1;
  return data.map((v, i) => ({
    x: (i / (data.length - 1)) * W,
    y: H - ((v - lo) / range) * H,
  }));
}

function linePath(pts: { x: number; y: number }[]) {
  return pts
    .map((p, i) => (i === 0 ? `M${p.x.toFixed(2)},${p.y.toFixed(2)}` : `L${p.x.toFixed(2)},${p.y.toFixed(2)}`))
    .join(" ");
}

function smoothPath(pts: { x: number; y: number }[]) {
  if (pts.length < 2) return "";
  let d = `M${pts[0].x.toFixed(2)},${pts[0].y.toFixed(2)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i];
    const p1 = pts[i + 1];
    const cx = (p0.x + p1.x) / 2;
    d += ` C${cx.toFixed(2)},${p0.y.toFixed(2)} ${cx.toFixed(2)},${p1.y.toFixed(2)} ${p1.x.toFixed(2)},${p1.y.toFixed(2)}`;
  }
  return d;
}

export function AreaChart({
  data,
  className,
  smooth = true,
  fill = true,
  strokeWidth = 2,
}: {
  data: number[];
  className?: string;
  smooth?: boolean;
  fill?: boolean;
  strokeWidth?: number;
}) {
  const id = useId();
  const pts = scale(data);
  const line = smooth ? smoothPath(pts) : linePath(pts);
  const area = `${line} L${W},${H} L0,${H} Z`;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className={className} aria-hidden="true">
      <defs>
        <linearGradient id={`g-${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="currentColor" stopOpacity="0.32" />
          <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      {fill && <path d={area} fill={`url(#g-${id})`} stroke="none" />}
      <path
        d={line}
        fill="none"
        stroke="currentColor"
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

export function Sparkline({ data, className, strokeWidth = 1.75 }: { data: number[]; className?: string; strokeWidth?: number }) {
  const pts = scale(data);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className={className} aria-hidden="true">
      <path
        d={smoothPath(pts)}
        fill="none"
        stroke="currentColor"
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

export function BarChart({ data, className, gap = 2 }: { data: number[]; className?: string; gap?: number }) {
  const max = Math.max(...data) || 1;
  const bw = (W - gap * (data.length - 1)) / data.length;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className={className} aria-hidden="true">
      {data.map((v, i) => {
        const h = (v / max) * H;
        return <rect key={i} x={i * (bw + gap)} y={H - h} width={bw} height={h} rx={0.6} fill="currentColor" />;
      })}
    </svg>
  );
}

// Circular gauge for uptime-style 0..1 values.
export function Gauge({
  value,
  className,
  trackClassName,
  size = 120,
  stroke = 9,
}: {
  value: number;
  className?: string;
  trackClassName?: string;
  size?: number;
  stroke?: number;
}) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const dash = c * 0.75; // 270deg arc
  const filled = dash * value;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
      <g transform={`rotate(135 ${size / 2} ${size / 2})`}>
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          strokeWidth={stroke}
          strokeLinecap="round"
          className={trackClassName}
          strokeDasharray={`${dash} ${c}`}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="currentColor"
          strokeWidth={stroke}
          strokeLinecap="round"
          className={className}
          strokeDasharray={`${filled} ${c}`}
        />
      </g>
    </svg>
  );
}

// Simple radial "network" motif for the DePIN direction.
export function Constellation({ className, seed = 8 }: { className?: string; seed?: number }) {
  const nodes = Array.from({ length: seed }, (_, i) => {
    const a = (i / seed) * Math.PI * 2 + i * 0.6;
    const rad = 20 + ((i * 37) % 26);
    return { x: 50 + Math.cos(a) * rad, y: 50 + Math.sin(a) * rad, r: 1.4 + ((i * 13) % 5) * 0.4 };
  });
  return (
    <svg viewBox="0 0 100 100" className={className} aria-hidden="true">
      {nodes.map((n, i) => (
        <line key={`l-${i}`} x1="50" y1="50" x2={n.x} y2={n.y} stroke="currentColor" strokeOpacity="0.28" strokeWidth="0.5" />
      ))}
      {nodes.map((n, i) => (
        <line
          key={`c-${i}`}
          x1={n.x}
          y1={n.y}
          x2={nodes[(i + 1) % nodes.length].x}
          y2={nodes[(i + 1) % nodes.length].y}
          stroke="currentColor"
          strokeOpacity="0.16"
          strokeWidth="0.4"
        />
      ))}
      {nodes.map((n, i) => (
        <circle key={`n-${i}`} cx={n.x} cy={n.y} r={n.r} fill="currentColor" />
      ))}
      <circle cx="50" cy="50" r="3.4" fill="currentColor" />
      <circle cx="50" cy="50" r="6.5" fill="none" stroke="currentColor" strokeOpacity="0.5" strokeWidth="0.6" />
    </svg>
  );
}

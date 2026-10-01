// Explicit extensions keep this module loadable by Node's TypeScript support.
import { type ChartPoint } from "./chart-paths.ts";

/** Smallest axis step for USD micros: ticks never claim sub-cent precision. */
export const MIN_MICROS_STEP = 10000n;

function niceBigStep(target: bigint, minimum: bigint) {
  if (target <= minimum) return minimum;
  const magnitude = 10n ** BigInt(target.toString().length - 1);
  for (const factor of [10n, 20n, 25n, 50n, 100n]) {
    const step = magnitude * factor / 10n;
    if (step >= target && step * 10n === magnitude * factor) return step;
  }
  return magnitude * 10n;
}

/**
 * Round-number ticks on exact integer micros. The returned bounds always
 * contain every value and zero, so bars keep an honest baseline.
 */
export function niceMicrosTicks(min: bigint, max: bigint, divisions = 4) {
  const low = min < 0n ? min : 0n;
  const high = max > 0n ? max : 0n;
  const span = high - low;
  if (span === 0n) return { min: 0n, max: MIN_MICROS_STEP, ticks: [0n, MIN_MICROS_STEP] };
  const step = niceBigStep((span + BigInt(divisions) - 1n) / BigInt(divisions), MIN_MICROS_STEP);
  const niceMin = low < 0n ? -((-low + step - 1n) / step) * step : 0n;
  const niceMax = high > 0n ? ((high + step - 1n) / step) * step : 0n;
  const ticks: bigint[] = [];
  for (let value = niceMin; value <= niceMax; value += step) ticks.push(value);
  return { min: niceMin, max: niceMax, ticks };
}

/** Round-number integer ticks for counts. */
export function niceCountTicks(max: number, divisions = 4) {
  const high = Number.isFinite(max) && max > 0 ? Math.ceil(max) : 0;
  if (high === 0) return { max: 1, ticks: [0, 1] };
  const target = Math.max(1, Math.ceil(high / divisions));
  const magnitude = 10 ** Math.floor(Math.log10(target));
  const step = [1, 2, 2.5, 5, 10].map(factor => factor * magnitude).find(candidate => candidate >= target && Number.isInteger(candidate)) ?? magnitude * 10;
  const niceMax = Math.ceil(high / step) * step;
  const ticks: number[] = [];
  for (let value = 0; value <= niceMax; value += step) ticks.push(value);
  return { max: niceMax, ticks };
}

/** Evenly spaced label indices that fit the available width, always ending on the latest point. */
export function labelIndices(count: number, width: number, minSpacing = 64) {
  if (count <= 0) return [];
  if (count === 1) return [0];
  const fit = Math.max(2, Math.floor(width / minSpacing));
  if (count <= fit) return Array.from({ length: count }, (_, index) => index);
  const stride = Math.ceil((count - 1) / (fit - 1));
  const indices: number[] = [];
  for (let index = count - 1; index >= 0; index -= stride) indices.unshift(index);
  if (indices[0] !== 0 && indices[0] * (width / count) >= minSpacing) indices.unshift(0);
  return indices;
}

function monotoneSegment(points: ChartPoint[]) {
  if (points.length === 1) return `M${points[0].x},${points[0].y}h0.01`;
  if (points.length === 2) return `M${points[0].x},${points[0].y}L${points[1].x},${points[1].y}`;
  // Fritsch–Carlson tangents keep the curve from overshooting an observed
  // value, so a smooth line never implies a peak or dip that did not happen.
  const n = points.length;
  const slopes: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    const dx = points[i + 1].x - points[i].x;
    slopes.push(dx === 0 ? 0 : (points[i + 1].y - points[i].y) / dx);
  }
  const tangents = points.map((_, i) => {
    if (i === 0) return slopes[0];
    if (i === n - 1) return slopes[n - 2];
    const a = slopes[i - 1], b = slopes[i];
    return a * b <= 0 ? 0 : (2 * a * b) / (a + b);
  });
  let d = `M${points[0].x},${points[0].y}`;
  for (let i = 0; i < n - 1; i++) {
    const p0 = points[i], p1 = points[i + 1];
    const dx = (p1.x - p0.x) / 3;
    d += `C${p0.x + dx},${p0.y + tangents[i] * dx} ${p1.x - dx},${p1.y - tangents[i + 1] * dx} ${p1.x},${p1.y}`;
  }
  return d;
}

function segments(points: Array<ChartPoint | null>) {
  const groups: ChartPoint[][] = [];
  let current: ChartPoint[] = [];
  for (const point of points) {
    if (point === null) { if (current.length) groups.push(current); current = []; }
    else current.push(point);
  }
  if (current.length) groups.push(current);
  return groups;
}

/** Monotone curve per contiguous segment; a `null` entry is a gap that is never bridged. */
export function smoothLinePath(points: Array<ChartPoint | null>) {
  return segments(points).map(monotoneSegment).join(" ");
}

/** Filled monotone area per contiguous segment down to `baseline`. */
export function smoothAreaPath(points: Array<ChartPoint | null>, baseline: number) {
  return segments(points).filter(group => group.length > 1).map(group => {
    const curve = monotoneSegment(group).replace(/^M/, "L");
    return `M${group[0].x},${baseline} ${curve} L${group.at(-1)!.x},${baseline} Z`;
  }).join(" ");
}

/**
 * A bar rounded only on its value end: the top for a positive bar, the bottom
 * for a negative one. `top`/`height` are the SVG rect bounds.
 */
export function barPath(x: number, top: number, width: number, height: number, negative = false, radius = 4) {
  if (width <= 0 || height <= 0) return "";
  const r = Math.max(0, Math.min(radius, width / 2, height));
  const right = x + width, bottom = top + height;
  if (negative) return `M${x},${top}H${right}V${bottom - r}Q${right},${bottom} ${right - r},${bottom}H${x + r}Q${x},${bottom} ${x},${bottom - r}Z`;
  return `M${x},${bottom}V${top + r}Q${x},${top} ${x + r},${top}H${right - r}Q${right},${top} ${right},${top + r}V${bottom}Z`;
}

/** Maps a coordinate from the shared 0–770 layout space into a measured plot. */
export function remap(value: number, fromStart: number, fromEnd: number, toStart: number, toEnd: number) {
  if (fromEnd === fromStart) return (toStart + toEnd) / 2;
  return toStart + ((value - fromStart) / (fromEnd - fromStart)) * (toEnd - toStart);
}

/** Percentage change, or null when the base cannot support one. */
export function percentChange(current: bigint | number | null, previous: bigint | number | null) {
  if (current === null || previous === null) return null;
  const base = Number(previous);
  if (!Number.isFinite(base) || base <= 0) return null;
  const change = (Number(current) - base) / base;
  return Number.isFinite(change) ? change : null;
}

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

/** Measured advance of Geist tabular digits is ~0.61em; this errs wide. */
export function labelWidth(text: string, fontSize = 11) {
  return text.length * fontSize * 0.6 + 2;
}

export type ValueLabelItem = { x: number; y: number; text: string; value: number; negative?: boolean };

/**
 * Chooses which bar value labels to draw so none overlap or crowd.
 *
 * Every label shows at 11px when they all fit, or at 10px when that is what
 * makes them all fit. Otherwise labels thin at 11px with a wider gap: the
 * latest, the maximum, then every Nth bar counted back from the latest,
 * accepted greedily in that order. The latest and the maximum both stay when
 * thinning, even on neighbouring bars: the maximum lifts onto its own row.
 * The active bar is always labelled and displaces any neighbour it would
 * collide with. A positive label is lifted above every taller bar its text
 * spans, so it never sits on a neighbour.
 */
export function pickValueLabels(items: ValueLabelItem[], activeIndex: number | null = null) {
  const n = items.length;
  const shown = new Set<number>();
  const ys = items.map(item => item.y);
  if (!n) return { shown, fontSize: 11, ys };
  const fits = (fontSize: number, gap: number) => {
    for (let index = 1; index < n; index++) {
      if (Math.abs(items[index].x - items[index - 1].x) < (labelWidth(items[index].text, fontSize) + labelWidth(items[index - 1].text, fontSize)) / 2 + gap) return false;
    }
    return true;
  };
  const fontSize = fits(11, 6) ? 11 : fits(10, 4) ? 10 : 11;
  const thinning = !fits(fontSize, fontSize === 11 ? 6 : 4);
  const gap = thinning ? 12 : fontSize === 11 ? 6 : 4;
  const widths = items.map(item => labelWidth(item.text, fontSize));
  const overlaps = (a: number, b: number) => Math.abs(items[a].x - items[b].x) < (widths[a] + widths[b]) / 2 + gap;
  if (!thinning) {
    for (let index = 0; index < n; index++) shown.add(index);
  } else {
    let maxIndex = 0;
    for (let index = 1; index < n; index++) if (items[index].value > items[maxIndex].value) maxIndex = index;
    const slot = n > 1 ? Math.abs(items[n - 1].x - items[0].x) / (n - 1) : Infinity;
    const stride = Math.max(1, Math.ceil((Math.max(...widths) + gap) / slot));
    const order = [n - 1, maxIndex];
    for (let index = n - 1 - stride; index >= 0; index -= stride) order.push(index);
    for (const candidate of order) {
      if (!shown.has(candidate) && [...shown].every(existing => !overlaps(existing, candidate))) shown.add(candidate);
    }
    // The maximum can sit on the bar next to the latest. Keep it, on its own
    // row, instead of dropping the daily total.
    if (!shown.has(maxIndex)) shown.add(maxIndex);
  }
  if (activeIndex !== null && activeIndex >= 0 && activeIndex < n && !shown.has(activeIndex)) {
    for (const existing of [...shown]) if (overlaps(existing, activeIndex)) shown.delete(existing);
    shown.add(activeIndex);
  }
  for (const index of shown) {
    if (items[index].negative) continue;
    for (let other = 0; other < n; other++) {
      if (items[other].negative || Math.abs(items[other].x - items[index].x) >= widths[index] / 2 + 4) continue;
      ys[index] = Math.min(ys[index], items[other].y);
    }
  }
  separateLabelRows(shown, ys, fontSize, overlaps, n - 1);
  return { shown, fontSize, ys };
}

/** Vertical gap that keeps two 1-line labels from sharing ink. */
function labelRowGap(fontSize: number) {
  return fontSize + 3;
}

/**
 * When two shown labels still occupy the same horizontal slot, lift every
 * label except `anchor` onto a higher row. The anchor (the latest bar, or
 * the active bar) stays beside its own bar.
 */
function separateLabelRows(shown: Set<number>, ys: number[], fontSize: number, overlaps: (a: number, b: number) => boolean, anchor: number) {
  const box = labelRowGap(fontSize);
  for (let pass = 0; pass < shown.size; pass++) {
    let moved = false;
    for (const index of shown) {
      if (index === anchor) continue;
      for (const other of shown) {
        if (other === index || !overlaps(index, other) || Math.abs(ys[index] - ys[other]) >= box) continue;
        ys[index] = Math.min(ys[index], ys[other]) - box;
        moved = true;
      }
    }
    if (!moved) break;
  }
}

type PlotPoint = { x: number; y: number };

function lineGroups(points: Array<PlotPoint | null>) {
  const groups: PlotPoint[][] = [];
  let current: PlotPoint[] = [];
  for (const point of points) {
    if (point === null) {
      if (current.length) groups.push(current);
      current = [];
    } else current.push(point);
  }
  if (current.length) groups.push(current);
  return groups;
}

function segmentTangents(points: PlotPoint[]) {
  const slopes: number[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const dx = points[i + 1].x - points[i].x;
    slopes.push(dx === 0 ? 0 : (points[i + 1].y - points[i].y) / dx);
  }
  return points.map((_, i) => {
    if (i === 0) return slopes[0] ?? 0;
    if (i === points.length - 1) return slopes[points.length - 2] ?? 0;
    const a = slopes[i - 1], b = slopes[i];
    return a * b <= 0 ? 0 : (2 * a * b) / (a + b);
  });
}

/** Y extent of a gapped monotone line across `[x0, x1]`. Null when the line misses that span. */
export function lineYExtent(points: Array<PlotPoint | null>, x0: number, x1: number) {
  let min = Infinity;
  let max = -Infinity;
  let hit = false;
  const consider = (x: number, y: number) => {
    if (x < x0 || x > x1 || !Number.isFinite(y)) return;
    hit = true;
    min = Math.min(min, y);
    max = Math.max(max, y);
  };
  for (const group of lineGroups(points)) {
    if (group.length === 1) {
      consider(group[0].x, group[0].y);
      continue;
    }
    const tangents = segmentTangents(group);
    for (let i = 0; i < group.length - 1; i++) {
      const p0 = group[i];
      const p1 = group[i + 1];
      const left = Math.min(p0.x, p1.x);
      const right = Math.max(p0.x, p1.x);
      if (right < x0 || left > x1) continue;
      const dx = (p1.x - p0.x) / 3;
      const c0 = { x: p0.x + dx, y: p0.y + tangents[i] * dx };
      const c1 = { x: p1.x - dx, y: p1.y - tangents[i + 1] * dx };
      for (let step = 0; step <= 8; step++) {
        const t = step / 8;
        const mt = 1 - t;
        const x = mt * mt * mt * p0.x + 3 * mt * mt * t * c0.x + 3 * mt * t * t * c1.x + t * t * t * p1.x;
        const y = mt * mt * mt * p0.y + 3 * mt * mt * t * c0.y + 3 * mt * t * t * c1.y + t * t * t * p1.y;
        consider(x, y);
      }
    }
  }
  return hit ? { min, max } : null;
}

export type LabelBounds = { minX: number; maxX: number; minY: number; maxY: number };

function labelAscent(fontSize: number) {
  return fontSize * 0.82 + 2;
}

function labelDescent(fontSize: number) {
  return fontSize * 0.22 + 2;
}

/**
 * Final label geometry. Horizontal positions stay inside the chart so the
 * panel's overflow doesn't clip the latest total. Where a secondary line
 * crosses a label, the label moves off the line (above it when it is a
 * positive bar) instead of relying on the halo.
 */
export function placeValueLabels(items: ValueLabelItem[], activeIndex: number | null = null, options?: { bounds?: LabelBounds; line?: Array<PlotPoint | null> }) {
  const placed = pickValueLabels(items, activeIndex);
  const xs = items.map(item => item.x);
  const ys = placed.ys.slice();
  const { fontSize, shown } = placed;
  const bounds = options?.bounds;
  if (bounds) {
    for (const index of shown) {
      const half = labelWidth(items[index].text, fontSize) / 2;
      if (bounds.maxX - bounds.minX <= half * 2) xs[index] = (bounds.minX + bounds.maxX) / 2;
      else xs[index] = Math.min(bounds.maxX - half, Math.max(bounds.minX + half, xs[index]));
    }
    const overlaps = (a: number, b: number) => Math.abs(xs[a] - xs[b]) < (labelWidth(items[a].text, fontSize) + labelWidth(items[b].text, fontSize)) / 2 + 4;
    separateLabelRows(shown, ys, fontSize, overlaps, activeIndex !== null && activeIndex >= 0 && activeIndex < items.length ? activeIndex : items.length - 1);
  }
  const line = options?.line;
  if (line && line.length && bounds) {
    const ascent = labelAscent(fontSize);
    const descent = labelDescent(fontSize);
    const pad = 4;
    for (const index of shown) {
      const half = labelWidth(items[index].text, fontSize) / 2;
      const extent = lineYExtent(line, xs[index] - half, xs[index] + half);
      if (!extent) continue;
      const top = ys[index] - ascent;
      const bottom = ys[index] + descent;
      if (bottom < extent.min - pad || top > extent.max + pad) continue;
      const above = extent.min - pad - descent;
      const below = extent.max + pad + ascent;
      const fits = (y: number) => y - ascent >= bounds.minY && y + descent <= bounds.maxY;
      const preferUp = !items[index].negative;
      const first = preferUp ? above : below;
      const second = preferUp ? below : above;
      if (fits(first)) ys[index] = first;
      else if (fits(second)) ys[index] = second;
      else ys[index] = Math.min(bounds.maxY - descent, Math.max(bounds.minY + ascent, first));
    }
    const overlaps = (a: number, b: number) => Math.abs(xs[a] - xs[b]) < (labelWidth(items[a].text, fontSize) + labelWidth(items[b].text, fontSize)) / 2 + 4;
    separateLabelRows(shown, ys, fontSize, overlaps, activeIndex !== null && activeIndex >= 0 && activeIndex < items.length ? activeIndex : items.length - 1);
  }
  return { shown, fontSize, ys, xs };
}

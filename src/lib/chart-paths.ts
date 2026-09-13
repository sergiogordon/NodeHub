export type ChartPoint = { x: number; y: number };

function contiguous(points: Array<ChartPoint | null>) {
  const segments: ChartPoint[][] = [];
  let current: ChartPoint[] = [];
  for (const point of points) {
    if (point === null) {
      if (current.length) segments.push(current);
      current = [];
    } else {
      current.push(point);
    }
  }
  if (current.length) segments.push(current);
  return segments;
}

function path(points: ChartPoint[]) {
  return points.map((point, index) => `${index ? "L" : "M"}${point.x},${point.y}`).join(" ");
}

/** Draws independent SVG subpaths so unavailable observations remain gaps. */
export function linePath(points: Array<ChartPoint | null>) {
  return contiguous(points).map(path).join(" ");
}

/** Fills each contiguous observed segment without bridging an unavailable point. */
export function areaPath(points: Array<ChartPoint | null>, baseline: number) {
  return contiguous(points).map(segment => `M${segment[0].x},${baseline} ${path(segment)} L${segment.at(-1)!.x},${baseline} Z`).join(" ");
}

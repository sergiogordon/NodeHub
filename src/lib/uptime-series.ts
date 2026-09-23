import { CHART_CENTER_X, CHART_SPAN_X, CHART_START_X } from "./chart-layout";
import { utcDay } from "./reward-format";

export function uptimeGeometry(daily: Array<{ date: string; uptime: number | null }>, startDate: string, endDate: string) {
  const start = utcDay(startDate), end = utcDay(endDate);
  if (start === null || end === null || start > end) return { points: [], line: "" };
  const points = daily.flatMap(row => {
    const day = utcDay(row.date);
    if (day === null || day < start || day > end || typeof row.uptime !== "number" || !Number.isFinite(row.uptime) || row.uptime < 0 || row.uptime > 1) return [];
    return [{ ...row, day, x: start === end ? CHART_CENTER_X : CHART_START_X + (day - start) / (end - start) * CHART_SPAN_X, y: 180 - row.uptime * 150 }];
  }).sort((a, b) => a.day - b.day);
  const line = points.map((point, i) => (i > 0 && point.day - points[i - 1].day === 86400000 ? "L" : "M") + point.x + "," + point.y).join(" ");
  return { points, line };
}

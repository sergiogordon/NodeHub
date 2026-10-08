import { parseMicros, utcDay } from "./reward-format";

/** Sum returned records only; this deliberately makes no lifetime-coverage claim. */
export function returnedRewardSummary(daily: Array<{ date: string; amountMicros: string | null }>) {
  if (!daily.length) return null;
  const days = new Set<number>();
  let total = 0n;
  let first = Infinity;
  let last = -Infinity;
  for (const row of daily) {
    const day = utcDay(row.date);
    const amount = parseMicros(row.amountMicros);
    if (day === null || amount === null || days.has(day)) return null;
    days.add(day);
    total += amount;
    first = Math.min(first, day);
    last = Math.max(last, day);
  }
  return { total, count: days.size, start: new Date(first).toISOString().slice(0, 10), end: new Date(last).toISOString().slice(0, 10) };
}

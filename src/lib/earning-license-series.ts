import { parseMicros, utcDay } from "./reward-format";

export const EARNING_WINDOW_KEYS = ["24H", "7D", "30D"] as const;
export type EarningWindowKey = typeof EARNING_WINDOW_KEYS[number];
/** Provider-reported reward allocations for the UTC day; not a distinct-license count. */
export type DailyRewardRecord = { date: string; amountMicros: string | null; allocationCount?: number | null };
export type RewardWindowSummary = { todayMicros?: string | null; last7DaysMicros?: string | null };
export type EarningLicenseWindowCounts = { last24h: number; last7Days: number; last30Days: number; history?: EarningLicenseSnapshot[] };
export type EarningLicenseSnapshot = { date: string; observedAt: string; totalLicenses: number; last24h: number; last7Days: number; last30Days: number };
export type EarningLicenseHistoryWindow = "24H" | "7D" | "30D";
export type EarningLicenseHistoryPoint = { date: string; observedAt: string; rewardsMicros: bigint | null; licenseCount: number };
export type EarningLicenseWindow = {
  key: EarningWindowKey;
  label: string;
  rewardsMicros: bigint | null;
  licenseCount: number | null;
};

const DAY_MS = 86400000;

/**
 * Provider counts must be non-negative safe integers. Anything else (NaN,
 * floats, negatives, unsafe magnitudes) is reported as unknown instead of
 * being rendered as a valid license count.
 */
function safeLicenseCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function observedHistoryWindow(points: EarningLicenseHistoryPoint[], window: EarningLicenseHistoryWindow, anchorDate = points.at(-1)?.date) {
  const end = anchorDate ? utcDay(anchorDate) : null;
  const days = window === "24H" ? 1 : window === "7D" ? 7 : 30;
  if (end === null) return { points: [] as EarningLicenseHistoryPoint[], startDate: null, endDate: null };
  const start = end - (days - 1) * DAY_MS;
  const endDate = new Date(end).toISOString().slice(0, 10);
  const startDate = new Date(start).toISOString().slice(0, 10);
  return { points: points.filter(point => { const day = utcDay(point.date); return day !== null && day >= start && day <= end; }), startDate, endDate };
}

function utcToday(now: Date) {
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
}

function sumDailyWindow(daily: DailyRewardRecord[] | null, days: number, now: Date) {
  if (!daily) return null;
  const today = utcToday(now);
  const cutoff = today - (days - 1) * DAY_MS;
  const byDay = new Map<number, bigint | null>();
  for (const row of daily) {
    const day = utcDay(row.date);
    if (day === null || day > today || day < cutoff) continue;
    const amount = parseMicros(row.amountMicros);
    const previous = byDay.get(day);
    byDay.set(day, amount === null || (byDay.has(day) && previous === null) ? null : (previous ?? 0n) + amount);
  }
  if (!byDay.size || [...byDay.values()].some(value => value === null)) return null;
  return [...byDay.values()].reduce((total: bigint, value: bigint | null) => total + (value ?? 0n), 0n);
}

function sourceOrDaily(raw: string | null | undefined, daily: DailyRewardRecord[] | null, days: number, now: Date) {
  return raw === undefined ? sumDailyWindow(daily, days, now) : parseMicros(raw);
}

/**
 * Aligns the provider's real reward windows with its real unique-license
 * counts. The 24H count is a provider rolling window while `todayMicros` is
 * the provider's UTC calendar-day reward field; the UI labels that boundary.
 * No missing series is turned into zero.
 */
export function buildEarningLicenseWindows({
  daily,
  rewardWindows,
  counts,
}: {
  daily: DailyRewardRecord[] | null;
  rewardWindows?: RewardWindowSummary | null;
  counts?: EarningLicenseWindowCounts | null;
}, now = new Date()): EarningLicenseWindow[] {
  return [
    { key: "24H", label: "24H · UTC day", rewardsMicros: sourceOrDaily(rewardWindows?.todayMicros, daily, 1, now), licenseCount: safeLicenseCount(counts?.last24h) },
    { key: "7D", label: "7D", rewardsMicros: sourceOrDaily(rewardWindows?.last7DaysMicros, daily, 7, now), licenseCount: safeLicenseCount(counts?.last7Days) },
    { key: "30D", label: "30D", rewardsMicros: sumDailyWindow(daily, 30, now), licenseCount: safeLicenseCount(counts?.last30Days) },
  ];
}

/**
 * Pairs the provider's UTC-day rewards with NodeHub's own complete-scan
 * observations. A missing reward day stays a gap; a scan observation is never
 * expanded into a made-up daily count between scans.
 */
export function buildObservedEarningLicenseHistory({
  daily,
  history,
}: {
  daily: DailyRewardRecord[] | null;
  history?: EarningLicenseSnapshot[] | null;
}, window: EarningLicenseHistoryWindow = "7D"): EarningLicenseHistoryPoint[] {
  if (!history?.length) return [];
  const rewards = new Map<string, bigint | null>();
  for (const row of daily ?? []) {
    const day = utcDay(row.date);
    if (day === null) continue;
    const amount = parseMicros(row.amountMicros);
    const previous = rewards.get(row.date);
    rewards.set(row.date, amount === null || (rewards.has(row.date) && previous === null) ? null : (previous ?? 0n) + amount);
  }
  return history
    .map(row => ({
      row,
      licenseCount: safeLicenseCount(window === "24H" ? row.last24h : window === "30D" ? row.last30Days : row.last7Days),
    }))
    .filter((entry): entry is { row: EarningLicenseSnapshot; licenseCount: number } => utcDay(entry.row.date) !== null && typeof entry.row.observedAt === "string" && Number.isFinite(Date.parse(entry.row.observedAt)) && entry.licenseCount !== null)
    .sort((a, b) => a.row.date.localeCompare(b.row.date))
    .map(({ row, licenseCount }) => ({
      date: row.date,
      observedAt: row.observedAt,
      rewardsMicros: rewards.get(row.date) ?? null,
      licenseCount,
    }));
}

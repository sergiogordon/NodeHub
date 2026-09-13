import { parseMicros, utcDay } from "./reward-format";

export const EARNING_WINDOW_KEYS = ["24H", "7D", "30D"] as const;
export type EarningWindowKey = typeof EARNING_WINDOW_KEYS[number];
export type DailyRewardRecord = { date: string; amountMicros: string | null };
export type RewardWindowSummary = { todayMicros?: string | null; last7DaysMicros?: string | null };
export type EarningLicenseWindowCounts = { last24h: number; last7Days: number; last30Days: number };
export type EarningLicenseWindow = {
  key: EarningWindowKey;
  label: string;
  rewardsMicros: bigint | null;
  licenseCount: number | null;
};

const DAY_MS = 86400000;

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
    { key: "24H", label: "24H · UTC day", rewardsMicros: sourceOrDaily(rewardWindows?.todayMicros, daily, 1, now), licenseCount: counts?.last24h ?? null },
    { key: "7D", label: "7D", rewardsMicros: sourceOrDaily(rewardWindows?.last7DaysMicros, daily, 7, now), licenseCount: counts?.last7Days ?? null },
    { key: "30D", label: "30D", rewardsMicros: sumDailyWindow(daily, 30, now), licenseCount: counts?.last30Days ?? null },
  ];
}

import { parseMicros, utcDay } from "./reward-format";

export type LicenseAnalyticsRow = {
  date: string;
  day: number;
  rewardsMicros: bigint;
  uptime: number | null;
  allocationCount: number;
};

export type LicenseAnalytics = {
  returnedDays: number;
  rewardDays: number;
  uptimeDays: number;
  totalRewardsMicros: bigint | null;
  averageRewardsMicros: bigint | null;
  averageRewardsPerEarningDayMicros: bigint | null;
  bestDay: LicenseAnalyticsRow | null;
  worstDay: LicenseAnalyticsRow | null;
  averageUptime: number | null;
  bestUptime: number | null;
  worstUptime: number | null;
  uptimeCoverage: number | null;
  totalAllocations: number;
  averageAllocations: number | null;
  currentEarningStreak: number;
  longestEarningStreak: number;
  topDays: LicenseAnalyticsRow[];
};

export type LicenseAnalyticsWindow = {
  days: 1 | 7 | 30;
  label: string;
  analytics: LicenseAnalytics | null;
};

function averageInteger(values: bigint[]): bigint | null {
  if (!values.length) return null;
  const total = values.reduce((sum, value) => sum + value, 0n);
  const divisor = BigInt(values.length);
  let quotient = total / divisor;
  const remainder = total % divisor;
  if (remainder !== 0n && (remainder < 0n ? -remainder : remainder) * 2n >= divisor) {
    quotient += total < 0n ? -1n : 1n;
  }
  return quotient;
}

function isFiniteUptime(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

function consecutiveDays(previous: LicenseAnalyticsRow | undefined, current: LicenseAnalyticsRow) {
  return previous !== undefined && current.day - previous.day === 86400000;
}

type LicenseAnalyticsInput = { date: string; uptime: number | null; amountMicros: string; allocationCount: number };

/** Rows that are valid enough to derive analytics from, sorted by UTC day. */
function validAnalyticsRows(daily: LicenseAnalyticsInput[]): LicenseAnalyticsRow[] {
  return daily.flatMap(row => {
    const day = utcDay(row.date);
    const rewardsMicros = parseMicros(row.amountMicros);
    if (day === null || rewardsMicros === null || !Number.isSafeInteger(row.allocationCount) || row.allocationCount < 0) return [];
    return [{ date: row.date, day, rewardsMicros, uptime: isFiniteUptime(row.uptime) ? row.uptime : null, allocationCount: row.allocationCount }];
  }).sort((a, b) => a.day - b.day);
}

function analyzeRows(rows: LicenseAnalyticsRow[]): LicenseAnalytics {
  const rewards = rows.map(row => row.rewardsMicros);
  const uptimeRows = rows.filter(row => row.uptime !== null);
  const totalRewardsMicros = rewards.length ? rewards.reduce((sum, value) => sum + value, 0n) : null;
  const earningRewards = rows.filter(row => row.rewardsMicros > 0n).map(row => row.rewardsMicros);
  const rewardDays = earningRewards.length;
  const bestDay = rows.reduce<LicenseAnalyticsRow | null>((best, row) => best === null || row.rewardsMicros > best.rewardsMicros ? row : best, null);
  const worstDay = rows.reduce<LicenseAnalyticsRow | null>((worst, row) => worst === null || row.rewardsMicros < worst.rewardsMicros ? row : worst, null);
  const totalAllocations = rows.reduce((sum, row) => sum + row.allocationCount, 0);
  let currentEarningStreak = 0;
  let longestEarningStreak = 0;
  let runningStreak = 0;
  let previous: LicenseAnalyticsRow | undefined;
  for (const row of rows) {
    if (row.rewardsMicros > 0n && (runningStreak === 0 || consecutiveDays(previous, row))) runningStreak += 1;
    else runningStreak = row.rewardsMicros > 0n ? 1 : 0;
    longestEarningStreak = Math.max(longestEarningStreak, runningStreak);
    previous = row;
  }
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    if (rows[index].rewardsMicros <= 0n) break;
    if (index < rows.length - 1 && !consecutiveDays(rows[index], rows[index + 1])) break;
    currentEarningStreak += 1;
  }
  return {
    returnedDays: rows.length,
    rewardDays,
    uptimeDays: uptimeRows.length,
    totalRewardsMicros,
    averageRewardsMicros: averageInteger(rewards),
    averageRewardsPerEarningDayMicros: averageInteger(earningRewards),
    bestDay,
    worstDay,
    averageUptime: uptimeRows.length ? uptimeRows.reduce((sum, row) => sum + row.uptime!, 0) / uptimeRows.length : null,
    bestUptime: uptimeRows.length ? Math.max(...uptimeRows.map(row => row.uptime!)) : null,
    worstUptime: uptimeRows.length ? Math.min(...uptimeRows.map(row => row.uptime!)) : null,
    uptimeCoverage: rows.length ? uptimeRows.length / rows.length : null,
    totalAllocations,
    averageAllocations: rows.length ? totalAllocations / rows.length : null,
    currentEarningStreak,
    longestEarningStreak,
    topDays: rows.slice().sort((a, b) => b.rewardsMicros === a.rewardsMicros ? a.day - b.day : b.rewardsMicros > a.rewardsMicros ? 1 : -1).slice(0, 5),
  };
}

export function buildLicenseAnalytics(daily: LicenseAnalyticsInput[]): LicenseAnalytics {
  return analyzeRows(validAnalyticsRows(daily));
}

/**
 * Builds compact 1D/7D/30D comparisons only when the returned daily records
 * cover every calendar day of the window exactly once. A shorter, sparse, or
 * duplicated history stays null: missing days are unreported, not zero, and a
 * repeated day would double count, so a partial read must not render as a
 * complete-window total. `loadedDays` is the requested window size from the
 * read envelope; actual coverage is derived from the rows.
 */
export function buildLicenseWindowAnalytics(
  daily: LicenseAnalyticsInput[],
  endDate: string,
  loadedDays: number,
): LicenseAnalyticsWindow[] {
  const end = utcDay(endDate);
  const rows = validAnalyticsRows(daily);
  return ([1, 7, 30] as const).map(days => {
    const label = days === 1 ? "1D · UTC" : `${days}D`;
    if (end === null || loadedDays < days) return { days, label, analytics: null };
    const start = end - (days - 1) * 86400000;
    const windowRows = rows.filter(row => row.day >= start && row.day <= end);
    const coveredDays = new Set<number>();
    for (const row of windowRows) {
      if (coveredDays.has(row.day)) return { days, label, analytics: null };
      coveredDays.add(row.day);
    }
    if (coveredDays.size !== days) return { days, label, analytics: null };
    return { days, label, analytics: analyzeRows(windowRows) };
  });
}

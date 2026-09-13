import { parseMicros, utcDay } from "./reward-format";

export type RewardAnalyticsInput = {
  date: string;
  amountMicros: string | null;
  allocationCount?: number | null;
};

export type RewardAnalyticsDay = {
  date: string;
  day: number;
  amountMicros: bigint | null;
  allocationCount: number | null;
};

export type RewardWeekdayAnalytics = {
  weekday: number;
  observedDays: number;
  knownRewardDays: number;
  totalRewardsMicros: bigint | null;
  averagePerKnownDayMicros: bigint | null;
  totalAllocations: number | null;
  allocationCoverage: number | null;
};

export type RewardAnalytics = {
  days: RewardAnalyticsDay[];
  observedDays: number;
  knownRewardDays: number;
  earningDays: number;
  missingRewardDays: number;
  firstDate: string | null;
  lastDate: string | null;
  totalRewardsMicros: bigint | null;
  averagePerObservedDayMicros: bigint | null;
  averagePerEarningDayMicros: bigint | null;
  bestDay: RewardAnalyticsDay | null;
  worstDay: RewardAnalyticsDay | null;
  currentEarningStreak: number | null;
  longestEarningStreak: number;
  totalAllocations: number | null;
  allocationCoverage: number | null;
  weekdays: RewardWeekdayAnalytics[];
};

function averageInteger(values: bigint[]) {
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

function isAllocationCount(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function consecutive(previous: RewardAnalyticsDay | undefined, current: RewardAnalyticsDay) {
  return previous !== undefined && current.day - previous.day === 86400000;
}

/** Derive account analytics from returned UTC-day records only. */
export function buildRewardAnalytics(input: RewardAnalyticsInput[]): RewardAnalytics {
  const byDay = new Map<number, RewardAnalyticsDay>();
  for (const row of input) {
    const day = utcDay(row.date);
    if (day === null) continue;
    const amount = parseMicros(row.amountMicros);
    const previous = byDay.get(day);
    let allocationCount: number | null;
    if (!previous) allocationCount = isAllocationCount(row.allocationCount) ? row.allocationCount : null;
    else if (previous.allocationCount === null || !isAllocationCount(row.allocationCount)) allocationCount = null;
    else allocationCount = previous.allocationCount + row.allocationCount;
    byDay.set(day, {
      date: previous?.date ?? row.date,
      day,
      amountMicros: amount === null || previous?.amountMicros === null ? null : (previous?.amountMicros ?? 0n) + amount,
      allocationCount,
    });
  }

  const days = [...byDay.values()].sort((a, b) => a.day - b.day);
  const known = days.filter(row => row.amountMicros !== null);
  const earning = known.filter(row => row.amountMicros! > 0n);
  const totalRewardsMicros = known.length === days.length && known.length ? known.reduce((sum, row) => sum + row.amountMicros!, 0n) : null;
  const bestDay = known.reduce<RewardAnalyticsDay | null>((best, row) => best === null || row.amountMicros! > best.amountMicros! ? row : best, null);
  const worstDay = known.reduce<RewardAnalyticsDay | null>((worst, row) => worst === null || row.amountMicros! < worst.amountMicros! ? row : worst, null);
  let longestEarningStreak = 0;
  let runningStreak = 0;
  let previous: RewardAnalyticsDay | undefined;
  for (const row of days) {
    if (row.amountMicros !== null && row.amountMicros > 0n && (runningStreak === 0 || consecutive(previous, row))) runningStreak += 1;
    else runningStreak = row.amountMicros !== null && row.amountMicros > 0n ? 1 : 0;
    longestEarningStreak = Math.max(longestEarningStreak, runningStreak);
    previous = row;
  }
  const last = days.at(-1);
  let currentEarningStreak: number | null = last?.amountMicros === null ? null : 0;
  if (currentEarningStreak !== null) {
    for (let index = days.length - 1; index >= 0; index -= 1) {
      const row = days[index];
      if (row.amountMicros === null || row.amountMicros <= 0n) break;
      if (index < days.length - 1 && !consecutive(row, days[index + 1])) break;
      currentEarningStreak += 1;
    }
  }
  const allocationRows = days.filter(row => row.allocationCount !== null);
  const weekdays = Array.from({ length: 7 }, (_, weekday): RewardWeekdayAnalytics => {
    const rows = days.filter(row => new Date(row.day).getUTCDay() === weekday);
    const knownRows = rows.filter(row => row.amountMicros !== null);
    const allocationRowsForWeekday = rows.filter(row => row.allocationCount !== null);
    return {
      weekday,
      observedDays: rows.length,
      knownRewardDays: knownRows.length,
      totalRewardsMicros: rows.length > 0 && knownRows.length === rows.length ? knownRows.reduce((sum, row) => sum + row.amountMicros!, 0n) : null,
      averagePerKnownDayMicros: averageInteger(knownRows.map(row => row.amountMicros!)),
      totalAllocations: rows.length > 0 && allocationRowsForWeekday.length === rows.length ? allocationRowsForWeekday.reduce((sum, row) => sum + row.allocationCount!, 0) : null,
      allocationCoverage: rows.length ? allocationRowsForWeekday.length / rows.length : null,
    };
  });
  return {
    days,
    observedDays: days.length,
    knownRewardDays: known.length,
    earningDays: earning.length,
    missingRewardDays: days.length - known.length,
    firstDate: days[0]?.date ?? null,
    lastDate: last?.date ?? null,
    totalRewardsMicros,
    averagePerObservedDayMicros: averageInteger(known.map(row => row.amountMicros!)),
    averagePerEarningDayMicros: averageInteger(earning.map(row => row.amountMicros!)),
    bestDay,
    worstDay,
    currentEarningStreak,
    longestEarningStreak,
    totalAllocations: allocationRows.length === days.length ? allocationRows.reduce((sum, row) => sum + row.allocationCount!, 0) : null,
    allocationCoverage: days.length ? allocationRows.length / days.length : null,
    weekdays,
  };
}

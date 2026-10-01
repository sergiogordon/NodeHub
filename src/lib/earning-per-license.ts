import { buildDailyAllocationSeries, type DailyAllocations } from "./daily-allocations";
import { parseMicros, utcDay } from "./reward-format";

/**
 * Average USD per earning license per day, over complete UTC days only.
 *
 * A window is the N most recent complete days: 1, 3, or 7. The current open
 * UTC day and any day still partial when it was read are excluded. A day with
 * no returned earnings record or no returned earning-license count is a gap
 * and is skipped. A returned zero stays in the window. The average is the
 * window's earnings divided by the sum of those days' earning-license counts
 * (license-days), not a unique-license count across the window.
 */
export const EARNING_PER_LICENSE_CAPTION = "Average per earning license, complete days only";

export const EARNING_PER_LICENSE_WINDOWS = [
  { key: "1D", days: 1 },
  { key: "3D", days: 3 },
  { key: "7D", days: 7 },
] as const;

export type EarningWindowKey = (typeof EARNING_PER_LICENSE_WINDOWS)[number]["key"];

export type EarningDay = {
  date: string;
  /** Null when that day's earnings were not returned. Zero is a real zero. */
  earningsMicros: bigint | null;
  /** Null when that day's earning-license count was not returned. Zero is a real zero. */
  licenseCount: number | null;
  /** The read's own open UTC day ("today so far" or a partial day at read time). */
  partial?: boolean;
};

export type EarningWindowStatus = "ready" | "partial" | "unavailable" | "empty";

export type EarningWindowAverage = {
  key: EarningWindowKey;
  requestedDays: number;
  dayCount: number;
  /** Complete days included, oldest first. */
  dates: string[];
  earningsMicros: bigint;
  licenseDays: bigint;
  /** Rounded half-up to cents, expressed in micros. Null when the window cannot be shown. */
  averageMicros: bigint | null;
  status: EarningWindowStatus;
};

export type EarningPerLicenseAverages = {
  windows: EarningWindowAverage[];
  /** No complete day was returned at all. */
  empty: boolean;
};

type DailyEarningRow = { date: string; amountMicros: string | null };

export type AllocationReadState = {
  loading?: boolean;
  error?: string | null;
  partial?: boolean;
  data?: DailyAllocations | null;
};

/**
 * License-days come only from a finished read. An in-progress scan merges
 * cached days with a sealed prefix and would otherwise fill the unscanned
 * gap with zero licenses. A partial or failed read is the same kind of hole.
 */
export function settledAllocationsForAverage(resource: AllocationReadState | null | undefined): DailyAllocations | null {
  if (!resource || resource.loading || resource.error || resource.partial || !resource.data) return null;
  return resource.data;
}

function utcDateKey(now: Date) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString().slice(0, 10);
}

function addLicenseCount(left: number, right: number) {
  const sum = left + right;
  return Number.isSafeInteger(sum) ? sum : null;
}

function mergeDays(days: readonly EarningDay[]) {
  const byDate = new Map<string, EarningDay>();
  for (const day of days) {
    if (utcDay(day.date) === null) continue;
    const existing = byDate.get(day.date);
    if (!existing) {
      byDate.set(day.date, { date: day.date, earningsMicros: day.earningsMicros, licenseCount: day.licenseCount, partial: day.partial === true });
      continue;
    }
    const earnings = existing.earningsMicros === null || day.earningsMicros === null ? null : existing.earningsMicros + day.earningsMicros;
    const licenseCount = existing.licenseCount === null || day.licenseCount === null ? null : addLicenseCount(existing.licenseCount, day.licenseCount);
    byDate.set(day.date, { date: day.date, earningsMicros: earnings, licenseCount, partial: existing.partial === true || day.partial === true });
  }
  return [...byDate.values()];
}

function isCompleteDay(day: EarningDay, today: string) {
  return day.partial !== true
    && day.date < today
    && typeof day.earningsMicros === "bigint"
    && Number.isSafeInteger(day.licenseCount)
    && (day.licenseCount as number) >= 0;
}

/** Round the exact quotient half away from zero to the nearest cent. */
export function roundAverageToCents(earningsMicros: bigint, licenseDays: bigint) {
  if (licenseDays <= 0n) return null;
  const negative = earningsMicros < 0n;
  const absolute = negative ? -earningsMicros : earningsMicros;
  const cents = (absolute + licenseDays * 5000n) / (licenseDays * 10000n);
  const micros = cents * 10000n;
  return negative && cents !== 0n ? -micros : micros;
}

export function averageEarningPerLicense(days: readonly EarningDay[], now = new Date()): EarningPerLicenseAverages {
  const today = utcDateKey(now);
  const complete = mergeDays(days)
    .filter(day => isCompleteDay(day, today))
    .sort((left, right) => right.date.localeCompare(left.date));
  const windows = EARNING_PER_LICENSE_WINDOWS.map(window => {
    const selected = complete.slice(0, window.days);
    const earningsMicros = selected.reduce((sum, day) => sum + (day.earningsMicros ?? 0n), 0n);
    const licenseDays = selected.reduce((sum, day) => sum + BigInt(day.licenseCount ?? 0), 0n);
    const dayCount = selected.length;
    const status: EarningWindowStatus = dayCount === 0
      ? "empty"
      : licenseDays === 0n
        ? "unavailable"
        : dayCount < window.days
          ? "partial"
          : "ready";
    return {
      key: window.key,
      requestedDays: window.days,
      dayCount,
      dates: selected.map(day => day.date).sort(),
      earningsMicros,
      licenseDays,
      averageMicros: status === "ready" || status === "partial" ? roundAverageToCents(earningsMicros, licenseDays) : null,
      status,
    };
  });
  return { windows, empty: complete.length === 0 };
}

/**
 * Days the earnings chart would plot, paired with that day's earning-license
 * count. A full allocation read is authoritative: its total already includes
 * pending, and a missing day inside the covered window is a true zero. Until
 * that read exists, earnings stay on the daily-statistics rows and license
 * counts come only from a license-count read. A license-count payload's reward
 * totals are not account earnings and are never used here.
 */
export function earningDaysForAverage(input: { daily?: readonly DailyEarningRow[] | null; allocations?: DailyAllocations | null }): EarningDay[] {
  const allocations = input.allocations ?? null;
  if (allocations && !allocations.licensesOnly) {
    const series = buildDailyAllocationSeries(allocations);
    if (series.points.length > 0) {
      return series.points.map(point => ({
        date: point.date,
        earningsMicros: point.totalMicros,
        licenseCount: point.licenseCount,
        partial: point.soFar,
      }));
    }
  }
  const byDate = new Map<string, EarningDay>();
  if (allocations?.licensesOnly) {
    for (const point of buildDailyAllocationSeries(allocations).points) {
      byDate.set(point.date, { date: point.date, earningsMicros: null, licenseCount: point.licenseCount, partial: point.soFar });
    }
  }
  for (const row of input.daily ?? []) {
    if (utcDay(row.date) === null) continue;
    const amount = parseMicros(row.amountMicros);
    const existing = byDate.get(row.date);
    if (!existing) {
      byDate.set(row.date, { date: row.date, earningsMicros: amount, licenseCount: null, partial: false });
      continue;
    }
    // A license-count day starts without an earnings total. The first returned
    // daily amount fills it. A later missing amount makes that day a gap, and
    // two returned amounts add, matching the chart.
    if (existing.earningsMicros === null) existing.earningsMicros = amount;
    else if (amount === null) existing.earningsMicros = null;
    else existing.earningsMicros += amount;
  }
  return [...byDate.values()];
}

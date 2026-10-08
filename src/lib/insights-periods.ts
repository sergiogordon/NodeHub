import { parseMicros, utcDay } from "./reward-format";

/**
 * Reward-period comparison and complete-scan analysis.
 *
 * Every value here is derived from rows the provider actually returned. A day
 * that was not returned is unknown, not zero, and a comparison is only offered
 * when both windows are covered exactly once by returned UTC-day records.
 *
 * The module is pure and deterministic: identical arguments produce identical
 * results, no caller array is sorted or written in place, and nothing reads the
 * clock, so a caller can memoize on its inputs safely.
 */

const DAY_MS = 86400000;
const RATIO_SCALE = 1000000n;

export type InsightsDailyRow = { date: string; amountMicros: string | null; allocationCount?: number | null };

export type RewardWindowKey = "1D" | "7D" | "30D" | "90D";

export type RewardWindowTotals = {
  key: RewardWindowKey;
  days: number;
  startDate: string;
  endDate: string;
  totalMicros: bigint;
};

/** Why a comparison is not offered. `available` means both sides are complete. */
export type PeriodAvailability = "available" | "invalid-anchor" | "current-incomplete" | "prior-incomplete" | "prior-empty";

export type RewardPeriodComparison = {
  key: RewardWindowKey;
  days: number;
  availability: PeriodAvailability;
  /** True only when both windows are complete, so the subtraction is honest. */
  comparable: boolean;
  current: RewardWindowTotals | null;
  prior: RewardWindowTotals | null;
  currentMicros: bigint | null;
  priorMicros: bigint | null;
  deltaMicros: bigint | null;
  /** Signed share change against the prior window. Null when withheld. */
  deltaPercent: number | null;
};

export type ScanRow = {
  licenseId?: string | null;
  alias?: string | null;
  leased?: boolean | null;
  bound?: boolean | null;
  flagged?: boolean | null;
  uptime7d?: number | null;
  ups24hMicros?: number | null;
  ups7dMicros?: number | null;
  ups30dMicros?: number | null;
  upsAllMicros?: number | null;
};

export type ScanEntry = {
  licenseId: string;
  label: string;
  rewardsMicros: bigint | null;
  uptime: number | null;
};

export type ScanConcentration = {
  scannedLicenses: number;
  /** Rows whose returned 7D reward was a usable integer. */
  knownRewardRows: number;
  unknownRewardRows: number;
  /** Null unless every returned row carried a usable 7D reward value. */
  totalRewardsMicros: bigint | null;
  earningLicenses: number | null;
  zeroRewardLicenses: number | null;
  medianRewardsMicros: bigint | null;
  topCount: number;
  topRewardsMicros: bigint | null;
  /** Share of the scanned total held by the top `topCount` licenses, in 0..1. */
  topShareRatio: number | null;
  largest: ScanEntry | null;
};

export type ScanRankings = {
  topRewards: ScanEntry[];
  bottomRewards: ScanEntry[];
  lowestUptime: ScanEntry[];
  highestUptime: ScanEntry[];
};

export type ScanExceptionKind = "flagged" | "leased-not-bound" | "low-uptime" | "zero-rewards";

export type ScanException = {
  kind: ScanExceptionKind;
  licenseId: string;
  label: string;
  /** What the provider returned. Wording stays descriptive, never diagnostic. */
  detail: string;
  /** The exact field the statement was read from. */
  evidence: string;
  rewardsMicros: bigint | null;
  uptime: number | null;
};

export type ScanExceptions = {
  counts: Record<ScanExceptionKind, number>;
  /** Capped, deterministically ordered sample of the matching rows. */
  entries: ScanException[];
  truncated: boolean;
};

export type ScanInsights = {
  /** Only a complete, ownership-checked scan can support fleet statements. */
  complete: boolean;
  scannedLicenses: number;
  totalLicenses: number | null;
  /** Provider observation time for the scan this analysis came from. */
  observedAt: string | null;
  concentration: ScanConcentration | null;
  rankings: ScanRankings | null;
  exceptions: ScanExceptions | null;
};

export type InsightThresholds = {
  /** Ranked-list depth for top/bottom/uptime lists. */
  rankCount: number;
  /** How many licenses count as "the top" for the concentration share. */
  topShareCount: number;
  /** Share at which the top slice is worth reporting as concentrated. */
  concentrationShare: number;
  /** Uptime below this is reported as a low-uptime exception. */
  lowUptime: number;
  /** Absolute period-over-period share at which a change is worth reporting. */
  deltaShare: number;
  /** A scan smaller than this is too small for a concentration claim. */
  minScanLicenses: number;
  /** Maximum exception rows returned per scan. */
  exceptionLimit: number;
};

export const DEFAULT_INSIGHT_THRESHOLDS: InsightThresholds = {
  rankCount: 5,
  topShareCount: 5,
  concentrationShare: 0.5,
  lowUptime: 0.6,
  deltaShare: 0.25,
  minScanLicenses: 5,
  exceptionLimit: 25,
};

export const REWARD_WINDOW_DAYS = [["1D", 1], ["7D", 7], ["30D", 30], ["90D", 90]] as const;

function isoDay(day: number) {
  return new Date(day).toISOString().slice(0, 10);
}

/** Rounded mean, so a median of two middle values keeps a whole micro value. */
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

function median(values: bigint[]): bigint | null {
  if (!values.length) return null;
  const sorted = values.slice().sort((a, b) => (a === b ? 0 : a < b ? -1 : 1));
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : averageInteger([sorted[middle - 1], sorted[middle]]);
}

/** Exact share in 0..1 without converting source totals to floating point. */
function shareRatio(part: bigint, whole: bigint): number | null {
  if (whole <= 0n) return null;
  return Number((part * RATIO_SCALE) / whole) / Number(RATIO_SCALE);
}

function isKnownUptime(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

type CoverageDay = { date: string; micros: bigint | null; duplicate: boolean };

/**
 * Collapses returned rows onto UTC days. A day seen twice is flagged rather
 * than summed: two records for one day cannot be told apart from a double
 * count, so any window containing it stays withheld.
 */
function dailyCoverage(rows: InsightsDailyRow[] | null) {
  const byDay = new Map<number, CoverageDay>();
  for (const row of rows ?? []) {
    const day = utcDay(row.date);
    if (day === null) continue;
    const micros = parseMicros(row.amountMicros);
    const entry = byDay.get(day);
    if (!entry) {
      byDay.set(day, { date: row.date, micros, duplicate: false });
      continue;
    }
    byDay.set(day, { date: entry.date, micros: entry.micros === null || micros === null ? null : entry.micros + micros, duplicate: true });
  }
  return byDay;
}

/** Window total, or null when any UTC day of the window is missing, unknown, or repeated. */
function windowTotal(byDay: Map<number, CoverageDay>, start: number, days: number) {
  let total = 0n;
  for (let offset = 0; offset < days; offset += 1) {
    const row = byDay.get(start + offset * DAY_MS);
    if (!row || row.duplicate || row.micros === null) return null;
    total += row.micros;
  }
  return total;
}

function windowTotals(byDay: Map<number, CoverageDay>, key: RewardWindowKey, days: number, end: number): RewardWindowTotals | null {
  const start = end - (days - 1) * DAY_MS;
  const total = windowTotal(byDay, start, days);
  if (total === null) return null;
  return { key, days, startDate: isoDay(start), endDate: isoDay(end), totalMicros: total };
}

/**
 * Compares each window against the window of the same length immediately
 * before it. Both sides must be fully covered by returned records, so a
 * partial read renders as unavailable instead of as a change.
 */
export function compareRewardPeriods(daily: InsightsDailyRow[] | null, endsAt: string): RewardPeriodComparison[] {
  const anchor = utcDay(endsAt);
  const byDay = dailyCoverage(daily);
  return REWARD_WINDOW_DAYS.map(([key, days]): RewardPeriodComparison => {
    if (anchor === null) {
      return { key, days, availability: "invalid-anchor", comparable: false, current: null, prior: null, currentMicros: null, priorMicros: null, deltaMicros: null, deltaPercent: null };
    }
    const current = windowTotals(byDay, key, days, anchor);
    const prior = windowTotals(byDay, key, days, anchor - days * DAY_MS);
    if (current === null || prior === null) {
      return {
        key,
        days,
        availability: current === null ? "current-incomplete" : "prior-incomplete",
        comparable: false,
        current,
        prior,
        currentMicros: current?.totalMicros ?? null,
        priorMicros: prior?.totalMicros ?? null,
        deltaMicros: null,
        deltaPercent: null,
      };
    }
    const deltaMicros = current.totalMicros - prior.totalMicros;
    const deltaPercent = prior.totalMicros === 0n ? null : Number((deltaMicros * RATIO_SCALE) / prior.totalMicros) / Number(RATIO_SCALE);
    return {
      key,
      days,
      availability: deltaPercent === null ? "prior-empty" : "available",
      comparable: true,
      current,
      prior,
      currentMicros: current.totalMicros,
      priorMicros: prior.totalMicros,
      deltaMicros,
      deltaPercent,
    };
  });
}

function scanEntries(rows: ScanRow[] | null) {
  const entries: ScanEntry[] = [];
  let unknownRewardRows = 0;
  for (const row of rows ?? []) {
    const licenseId = typeof row.licenseId === "string" ? row.licenseId.trim() : "";
    if (!licenseId) continue;
    const rewardsMicros = typeof row.ups7dMicros === "number" && Number.isSafeInteger(row.ups7dMicros) ? parseMicros(row.ups7dMicros) : null;
    if (rewardsMicros === null) unknownRewardRows += 1;
    entries.push({
      licenseId,
      label: typeof row.alias === "string" && row.alias.trim() ? row.alias.trim() : licenseId,
      rewardsMicros,
      uptime: isKnownUptime(row.uptime7d) ? row.uptime7d : null,
    });
  }
  return { entries, unknownRewardRows };
}

/** Ties fall back to the label so equal rewards always rank in the same order. */
function byRewards(descending: boolean) {
  return (a: ScanEntry, b: ScanEntry) => {
    if (a.rewardsMicros === b.rewardsMicros) return a.label.localeCompare(b.label);
    if (a.rewardsMicros === null) return 1;
    if (b.rewardsMicros === null) return -1;
    return (a.rewardsMicros < b.rewardsMicros) === descending ? 1 : -1;
  };
}

function byUptime(descending: boolean) {
  return (a: ScanEntry, b: ScanEntry) => {
    if (a.uptime !== b.uptime) return ((a.uptime ?? 0) < (b.uptime ?? 0)) === descending ? 1 : -1;
    return byRewards(true)(a, b);
  };
}

function buildConcentration(entries: ScanEntry[], unknownRewardRows: number, thresholds: InsightThresholds): ScanConcentration {
  const known = unknownRewardRows === 0 && entries.length > 0;
  const rewards = entries.flatMap(entry => entry.rewardsMicros === null ? [] : [entry.rewardsMicros]);
  const total = known ? rewards.reduce((sum, value) => sum + value, 0n) : null;
  const ranked = entries.filter(entry => entry.rewardsMicros !== null).sort(byRewards(true));
  const topCount = Math.min(thresholds.topShareCount, ranked.length);
  const topRewards = topCount ? ranked.slice(0, topCount).reduce((sum, entry) => sum + (entry.rewardsMicros ?? 0n), 0n) : null;
  return {
    scannedLicenses: entries.length,
    knownRewardRows: entries.length - unknownRewardRows,
    unknownRewardRows,
    totalRewardsMicros: total,
    earningLicenses: known ? rewards.filter(value => value > 0n).length : null,
    zeroRewardLicenses: known ? rewards.filter(value => value === 0n).length : null,
    medianRewardsMicros: known ? median(rewards) : null,
    topCount,
    topRewardsMicros: known ? topRewards : null,
    topShareRatio: total === null || topRewards === null ? null : shareRatio(topRewards, total),
    largest: ranked[0] ?? null,
  };
}

function buildRankings(entries: ScanEntry[], thresholds: InsightThresholds): ScanRankings {
  const rewardEntries = entries.filter(entry => entry.rewardsMicros !== null);
  const uptimeEntries = entries.filter(entry => entry.uptime !== null);
  return {
    topRewards: rewardEntries.slice().sort(byRewards(true)).slice(0, thresholds.rankCount),
    bottomRewards: rewardEntries.slice().sort(byRewards(false)).slice(0, thresholds.rankCount),
    lowestUptime: uptimeEntries.slice().sort(byUptime(false)).slice(0, thresholds.rankCount),
    highestUptime: uptimeEntries.slice().sort(byUptime(true)).slice(0, thresholds.rankCount),
  };
}

type ExceptionMatch = { kind: ScanExceptionKind; detail: string; evidence: string; entry: Omit<ScanEntry, "rewardsMicros"> & { rewardsMicros: bigint | null }; index: number };

const EXCEPTION_ORDER: ScanExceptionKind[] = ["flagged", "leased-not-bound", "low-uptime", "zero-rewards"];

function buildExceptions(rows: ScanRow[] | null, thresholds: InsightThresholds): ScanExceptions {
  const matches: ExceptionMatch[] = [];
  let index = 0;
  for (const row of rows ?? []) {
    const licenseId = typeof row.licenseId === "string" ? row.licenseId.trim() : "";
    if (!licenseId) continue;
    index += 1;
    const rewardsMicros = typeof row.ups7dMicros === "number" && Number.isSafeInteger(row.ups7dMicros) ? parseMicros(row.ups7dMicros) : null;
    const uptime = isKnownUptime(row.uptime7d) ? row.uptime7d : null;
    const entry: ExceptionMatch["entry"] = {
      licenseId,
      label: typeof row.alias === "string" && row.alias.trim() ? row.alias.trim() : licenseId,
      rewardsMicros,
      uptime,
    };
    if (row.flagged === true) matches.push({ kind: "flagged", detail: "The provider returned this license as flagged.", evidence: "licensePerformance.flagged", entry, index });
    if (row.leased === true && row.bound === false) matches.push({ kind: "leased-not-bound", detail: "The provider returned this license leased and not bound.", evidence: "licensePerformance.leased, licensePerformance.bound", entry, index });
    if (uptime !== null && uptime < thresholds.lowUptime) matches.push({ kind: "low-uptime", detail: `Reported 7D uptime is ${(uptime * 100).toFixed(1)}%, below the ${(thresholds.lowUptime * 100).toFixed(0)}% watch level.`, evidence: "licensePerformance.uptime7d", entry, index });
    if (rewardsMicros === 0n) matches.push({ kind: "zero-rewards", detail: "No 7D rewards were recorded for this license in the returned scan.", evidence: "licensePerformance.ups7dMicros", entry, index });
  }
  const counts = Object.fromEntries(EXCEPTION_ORDER.map(kind => [kind, 0])) as Record<ScanExceptionKind, number>;
  for (const match of matches) counts[match.kind] += 1;
  const ordered = matches.slice().sort((a, b) => {
    const byKind = EXCEPTION_ORDER.indexOf(a.kind) - EXCEPTION_ORDER.indexOf(b.kind);
    if (byKind !== 0) return byKind;
    const aReward = a.entry.rewardsMicros;
    const bReward = b.entry.rewardsMicros;
    const byReward = aReward === bReward ? 0 : aReward === null ? 1 : bReward === null ? -1 : aReward < bReward ? -1 : 1;
    return byReward !== 0 ? byReward : a.index - b.index;
  }).slice(0, thresholds.exceptionLimit).map(({ kind, detail, evidence, entry }) => ({
    kind,
    licenseId: entry.licenseId,
    label: entry.label,
    detail,
    evidence,
    rewardsMicros: entry.rewardsMicros,
    uptime: entry.uptime,
  }));
  return { counts, entries: ordered, truncated: matches.length > ordered.length };
}

/**
 * Fleet concentration, rankings, and exceptions for one scan.
 *
 * Everything is withheld unless the caller states the scan is complete and
 * ownership-checked: a paged response cannot support a fleet-wide claim, and a
 * partial read would turn "not returned yet" into a false exception.
 */
export function buildScanInsights(
  rows: ScanRow[] | null,
  complete: boolean,
  options: { totalLicenses?: number | null; observedAt?: string | null; thresholds?: Partial<InsightThresholds> } = {},
): ScanInsights {
  const thresholds = { ...DEFAULT_INSIGHT_THRESHOLDS, ...options.thresholds };
  const claimed = options.totalLicenses;
  const totalLicenses = typeof claimed === "number" && Number.isSafeInteger(claimed) && claimed >= 0 ? claimed : null;
  const observedAt = typeof options.observedAt === "string" && options.observedAt ? options.observedAt : null;
  if (!complete) {
    return { complete: false, scannedLicenses: 0, totalLicenses, observedAt, concentration: null, rankings: null, exceptions: null };
  }
  const { entries, unknownRewardRows } = scanEntries(rows);
  return {
    complete: true,
    scannedLicenses: entries.length,
    totalLicenses,
    observedAt,
    concentration: buildConcentration(entries, unknownRewardRows, thresholds),
    rankings: buildRankings(entries, thresholds),
    exceptions: buildExceptions(rows, thresholds),
  };
}

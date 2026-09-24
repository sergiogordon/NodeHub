import { DAY_MS } from "./earnings-series.ts";
import { parseMicros, utcDay } from "./reward-format.ts";

/**
 * The account's allocation report, one row per UTC day.
 *
 * `totalMicros` is inclusive by construction: the same allocation rows that
 * produce `unlockedMicros` and `pendingMicros` produce the total, so
 * `total = unlocked + pending` and drawing pending on top of unlocked never
 * double counts. A day outside the proven complete window is unknown, and is
 * never turned into zero.
 */
export type DailyAllocationDay = {
  date: string;
  totalMicros: string;
  unlockedMicros: string;
  pendingMicros: string;
  licenseCount: number;
};

export type DailyAllocationsCoverage = {
  state: "complete";
  basis: "completedAt-utc-day";
  fetchedAt: string;
  firstDate: string | null;
  lastDate: string | null;
  allocationCount: number;
};

export type DailyAllocations = {
  // NodeHub's agreed convention for synthetic account reads.
  source: "upstream" | "synthetic-fixture";
  daily: DailyAllocationDay[];
  coverage: DailyAllocationsCoverage;
  /**
   * True when `daily` is only the unique-license counts for days whose
   * allocation rows were fully read. Reward amounts in that payload are not
   * the account totals.
   */
  licensesOnly?: boolean;
};

const DAILY_ALLOCATION_SOURCES = new Set<string>(["upstream", "synthetic-fixture"]);
const MICROS_PATTERN = /^-?\d{1,32}$/;
// The provider pages allocations; a complete account history is days, not
// millions of rows, so a longer list is a contract violation rather than data.
const MAX_DAYS = 4000;
// The backend bounds one live scan at 200k allocation rows and answers it as
// bounded batches. The same ceiling applies to every number a batch reports, so
// a payload cannot describe a scan larger than the route is allowed to run.
const MAX_ALLOCATION_ROWS = 200000;
// The route reads at most eight provider pages of at most 500 rows each, so one
// batch can never describe more than 4000 allocation rows.
const MAX_BATCH_ALLOCATION_ROWS = 4000;
const MAX_BATCH_LICENSE_IDS = MAX_BATCH_ALLOCATION_ROWS;
const MAX_ALLOCATION_PAGE_SIZE = 500;
// Allocation ids are 128-char route identities; license ids use the read
// contract's own 180-char alphabet. Both are deduped, never rendered.
const ALLOCATION_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const LICENSE_ID_PATTERN = /^[A-Za-z0-9_-]{1,180}$/;
// A cursor anchor is a 64-character lowercase hex digest and nothing else.
const ALLOCATION_ANCHOR_PATTERN = /^[a-f0-9]{64}$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function micros(value: unknown): bigint | null {
  if (typeof value !== "string" || !MICROS_PATTERN.test(value)) return null;
  return parseMicros(value);
}

function dateOrNull(value: unknown): string | null | undefined {
  if (value === null) return null;
  return typeof value === "string" && utcDay(value) !== null ? value : undefined;
}

/**
 * Strict reader for the `/api/rewards/daily-allocations` payload. Returns null
 * for anything the chart cannot draw honestly: unparsable micros, a broken
 * `total = unlocked + pending` invariant, unsorted or duplicate days, a day
 * outside the declared complete window, a day after the read itself, or a
 * coverage claim that is not exactly complete. A partial coverage state is
 * rejected on purpose: callers then fall back to the provider daily-statistics
 * series instead of rendering a partial window as if it were whole.
 */
export function parseDailyAllocations(value: unknown): DailyAllocations | null {
  if (!isRecord(value)) return null;
  if (typeof value.source !== "string" || !DAILY_ALLOCATION_SOURCES.has(value.source)) return null;
  const rawDaily = value.daily;
  if (!Array.isArray(rawDaily) || rawDaily.length > MAX_DAYS) return null;
  const coverage = value.coverage;
  if (!isRecord(coverage)) return null;
  if (coverage.state !== "complete" || coverage.basis !== "completedAt-utc-day") return null;
  if (!Number.isSafeInteger(coverage.allocationCount) || (coverage.allocationCount as number) < 0) return null;
  if (typeof coverage.fetchedAt !== "string" || !Number.isFinite(Date.parse(coverage.fetchedAt))) return null;
  const fetchedAt = new Date(coverage.fetchedAt).toISOString();
  const fetchedDay = fetchedAt.slice(0, 10);
  const firstDate = dateOrNull(coverage.firstDate);
  const lastDate = dateOrNull(coverage.lastDate);
  if (firstDate === undefined || lastDate === undefined) return null;
  if ((firstDate === null) !== (lastDate === null)) return null;
  // A day list without a declared window cannot be zero-filled honestly.
  if (rawDaily.length > 0 && (firstDate === null || lastDate === null)) return null;
  if (firstDate !== null && lastDate !== null && firstDate > lastDate) return null;
  // The window is the account's retained history, so it ends on the read's own
  // UTC day even when nothing was rewarded that day, and it never reaches past
  // the read itself. An empty retained window is a complete zero history, not a
  // contract failure.
  if (lastDate !== null && lastDate > fetchedDay) return null;
  const allocationCount = coverage.allocationCount as number;
  // The declared window is drawn day by day, so its own span is bounded too:
  // two rows claiming a span of centuries would otherwise generate a series of
  // millions of zero days.
  if (firstDate !== null && lastDate !== null && (utcDay(lastDate)! - utcDay(firstDate)!) / DAY_MS + 1 > MAX_DAYS) return null;
  const daily: DailyAllocationDay[] = [];
  let previousDate: string | null = null;
  for (const entry of rawDaily) {
    if (!isRecord(entry)) return null;
    const date = typeof entry.date === "string" && utcDay(entry.date) !== null ? entry.date : null;
    if (date === null) return null;
    if (previousDate !== null && date <= previousDate) return null;
    if (firstDate !== null && lastDate !== null && (date < firstDate || date > lastDate)) return null;
    // A day that had not started when the read ran is a future claim.
    if (date > fetchedDay) return null;
    const totalMicros = micros(entry.totalMicros);
    const unlockedMicros = micros(entry.unlockedMicros);
    const pendingMicros = micros(entry.pendingMicros);
    if (totalMicros === null || unlockedMicros === null || pendingMicros === null) return null;
    if (totalMicros !== unlockedMicros + pendingMicros) return null;
    const licenseCount = entry.licenseCount;
    if (!Number.isSafeInteger(licenseCount) || (licenseCount as number) < 0 || (licenseCount as number) > allocationCount) return null;
    daily.push({
      date,
      totalMicros: entry.totalMicros as string,
      unlockedMicros: entry.unlockedMicros as string,
      pendingMicros: entry.pendingMicros as string,
      licenseCount: licenseCount as number,
    });
    previousDate = date;
  }
  return {
    source: value.source as DailyAllocations["source"],
    daily,
    coverage: {
      state: "complete",
      basis: "completedAt-utc-day",
      fetchedAt,
      firstDate,
      lastDate,
      allocationCount,
    },
  };
}

/**
 * One bounded batch of the account's allocation scan.
 *
 * The live route cannot answer a lifetime account in one request: the provider
 * charges a page limit per call, so the route walks the scan and returns one
 * batch at a time. A batch is a transport detail. It carries the ids of the
 * allocation rows it covered plus one aggregate row per UTC day it touched, and
 * only the merged, complete scan is ever published to a chart.
 */
export type DailyAllocationBatchRow = {
  date: string;
  totalMicros: string;
  unlockedMicros: string;
  pendingMicros: string;
  licenseIds: string[];
};

export type DailyAllocationBatch = {
  source: DailyAllocations["source"];
  kind: "allocation-batch";
  daily: DailyAllocationBatchRow[];
  allocationIds: string[];
  coverage: {
    state: "building" | "complete";
    basis: "completedAt-utc-day";
    fetchedAt: string;
    offset: number;
    nextOffset: number | null;
    anchor: string;
    pageSize: number;
    /** Cumulative rows read through this batch: `offset + allocationIds.length`. */
    allocationCount: number;
    /** Oldest UTC day touched by this batch. Null when the batch dated no rows. */
    oldestDay: string | null;
    /** Newest UTC day touched by this batch. Null when the batch dated no rows. */
    newestDay: string | null;
  };
};

/**
 * Strict reader for one batch. Returns null for anything that could make the
 * walk ambiguous: an unknown source, a non-increasing `nextOffset`, a page
 * larger than the route is allowed to return, duplicate allocation or license
 * ids, unsorted or future days, or amounts that do not add up.
 */
export function parseDailyAllocationBatch(value: unknown): DailyAllocationBatch | null {
  if (!isRecord(value)) return null;
  if (typeof value.source !== "string" || !DAILY_ALLOCATION_SOURCES.has(value.source)) return null;
  if (value.kind !== "allocation-batch") return null;
  const coverage = value.coverage;
  if (!isRecord(coverage)) return null;
  if (coverage.basis !== "completedAt-utc-day") return null;
  if (coverage.state !== "building" && coverage.state !== "complete") return null;
  const building = coverage.state === "building";
  if (typeof coverage.fetchedAt !== "string" || !Number.isFinite(Date.parse(coverage.fetchedAt))) return null;
  const fetchedAt = new Date(coverage.fetchedAt).toISOString();
  const fetchedDay = fetchedAt.slice(0, 10);
  const offset = coverage.offset;
  const pageSize = coverage.pageSize;
  const allocationCount = coverage.allocationCount;
  if (!Number.isSafeInteger(offset) || (offset as number) < 0 || (offset as number) > MAX_ALLOCATION_ROWS) return null;
  if (!Number.isSafeInteger(pageSize) || (pageSize as number) < 1 || (pageSize as number) > MAX_ALLOCATION_PAGE_SIZE) return null;
  if (!Number.isSafeInteger(allocationCount) || (allocationCount as number) < 0 || (allocationCount as number) > MAX_ALLOCATION_ROWS) return null;
  const nextOffset = coverage.nextOffset;
  if (building) {
    // A batch has to move the scan forward, or the walk never terminates.
    if (!Number.isSafeInteger(nextOffset) || (nextOffset as number) <= (offset as number) || (nextOffset as number) > MAX_ALLOCATION_ROWS) return null;
  } else if (nextOffset !== null) return null;
  if (typeof coverage.anchor !== "string" || !ALLOCATION_ANCHOR_PATTERN.test(coverage.anchor)) return null;
  const oldestDay = coverage.oldestDay === undefined || coverage.oldestDay === null ? null : dateOrNull(coverage.oldestDay);
  const newestDay = coverage.newestDay === undefined || coverage.newestDay === null ? null : dateOrNull(coverage.newestDay);
  if (oldestDay === undefined || newestDay === undefined) return null;
  if ((oldestDay === null) !== (newestDay === null)) return null;
  if (oldestDay !== null && newestDay !== null && oldestDay > newestDay) return null;

  const rawIds = value.allocationIds;
  if (!Array.isArray(rawIds) || rawIds.length > MAX_BATCH_ALLOCATION_ROWS) return null;
  const allocationIds: string[] = [];
  const seenIds = new Set<string>();
  for (const id of rawIds) {
    if (typeof id !== "string" || !ALLOCATION_ID_PATTERN.test(id) || seenIds.has(id)) return null;
    seenIds.add(id);
    allocationIds.push(id);
  }
  if (allocationIds.length > (allocationCount as number)) return null;

  const rawDaily = value.daily;
  if (!Array.isArray(rawDaily) || rawDaily.length > MAX_DAYS) return null;
  const daily: DailyAllocationBatchRow[] = [];
  let previousDate: string | null = null;
  let dailyLicenseCount = 0;
  for (const entry of rawDaily) {
    if (!isRecord(entry)) return null;
    const date = typeof entry.date === "string" && utcDay(entry.date) !== null ? entry.date : null;
    if (date === null) return null;
    if (previousDate !== null && date <= previousDate) return null;
    if (date > fetchedDay) return null;
    const totalMicros = micros(entry.totalMicros);
    const unlockedMicros = micros(entry.unlockedMicros);
    const pendingMicros = micros(entry.pendingMicros);
    if (totalMicros === null || unlockedMicros === null || pendingMicros === null) return null;
    if (totalMicros !== unlockedMicros + pendingMicros) return null;
    const rawLicenses = entry.licenseIds;
    if (!Array.isArray(rawLicenses) || rawLicenses.length > MAX_BATCH_LICENSE_IDS) return null;
    const licenseIds: string[] = [];
    const seenLicenses = new Set<string>();
    for (const id of rawLicenses) {
      if (typeof id !== "string" || !LICENSE_ID_PATTERN.test(id) || seenLicenses.has(id)) return null;
      seenLicenses.add(id);
      licenseIds.push(id);
    }
    // One allocation row contributes to one UTC day, so a batch can never claim
    // more per-day license entries than it read rows. This also keeps the
    // per-day license sets bounded by the rows actually returned.
    dailyLicenseCount += licenseIds.length;
    daily.push({
      date,
      totalMicros: entry.totalMicros as string,
      unlockedMicros: entry.unlockedMicros as string,
      pendingMicros: entry.pendingMicros as string,
      licenseIds,
    });
    previousDate = date;
  }
  if (dailyLicenseCount > allocationIds.length) return null;
  return {
    source: value.source as DailyAllocations["source"],
    kind: "allocation-batch",
    daily,
    allocationIds,
    coverage: {
      state: coverage.state,
      basis: "completedAt-utc-day",
      fetchedAt,
      offset: offset as number,
      nextOffset: building ? nextOffset as number : null,
      anchor: coverage.anchor,
      pageSize: pageSize as number,
      allocationCount: allocationCount as number,
      oldestDay,
      newestDay,
    },
  };
}

export type DailyAllocationScan = {
  /**
   * Folds one batch in and reports whether the walk is still one coherent scan.
   * A false result is final: the caller must not request another batch, so a
   * repeated or malformed cursor cannot make the walk fetch unbounded rows.
   */
  accept(batch: DailyAllocationBatch): boolean;
  /** Allocation rows accepted so far, against the route's own 200k ceiling. */
  readonly rows: number;
  /** The merged report, or null while the scan has not completed. */
  finish(): DailyAllocations | null;
  /**
   * Unique license counts for days already fully read. Null until a
   * newest-first walk has moved past at least one day. Reward amounts in the
   * result are not account totals.
   */
  provenLicenses(): DailyAllocations | null;
  /** Oldest day that may still gain rows. Null before the first dated batch. */
  frontierDay(): string | null;
};

/**
 * Incremental, fail-closed merge of one account's allocation batches.
 *
 * Every check happens as a batch arrives rather than at the end, because the
 * walk drives real requests: an offset that stops making progress, a changed
 * anchor or read instant, a row count that disagrees with the ids in the batch,
 * an id seen twice, or more rows than the route may scan all stop the walk
 * immediately. Days are summed as integers and licenses are unioned, so a
 * license that earns twice in one UTC day still counts once, and batches cannot
 * double count pending. `finish` only answers for a completed scan; a partial
 * walk has no report to publish.
 */
export function createDailyAllocationScan(): DailyAllocationScan {
  const totals = new Map<string, { totalMicros: bigint; unlockedMicros: bigint; pendingMicros: bigint; licenseIds: Set<string> }>();
  const seenAllocations = new Set<string>();
  let opened = false;
  let stalled = false;
  let completed = false;
  let source: DailyAllocations["source"] = "upstream";
  let anchor = "";
  let fetchedAt = "";
  let pageSize = 0;
  let expectedOffset = 0;
  let rows = 0;
  let monotonic = true;
  let frontier: string | null = null;
  const sealed = new Set<string>();
  const nextDay = (date: string) => new Date(Date.parse(`${date}T00:00:00.000Z`) + DAY_MS).toISOString().slice(0, 10);
  const reject = () => {
    stalled = true;
    return false;
  };
  return {
    get rows() {
      return rows;
    },
    accept(batch) {
      const coverage = batch.coverage;
      if (stalled || completed) return false;
      if (!opened) {
        // The walk always starts at the head of the scan.
        if (coverage.offset !== 0) return reject();
        opened = true;
        source = batch.source;
        anchor = coverage.anchor;
        fetchedAt = coverage.fetchedAt;
        pageSize = coverage.pageSize;
      } else if (batch.source !== source || coverage.anchor !== anchor || coverage.fetchedAt !== fetchedAt || coverage.pageSize !== pageSize) {
        // One read has one identity: a batch that changed the anchor, the read
        // instant it classifies pending against, or its page size is a different
        // scan and cannot be merged into this one.
        return reject();
      }
      if (coverage.offset !== expectedOffset) return reject();
      // `allocationCount` is cumulative: the offset this batch starts at plus
      // the rows it just read. Anything else is a torn scan.
      if (coverage.allocationCount !== coverage.offset + batch.allocationIds.length) return reject();
      // A building batch has to hand back exactly the offset that follows the
      // rows it just reported, or the next request would re-read or skip rows.
      if (coverage.state === "building" && coverage.nextOffset !== coverage.offset + batch.allocationIds.length) return reject();
      for (const id of batch.allocationIds) {
        // An allocation row read twice means the scan is not a single pass.
        if (seenAllocations.has(id)) return reject();
        seenAllocations.add(id);
      }
      rows += batch.allocationIds.length;
      if (rows > MAX_ALLOCATION_ROWS) return reject();
      for (const row of batch.daily) {
        const day = totals.get(row.date) ?? { totalMicros: 0n, unlockedMicros: 0n, pendingMicros: 0n, licenseIds: new Set<string>() };
        day.totalMicros += parseMicros(row.totalMicros) ?? 0n;
        day.unlockedMicros += parseMicros(row.unlockedMicros) ?? 0n;
        day.pendingMicros += parseMicros(row.pendingMicros) ?? 0n;
        for (const id of row.licenseIds) day.licenseIds.add(id);
        totals.set(row.date, day);
      }
      if (coverage.nextOffset !== null) expectedOffset = coverage.nextOffset;
      if (coverage.state === "complete") completed = true;
      const oldest = coverage.oldestDay;
      const newest = coverage.newestDay;
      if (monotonic && oldest && newest) {
        if (frontier !== null && newest > frontier) {
          monotonic = false;
          sealed.clear();
        } else {
          let maxSeen = oldest;
          for (const date of totals.keys()) if (date > maxSeen) maxSeen = date;
          for (let cursor = nextDay(oldest); cursor <= maxSeen; cursor = nextDay(cursor)) sealed.add(cursor);
          if (frontier !== null && oldest < frontier) {
            sealed.add(frontier);
            for (let cursor = nextDay(oldest); cursor < frontier; cursor = nextDay(cursor)) sealed.add(cursor);
          }
          frontier = oldest;
        }
      }
      return true;
    },
    finish() {
      if (!opened || !completed) return null;
      const fetchedDay = fetchedAt.slice(0, 10);
      const dates = [...totals.keys()].sort();
      // The scan's own UTC day is the last day it can prove. A scan with no rows
      // is one complete zero day, not an absent series, so the chart still shows
      // today instead of an empty card.
      return parseDailyAllocations({
        source,
        daily: dates.map(date => {
          const day = totals.get(date)!;
          return {
            date,
            totalMicros: day.totalMicros.toString(),
            unlockedMicros: day.unlockedMicros.toString(),
            pendingMicros: day.pendingMicros.toString(),
            licenseCount: day.licenseIds.size,
          };
        }),
        coverage: {
          state: "complete",
          basis: "completedAt-utc-day",
          fetchedAt,
          firstDate: dates[0] ?? fetchedDay,
          lastDate: fetchedDay,
          allocationCount: rows,
        },
      });
    },
    provenLicenses() {
      if (!opened || completed || !monotonic || sealed.size === 0) return null;
      const dates = [...sealed].sort();
      const parsed = parseDailyAllocations({
        source,
        daily: dates.map(date => {
          const day = totals.get(date);
          return {
            date,
            totalMicros: "0",
            unlockedMicros: "0",
            pendingMicros: "0",
            licenseCount: day ? day.licenseIds.size : 0,
          };
        }),
        coverage: {
          state: "complete",
          basis: "completedAt-utc-day",
          fetchedAt,
          firstDate: dates[0],
          lastDate: dates.at(-1),
          allocationCount: rows,
        },
      });
      return parsed ? { ...parsed, licensesOnly: true } : null;
    },
    frontierDay() {
      return monotonic ? frontier : null;
    },
  };
}

/** Closed days kept from the last scan. Long enough for the 30D chart. */
export const LICENSE_COUNT_LOOKBACK_DAYS = 31;

export function shiftUtcDay(date: string, days: number) {
  return new Date(Date.parse(`${date}T00:00:00.000Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/**
 * Where a newest-first walk can stop. A cache that already holds yesterday
 * only needs today re-read. Otherwise the walk covers the lookback window.
 */
export function licenseCountStopBefore(today: string, cachedDates: readonly string[]) {
  const yesterday = shiftUtcDay(today, -1);
  if (cachedDates.includes(yesterday)) return today;
  return shiftUtcDay(today, -(LICENSE_COUNT_LOOKBACK_DAYS - 1));
}

/** Closed days restored from this browser. The open UTC day is never cached. */
export function cachedLicenseAllocations(days: readonly { date: string; licenseCount: number }[], fetchedAt: string): DailyAllocations | null {
  const closed = days.filter(day => day.date < fetchedAt.slice(0, 10) && Number.isSafeInteger(day.licenseCount) && day.licenseCount >= 0);
  if (!closed.length) return null;
  const unique = new Map<string, number>();
  for (const day of closed) unique.set(day.date, day.licenseCount);
  const daily = [...unique.entries()].sort(([left], [right]) => left.localeCompare(right));
  const allocationCount = daily.reduce((max, [, count]) => Math.max(max, count), daily.length);
  const parsed = parseDailyAllocations({
    source: "upstream",
    daily: daily.map(([date, licenseCount]) => ({ date, totalMicros: "0", unlockedMicros: "0", pendingMicros: "0", licenseCount })),
    coverage: {
      state: "complete",
      basis: "completedAt-utc-day",
      fetchedAt,
      firstDate: daily[0][0],
      lastDate: daily.at(-1)![0],
      allocationCount,
    },
  });
  return parsed ? { ...parsed, licensesOnly: true } : null;
}

/** Cached closed days plus a newer read. A full allocation report replaces the cache. */
export function mergeLicenseCountDays(base: DailyAllocations | null, incoming: DailyAllocations): DailyAllocations {
  if (!incoming.licensesOnly) return incoming;
  const byDate = new Map<string, DailyAllocationDay>();
  for (const day of base?.daily ?? []) byDate.set(day.date, day);
  for (const day of incoming.daily) byDate.set(day.date, day);
  const daily = [...byDate.values()].sort((left, right) => left.date.localeCompare(right.date));
  return {
    source: incoming.source,
    licensesOnly: true,
    daily,
    coverage: {
      ...incoming.coverage,
      firstDate: daily[0]?.date ?? incoming.coverage.firstDate,
      lastDate: daily.at(-1)?.date ?? incoming.coverage.lastDate,
    },
  };
}

export type DailyAllocationPoint = {
  date: string;
  totalMicros: bigint;
  unlockedMicros: bigint;
  pendingMicros: bigint;
  licenseCount: number;
  /** The UTC day that was still open when the read was taken. */
  soFar: boolean;
};

export type DailyAllocationSeries = {
  points: DailyAllocationPoint[];
  /** Proven complete window; days inside it are zero when no allocation exists. */
  startDate: string | null;
  endDate: string | null;
  soFarDate: string | null;
  /** Total pending inside the window as a positive stack contribution. */
  pendingMicros: bigint;
  /** Days with a pending amount that cannot sit on top of the unlocked part. */
  unstackableDates: string[];
};

export const EMPTY_DAILY_ALLOCATION_SERIES: DailyAllocationSeries = Object.freeze({
  points: [],
  startDate: null,
  endDate: null,
  soFarDate: null,
  pendingMicros: 0n,
  unstackableDates: [],
});

/**
 * Pending can only sit on top of the unlocked bar when both parts are on the
 * positive side of the axis. A signed day (a reversed or adjusted allocation)
 * keeps both values in the data but cannot be drawn as one honest stack.
 */
export function pendingStackable(point: Pick<DailyAllocationPoint, "unlockedMicros" | "pendingMicros">) {
  return point.pendingMicros > 0n && point.unlockedMicros >= 0n;
}

/**
 * Turns the returned days into a continuous series inside the covered window.
 *
 * Complete coverage means a day inside `coverage.firstDate..lastDate` with no
 * allocation really earned nothing, so it becomes an explicit zero. Nothing
 * outside that window is invented: the window is the only known range.
 *
 * `soFar` marks the read's own UTC day rather than any later day: the covered
 * window ends when the scan ran, and a fixture read can be older than the
 * browser session that renders it. That day comes from the payload's validated
 * `coverage.fetchedAt` alone — a chart never labels a day "so far" from the
 * browser clock, which can sit in a different day entirely from the scan.
 */
export function buildDailyAllocationSeries(allocations: DailyAllocations | null | undefined): DailyAllocationSeries {
  if (!allocations) return EMPTY_DAILY_ALLOCATION_SERIES;
  const byDate = new Map(allocations.daily.map(day => [day.date, day]));
  const first = allocations.coverage.firstDate ?? allocations.daily[0]?.date ?? null;
  const last = allocations.coverage.lastDate ?? allocations.daily.at(-1)?.date ?? null;
  const start = first === null ? null : utcDay(first);
  const end = last === null ? null : utcDay(last);
  if (start === null || end === null || end < start) return EMPTY_DAILY_ALLOCATION_SERIES;
  const observedDay = utcDay(allocations.coverage.fetchedAt.slice(0, 10));
  const points: DailyAllocationPoint[] = [];
  let pendingMicros = 0n;
  const unstackableDates: string[] = [];
  for (let day = start; day <= end; day += DAY_MS) {
    const date = new Date(day).toISOString().slice(0, 10);
    const entry = byDate.get(date);
    const soFar = observedDay !== null && day === observedDay;
    const point: DailyAllocationPoint = entry
      ? {
        date,
        totalMicros: parseMicros(entry.totalMicros) ?? 0n,
        unlockedMicros: parseMicros(entry.unlockedMicros) ?? 0n,
        pendingMicros: parseMicros(entry.pendingMicros) ?? 0n,
        licenseCount: entry.licenseCount,
        soFar,
      }
      : { date, totalMicros: 0n, unlockedMicros: 0n, pendingMicros: 0n, licenseCount: 0, soFar };
    if (point.pendingMicros > 0n) pendingMicros += point.pendingMicros;
    if (point.pendingMicros !== 0n && !pendingStackable(point)) unstackableDates.push(date);
    points.push(point);
  }
  return {
    points,
    startDate: points[0]?.date ?? null,
    endDate: points.at(-1)?.date ?? null,
    soFarDate: points.find(point => point.soFar)?.date ?? null,
    pendingMicros,
    unstackableDates,
  };
}

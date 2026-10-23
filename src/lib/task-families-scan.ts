import { BffClientError, readEnvelope, type ReadEnvelope } from "./bff-client.ts";
import { parseDailyAllocationBatch, type DailyAllocationBatch } from "./daily-allocations.ts";
import { CLI_TASK_KEY, TELEMETRY_TASK_KEY, taskFamily, type TaskFamily } from "./task-families.ts";

/**
 * Account-wide task-family totals built from the same bounded allocation walk
 * the daily rewards report uses.
 *
 * The Tasks page's own allocation read is one provider page, so a family that
 * is not on that page never appears. The provider's client reads the same table
 * page by page (`pageSize: 500`, ten at a time); NodeHub already has that walk
 * as the `/api/rewards/daily-allocations` batch protocol, which is a separate
 * route, the account's own row scan, and a transport that returns one bounded
 * batch per request. This module reuses it instead of adding a second scan: each
 * batch now also carries a per-family split of the same rows, and the client
 * folds those splits as they arrive.
 *
 * Only the provider's own `taskKey` crosses the wire, never its metadata; the
 * label is resolved here with the same resolver the task list uses, so the two
 * surfaces cannot disagree. A family with no rows is never reported as a zero
 * family, a repeated or drifting batch stops the walk before the next request,
 * and `finish` only answers for a walk the route itself declared complete.
 */
export const TASK_FAMILY_SCAN_ROUTE = "/api/rewards/daily-allocations";

// Mirrors of the route's own bounds. A payload cannot describe a walk larger
// than the route is allowed to run, and a partial walk is never published as a
// smaller account.
const MAX_ALLOCATION_ROWS = 200000;
const MAX_FAMILIES = 200;
const MAX_FAMILY_LICENSE_IDS = 4000;
const MICROS_PATTERN = /^-?\d{1,32}$/;
const LICENSE_ID_PATTERN = /^[A-Za-z0-9_-]{1,180}$/;
const MAX_KEY_LENGTH = 96;
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
// One deadline covers the head read, every batch, and the single retry, so a
// retried walk can never spend more than fifteen minutes in total. Exhausting
// either bound fails the read rather than shortening the answer.
const MAX_SCAN_MS = 900000;
const MAX_BATCHES = 10000;
const READ_TIMEOUT_MS = 120000;
// Retrying only helps when the server rejected the walk itself: the read instant
// aged out, drifted, or a head changed under a stateless continuation.
const RETRY_CODES = new Set(["DAILY_ALLOCATIONS_ASOF_STALE", "DAILY_ALLOCATIONS_ASOF_FUTURE", "DAILY_ALLOCATIONS_DRIFT"]);

export type TaskFamilyBatchRow = {
  /** The provider's own key; `null` is the baseline Extended Telemetry family. */
  key: string | null;
  allocationCount: number;
  totalMicros: string;
  /** Future-`availableAt` portion of `totalMicros`. Null when this batch did not report the split. */
  pendingMicros: string | null;
  pendingCount: number | null;
  licenseIds: string[];
};

/** One validated batch: the shared walk envelope plus its family split. */
export type TaskFamilyBatch = {
  envelope: DailyAllocationBatch;
  families: TaskFamilyBatchRow[];
  /** Earliest future unlock in this batch. Null means none. Undefined means the batch did not report it. */
  nextUnlockAt?: string | null;
};

export type TaskFamilyTotal = {
  family: TaskFamily;
  allocationCount: number;
  /** Summed as an integer; never rounded or converted to a float. */
  totalMicros: bigint;
  /** Null when any merged batch omitted the pending split. Earned is total minus pending. */
  pendingMicros: bigint | null;
  pendingCount: number | null;
  licenseCount: number;
};

export type TaskFamilyTotals = {
  source: "upstream" | "synthetic-fixture";
  /** The single observation instant the whole walk is classified against. */
  fetchedAt: string;
  allocationCount: number;
  batches: number;
  /** Earliest future unlock across the walk. Null when every batch reported none. Undefined when a batch omitted it. */
  nextUnlockAt?: string | null;
  families: TaskFamilyTotal[];
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function validKey(value: unknown): value is string | null {
  if (value === null) return true;
  return typeof value === "string" && value.length > 0 && value.length <= MAX_KEY_LENGTH && !CONTROL_CHARACTERS.test(value);
}

/**
 * Strict reader for one batch's family split. The shared walk envelope is
 * validated by `parseDailyAllocationBatch` first, so this only has to prove the
 * split is well formed and complete: one entry per distinct key, integer
 * micros, unique license identities, and a per-family count that adds up to the
 * rows the batch covered. A split that does not account for every row means the
 * family totals would under-report, so it is rejected rather than merged.
 */
export function parseTaskFamilyBatch(value: unknown): TaskFamilyBatch | null {
  const envelope = parseDailyAllocationBatch(value);
  if (!envelope) return null;
  const rawFamilies = (value as Record<string, unknown>).families;
  if (!Array.isArray(rawFamilies) || rawFamilies.length > MAX_FAMILIES) return null;
  const families: TaskFamilyBatchRow[] = [];
  const seenKeys = new Set<string | null>();
  for (const entry of rawFamilies) {
    if (!isRecord(entry)) return null;
    if (!validKey(entry.key)) return null;
    if (seenKeys.has(entry.key)) return null;
    seenKeys.add(entry.key);
    const allocationCount = entry.allocationCount;
    if (!Number.isSafeInteger(allocationCount) || (allocationCount as number) < 1 || (allocationCount as number) > envelope.allocationIds.length) return null;
    const totalMicros = entry.totalMicros;
    if (typeof totalMicros !== "string" || !MICROS_PATTERN.test(totalMicros)) return null;
    const rawLicenses = entry.licenseIds;
    if (!Array.isArray(rawLicenses) || rawLicenses.length > MAX_FAMILY_LICENSE_IDS) return null;
    const licenseIds: string[] = [];
    const seenLicenses = new Set<string>();
    for (const id of rawLicenses) {
      if (typeof id !== "string" || !LICENSE_ID_PATTERN.test(id) || seenLicenses.has(id)) return null;
      seenLicenses.add(id);
      licenseIds.push(id);
    }
    // Distinct-license identities can never outnumber the rows in the family.
    if (licenseIds.length > (allocationCount as number)) return null;
    let pendingMicros: string | null = null;
    let pendingCount: number | null = null;
    if (entry.pendingMicros !== undefined || entry.pendingCount !== undefined) {
      if (typeof entry.pendingMicros !== "string" || !MICROS_PATTERN.test(entry.pendingMicros)) return null;
      if (!Number.isSafeInteger(entry.pendingCount) || (entry.pendingCount as number) < 0 || (entry.pendingCount as number) > (allocationCount as number)) return null;
      if ((entry.pendingCount as number) === 0 && entry.pendingMicros !== "0") return null;
      pendingMicros = entry.pendingMicros;
      pendingCount = entry.pendingCount as number;
    }
    families.push({ key: entry.key, allocationCount: allocationCount as number, totalMicros, pendingMicros, pendingCount, licenseIds });
  }
  const coveredRows = families.reduce((total, family) => total + family.allocationCount, 0);
  // Every row the batch read belongs to exactly one family, so the split has to
  // account for all of them. Fewer is a silently short total; more is a lie.
  if (coveredRows !== envelope.allocationIds.length) return null;
  let nextUnlockAt: string | null | undefined;
  if (!("nextUnlockAt" in (value as Record<string, unknown>))) nextUnlockAt = undefined;
  else if ((value as Record<string, unknown>).nextUnlockAt === null) nextUnlockAt = null;
  else if (typeof (value as Record<string, unknown>).nextUnlockAt === "string" && Number.isFinite(Date.parse((value as Record<string, unknown>).nextUnlockAt as string))) nextUnlockAt = new Date((value as Record<string, unknown>).nextUnlockAt as string).toISOString();
  else return null;
  return { envelope, families, nextUnlockAt };
}

export type TaskFamilyScan = {
  /** Folds one batch in; a false result is final and stops the walk. */
  accept(batch: TaskFamilyBatch): boolean;
  /** Allocation rows accepted so far, against the route's own 200k ceiling. */
  readonly rows: number;
  /** The merged account-wide totals, or null while the walk is incomplete. */
  finish(): TaskFamilyTotals | null;
};

function familyRank(family: TaskFamily) {
  // The page's own default is Caller ID Testing first, then the baseline
  // Telemetry family; an unfamiliar key is listed last so it never leads.
  if (family.key === CLI_TASK_KEY) return 0;
  if (family.key === TELEMETRY_TASK_KEY) return 1;
  return family.known ? 2 : 3;
}

/** The family list order the page renders and the tests assert. */
export function compareTaskFamilies(left: TaskFamilyTotal, right: TaskFamilyTotal): number {
  const rank = familyRank(left.family) - familyRank(right.family);
  return rank !== 0 ? rank : left.family.label.localeCompare(right.family.label);
}

/**
 * Incremental, fail-closed merge of one account's family batches.
 *
 * The checks mirror `createDailyAllocationScan`: an offset that stops making
 * progress, a changed anchor or read instant, a page size that moved, a row
 * count that disagrees with the ids, an id read twice, or more rows than the
 * route may scan all stop the walk immediately. Totals are summed as integers
 * and license identities are unioned, so a license that earns twice in one
 * family still counts once and batches cannot double count.
 */
export function createTaskFamilyScan(): TaskFamilyScan {
  const totals = new Map<string | null, { allocationCount: number; totalMicros: bigint; pendingMicros: bigint; pendingCount: number; pendingKnown: boolean; licenseIds: Set<string> }>();
  let nextUnlockAt: string | null | undefined = null;
  let nextUnlockKnown = true;
  const seenAllocations = new Set<string>();
  let opened = false;
  let stalled = false;
  let completed = false;
  let source: TaskFamilyTotals["source"] = "upstream";
  let anchor = "";
  let fetchedAt = "";
  let pageSize = 0;
  let expectedOffset = 0;
  let rows = 0;
  let batches = 0;
  const reject = () => {
    stalled = true;
    return false;
  };
  return {
    get rows() {
      return rows;
    },
    accept(batch) {
      const coverage = batch.envelope.coverage;
      if (stalled || completed) return false;
      if (!opened) {
        if (coverage.offset !== 0) return reject();
        opened = true;
        source = batch.envelope.source;
        anchor = coverage.anchor;
        fetchedAt = coverage.fetchedAt;
        pageSize = coverage.pageSize;
      } else if (batch.envelope.source !== source || coverage.anchor !== anchor || coverage.fetchedAt !== fetchedAt || coverage.pageSize !== pageSize) {
        // One walk has one identity: a batch that changed the anchor, the read
        // instant it classifies against, or its page size belongs to another
        // scan and cannot be merged into this one.
        return reject();
      }
      if (coverage.offset !== expectedOffset) return reject();
      if (coverage.allocationCount !== coverage.offset + batch.envelope.allocationIds.length) return reject();
      if (coverage.state === "building" && coverage.nextOffset !== coverage.offset + batch.envelope.allocationIds.length) return reject();
      const coveredRows = batch.families.reduce((total, family) => total + family.allocationCount, 0);
      if (coveredRows !== batch.envelope.allocationIds.length) return reject();
      for (const id of batch.envelope.allocationIds) {
        if (seenAllocations.has(id)) return reject();
        seenAllocations.add(id);
      }
      rows += batch.envelope.allocationIds.length;
      if (rows > MAX_ALLOCATION_ROWS) return reject();
      if (batch.nextUnlockAt === undefined) nextUnlockKnown = false;
      else if (batch.nextUnlockAt !== null) {
        if (nextUnlockAt === null || batch.nextUnlockAt < nextUnlockAt) nextUnlockAt = batch.nextUnlockAt;
      }
      for (const row of batch.families) {
        const bucket = totals.get(row.key) ?? { allocationCount: 0, totalMicros: 0n, pendingMicros: 0n, pendingCount: 0, pendingKnown: true, licenseIds: new Set<string>() };
        bucket.allocationCount += row.allocationCount;
        bucket.totalMicros += BigInt(row.totalMicros);
        if (row.pendingMicros === null || row.pendingCount === null) bucket.pendingKnown = false;
        else {
          bucket.pendingMicros += BigInt(row.pendingMicros);
          bucket.pendingCount += row.pendingCount;
        }
        for (const id of row.licenseIds) bucket.licenseIds.add(id);
        totals.set(row.key, bucket);
      }
      batches += 1;
      if (coverage.nextOffset !== null) expectedOffset = coverage.nextOffset;
      if (coverage.state === "complete") completed = true;
      return true;
    },
    finish() {
      if (!opened || !completed) return null;
      const families: TaskFamilyTotal[] = [...totals.entries()].map(([key, bucket]) => ({
        family: taskFamily(key),
        allocationCount: bucket.allocationCount,
        totalMicros: bucket.totalMicros,
        pendingMicros: bucket.pendingKnown ? bucket.pendingMicros : null,
        pendingCount: bucket.pendingKnown ? bucket.pendingCount : null,
        licenseCount: bucket.licenseIds.size,
      }));
      families.sort(compareTaskFamilies);
      return { source, fetchedAt, allocationCount: rows, batches, nextUnlockAt: nextUnlockKnown ? nextUnlockAt : undefined, families };
    },
  };
}

/**
 * The one coverage sentence the page states about the walk. It names how many
 * allocations were actually read rather than implying a whole-account ranking,
 * and it never claims calls or trends the provider contract does not return.
 */
export function taskFamilyCoverageLabel(totals: Pick<TaskFamilyTotals, "allocationCount">): string {
  const n = totals.allocationCount.toLocaleString();
  return `Account-wide across the most recent ${n} allocation${totals.allocationCount === 1 ? "" : "s"}`;
}

/**
 * Walk the account's allocations until the route reports the scan complete, then
 * publish the merged family totals and nothing else. A failed, drifting,
 * duplicated, or timed-out walk is an error the caller falls back from, never a
 * partial account drawn as if it were whole. Batches are fetched one bounded
 * request at a time, so a large account never runs a whole history inside one
 * invocation.
 */
export async function getTaskFamilyTotals(fetcher: typeof fetch = fetch, signal?: AbortSignal, onDiscovered?: (families: TaskFamily[]) => void): Promise<ReadEnvelope<TaskFamilyTotals>> {
  const deadline = Date.now() + MAX_SCAN_MS;
  const budget = () => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new BffClientError("TASK_FAMILIES_TIMEOUT", 504);
    return Math.min(READ_TIMEOUT_MS, remaining);
  };
  // A batch is only usable when the envelope itself is healthy: a batch body
  // inside a degraded envelope would otherwise be merged and republished under
  // the opening envelope's `ok` state, hiding a source that stopped answering.
  const envelopeOk = (envelope: ReadEnvelope<unknown>) => envelope.state === "ok" && envelope.sources.every(source => source.state === "ok");
  const walk = async () => {
    const discovered = new Map<string, TaskFamily>();
    const opening = await readEnvelope<unknown>(TASK_FAMILY_SCAN_ROUTE, fetcher, signal, budget());
    // A gated or disabled read is a structured unavailable envelope: keep it, so
    // the page falls back to the page-scoped view instead of erroring.
    if (opening.data === null) return opening as unknown as ReadEnvelope<TaskFamilyTotals>;
    if (!envelopeOk(opening)) throw new BffClientError("TASK_FAMILIES_INCOMPLETE", 503, opening.requestId);
    const scan = createTaskFamilyScan();
    let requestId = opening.requestId;
    let raw = opening.data;
    for (let count = 0; ; count += 1) {
      const batch = parseTaskFamilyBatch(raw);
      if (!batch || !scan.accept(batch)) throw new BffClientError("TASK_FAMILIES_INVALID", 502, requestId);
      for (const row of batch.families) {
        const family = taskFamily(row.key);
        discovered.set(family.key, family);
      }
      if (!signal?.aborted) onDiscovered?.([...discovered.values()]);
      if (batch.envelope.coverage.state === "complete") break;
      if (count + 1 >= MAX_BATCHES) throw new BffClientError("TASK_FAMILIES_TOO_LARGE", 504, requestId);
      const query = new URLSearchParams({
        offset: String(batch.envelope.coverage.nextOffset),
        anchor: batch.envelope.coverage.anchor,
        asOf: batch.envelope.coverage.fetchedAt,
        pageSize: String(batch.envelope.coverage.pageSize),
      });
      const next = await readEnvelope<unknown>(`${TASK_FAMILY_SCAN_ROUTE}?${query.toString()}`, fetcher, signal, budget());
      if (next.data === null || !envelopeOk(next)) throw new BffClientError("TASK_FAMILIES_INCOMPLETE", 503, next.requestId);
      requestId = next.requestId;
      raw = next.data;
    }
    const merged = scan.finish();
    if (!merged) throw new BffClientError("TASK_FAMILIES_INVALID", 502, requestId);
    return { ...opening, data: merged } as ReadEnvelope<TaskFamilyTotals>;
  };
  try {
    return await walk();
  } catch (error) {
    if (error instanceof BffClientError && RETRY_CODES.has(error.code) && !signal?.aborted && Date.now() < deadline) {
      return await walk();
    }
    throw error;
  }
}

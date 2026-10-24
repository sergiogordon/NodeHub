import { ProviderError } from "./provider-http.mjs";
import { MAX_ALLOCATION_PAGE_SIZE } from "./read-contracts.mjs";

/**
 * Per-UTC-day earning licenses and reward value, built from the account's own
 * `rewards_get_allocations` rows.
 *
 * This is deliberately its own route and its own scan. The rolling fleet count
 * at `/api/statistics/earning-licenses` reads the performance table under a
 * membership-coverage gate; a per-day series reads allocation rows, has
 * different failure modes, and must never be able to take that route down.
 *
 * The row semantics are the ones U-Dash publishes and the investigation doc
 * recorded:
 * - the day of an allocation is `completedAt`, normalized to its UTC date;
 *   `createdAt` is never a fallback because its meaning is unverified;
 * - a license counts once per day, and only for a positive amount;
 * - pending is `availableAt` ahead of the observation, everything else is
 *   unlocked, and `total = unlocked + pending` holds by construction.
 *
 * Everything a complete answer cannot honestly place fails closed with an error
 * and no data, because a shorter day series is not a smaller truth: a missing
 * day reads as a real zero on the chart.
 */
export const DAILY_ALLOCATIONS_ROUTE = "/api/rewards/daily-allocations";

const BASIS = "completedAt-utc-day";
const SOURCE_ID = "rewards.allocations";

// The scan owns one page size from its first read to its last: the first read
// asks for the widest allocation page the provider is known to serve and keeps
// whatever that read proves. A scan ends only on an explicit empty page; a short
// page is never read as the end of the account.
const PROBE_PAGE_SIZE = MAX_ALLOCATION_PAGE_SIZE;
const PAGE_CONCURRENCY = 4;
// A complete history is what this route promises, so the row bound has to clear
// a lifetime of allocations rather than a window of them. The request bound is
// the other half of the same budget: at a 500-row page and four reads per round
// it admits the row ceiling and then fails closed with a named error instead of
// walking on. A runtime with a lower subrequest ceiling fails at the runtime
// with the same effect - an unavailable day series, never a truncated one.
const MAX_ALLOCATIONS = 200000;
const MAX_SCAN_REQUESTS = 420;
const MAX_DURATION_MS = 120000;
const DAY_MS = 86400000;
// One account holds a handful of task families; a long tail of distinct keys is
// a provider change rather than data, so the scan fails closed instead of
// publishing an unbounded label list to the client.
const MAX_TASK_FAMILIES = 200;

/**
 * The live route answers with bounded batches instead of one whole-scan
 * payload. A lifetime account is far more provider rows than one invocation may
 * read (the Worker's free plan allows 50 subrequests per request), so each
 * request walks a bounded window of the scan and hands back the cursor for the
 * next one. Nothing is cached between batches: the cursor is the whole state, so
 * two accounts can never share a batch.
 */
export const DAILY_ALLOCATIONS_BATCH_KIND = "allocation-batch";
// Provider pages read for rows inside one batch. The head read, the head
// re-read that detects drift, and a short-page confirmation sit outside this
// count; the whole request is capped at DAILY_ALLOCATIONS_MAX_BATCH_READS.
export const DAILY_ALLOCATIONS_MAX_BATCH_PAGES = 8;
export const DAILY_ALLOCATIONS_MAX_BATCH_READS = 12;
export const DAILY_ALLOCATIONS_MAX_ROWS = MAX_ALLOCATIONS;
// One observation instant labels a whole walk, so a cursor older than this is
// stale and the client restarts against a fresh head rather than merging two
// observations into one series.
export const DAILY_ALLOCATIONS_MAX_ASOF_AGE_MS = 900000;
// The fixture walks the same protocol at a deliberately small size, so a local
// check exercises the client's coordinator instead of a one-shot answer.
export const DAILY_ALLOCATIONS_FIXTURE_PAGE_SIZE = 2;
export const DAILY_ALLOCATIONS_FIXTURE_MAX_PAGES = 2;

function fail(code, status = 502) {
  throw new ProviderError(code, status);
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const OFFSET_TIMESTAMP = /^\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:[Zz]|[+-]\d{2}:\d{2})$/;
const WALL_CLOCK = /^(\d{4}-\d{2}-\d{2})[Tt](\d{2}):(\d{2})(?::(\d{2}))?/;

function offsetMinutes(value) {
  if (/[Zz]$/.test(value)) return 0;
  const match = /([+-])(\d{2}):(\d{2})$/.exec(value);
  return (match[1] === "-" ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3]));
}

/**
 * Parse a provider timestamp as an absolute instant in milliseconds, or null
 * when the value is not a well-formed ISO-8601 instant.
 *
 * Two shapes are deliberately rejected:
 * - a date-time with no offset, which JavaScript would read in the runtime's own
 *   zone, so the same row would land on a different UTC day in a different
 *   place;
 * - a date that does not exist, such as `2026-02-30`, which `Date.parse`
 *   silently rolls forward instead of refusing.
 *
 * A date-only value is accepted: ISO-8601 defines it as UTC midnight.
 */
export function parseInstant(value) {
  if (typeof value !== "string" || value.length === 0) return null;
  if (DATE_ONLY.test(value)) {
    const milliseconds = Date.parse(value);
    return Number.isFinite(milliseconds) && new Date(milliseconds).toISOString().slice(0, 10) === value ? milliseconds : null;
  }
  const wallClock = WALL_CLOCK.exec(value);
  if (!wallClock || !OFFSET_TIMESTAMP.test(value)) return null;
  const milliseconds = Date.parse(value);
  if (!Number.isFinite(milliseconds)) return null;
  // `Date.parse` accepts 2026-02-30T10:00:00Z and silently returns March 2, so
  // the calendar date and time are compared back against the parsed instant.
  const expected = `${wallClock[1]}T${wallClock[2]}:${wallClock[3]}:${wallClock[4] ?? "00"}`;
  const roundTrip = new Date(milliseconds + offsetMinutes(value) * 60000).toISOString().slice(0, 19);
  return roundTrip === expected ? milliseconds : null;
}

export function utcDayOf(milliseconds) {
  return new Date(milliseconds).toISOString().slice(0, 10);
}

/**
 * The UTC calendar day of a provider timestamp, or null when the value cannot
 * be read as an absolute instant. A value carrying an offset is converted,
 * never sliced: `2026-09-10T23:30:00-05:00` is 2026-09-11 in UTC.
 */
export function completedAtUtcDay(value) {
  const milliseconds = parseInstant(value);
  return milliseconds === null ? null : utcDayOf(milliseconds);
}

/**
 * `availableAt` is the only unlock metadata NodeHub reads. A missing or empty
 * value means the allocation carries no availability delay, so it is already
 * unlocked. A value the provider did report but that cannot be read as an
 * absolute instant is ambiguous, and an ambiguous unlock fails closed instead
 * of being counted as settled.
 */
function availableAtMillis(value) {
  if (value === undefined || value === null || value === "") return null;
  const milliseconds = parseInstant(value);
  if (milliseconds === null) fail("DAILY_ALLOCATIONS_UNLOCK_UNAVAILABLE");
  return milliseconds;
}

function allocationFingerprint(row) {
  return [row.amountMicros, row.completedAt ?? "", row.availableAt ?? "", row.licenseId ?? ""].join("\u0001");
}

// Fingerprints are only ever compared against another row sharing the same id,
// so a 32-bit hash is enough to tell a repeated row from a conflicting one
// without keeping 200k full strings in memory.
function fingerprintHash(text) {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function pageFingerprint(rows) {
  // The head page is at most one window of rows, so the drift comparison keeps
  // the exact values rather than a hash: a collision here would let a changed
  // account read as unchanged. The per-row `seen` map stays hashed because the
  // only comparison it makes is between two rows that already share an id.
  return rows.map(row => `${row?.id ?? ""}\u0001${allocationFingerprint(row ?? {})}`).join("\u0000");
}

/**
 * Row-level accumulator shared by the live scan and the fixture projection, so
 * both publish the same fields from the same rules.
 *
 * - Every allocation id is unique: a repeated id is a duplicated page window,
 *   and a repeated id with different values is a conflicting record. Both are
 *   faults, because either one means the walk did not cover each row once.
 * - A row whose day cannot be read is never attributed through `createdAt`. A
 *   row that carries no money cannot change a bucket and is dropped; a row that
 *   carries money the service cannot place fails the scan, because dropping it
 *   would publish a shorter total as if it were the whole one.
 * - A positive amount with no license identity is failed closed for the same
 *   reason: the day's license count would otherwise be knowingly wrong.
 * - A day that had not started when the scan ran is a future claim and fails.
 */
function createAllocationRowState({ observedMs, maxAllocations = MAX_ALLOCATIONS, collectAllocationIds = false, collectFamilies = false }) {
  const observedDay = utcDayOf(observedMs);
  const buckets = new Map();
  const seen = new Map();
  const allocationIds = collectAllocationIds ? [] : null;
  // Family buckets are keyed by the provider's own `taskKey`; a missing key is
  // the baseline Telemetry family and is carried as `null` so the client can
  // resolve the label with the same resolver the provider's client uses. The
  // provider's raw metadata is never retained: only the key, a count, an
  // integer micro total, and the positive-amount license identities.
  const families = collectFamilies ? new Map() : null;
  let allocationCount = 0;
  let nextUnlockMs = null;

  function add(row) {
    allocationCount += 1;
    if (allocationCount > maxAllocations) fail("DAILY_ALLOCATIONS_SCAN_TOO_LARGE");
    if (!row || typeof row !== "object" || Array.isArray(row)) fail("DAILY_ALLOCATIONS_PAGE_INVALID");
    if (typeof row.id !== "string" || row.id.length === 0) fail("DAILY_ALLOCATIONS_IDENTITY_UNAVAILABLE");
    if (!Number.isSafeInteger(row.amountMicros)) fail("DAILY_ALLOCATIONS_AMOUNT_INVALID");

    const fingerprint = fingerprintHash(allocationFingerprint(row));
    const previous = seen.get(row.id);
    if (previous !== undefined) fail(previous === fingerprint ? "DAILY_ALLOCATIONS_DUPLICATE" : "DAILY_ALLOCATIONS_CONFLICT");
    seen.set(row.id, fingerprint);
    // The batch reports every row it covered, including a zero-amount row it
    // cannot place in a day: the client's cross-batch duplicate check is only
    // as complete as this list.
    if (allocationIds !== null) allocationIds.push(row.id);

    const amount = BigInt(row.amountMicros);
    const unlockMs = availableAtMillis(row.availableAt);
    if (families !== null) {
      const trimmedKey = typeof row.taskKey === "string" ? row.taskKey.trim() : "";
      const familyKey = trimmedKey === "" ? null : trimmedKey;
      const bucket = families.get(familyKey) ?? { count: 0, amount: 0n, pending: 0n, pendingCount: 0, licenses: new Set() };
      bucket.count += 1;
      bucket.amount += amount;
      // The same unlock rule as the daily buckets: a future availableAt is
      // pending, and the whole amount stays in that bucket. totalMicros remains
      // the sum of every row, so earned = total - pending.
      if (unlockMs !== null && unlockMs > observedMs) {
        bucket.pending += amount;
        bucket.pendingCount += 1;
      }
      if (amount > 0n && typeof row.licenseId === "string" && row.licenseId.length > 0) bucket.licenses.add(row.licenseId);
      families.set(familyKey, bucket);
      if (families.size > MAX_TASK_FAMILIES) fail("DAILY_ALLOCATIONS_FAMILIES_TOO_MANY");
    }
    const completedMs = parseInstant(row.completedAt);
    if (unlockMs !== null && unlockMs > observedMs) nextUnlockMs = nextUnlockMs === null ? unlockMs : Math.min(nextUnlockMs, unlockMs);

    if (completedMs === null) {
      if (amount !== 0n) fail("DAILY_ALLOCATIONS_DATE_UNAVAILABLE");
      return;
    }
    const day = utcDayOf(completedMs);
    if (day > observedDay) fail("DAILY_ALLOCATIONS_DATE_FUTURE");
    if (amount > 0n && (typeof row.licenseId !== "string" || row.licenseId.length === 0)) fail("DAILY_ALLOCATIONS_IDENTITY_UNAVAILABLE");

    const bucket = buckets.get(day) ?? { amount: 0n, unlocked: 0n, pending: 0n, licenses: new Set() };
    bucket.amount += amount;
    if (unlockMs !== null && unlockMs > observedMs) bucket.pending += amount;
    else bucket.unlocked += amount;
    if (amount > 0n) bucket.licenses.add(row.licenseId);
    buckets.set(day, bucket);
  }

  return {
    add,
    buckets,
    allocationIds,
    familyBuckets: families,
    get allocationCount() { return allocationCount; },
    get nextUnlockMs() { return nextUnlockMs; },
  };
}

/**
 * Row-level accumulator for the whole-scan answer. The per-day buckets, the
 * identity rules, and the unlock classification all live in
 * `createAllocationRowState`, so the batched route and this one cannot drift
 * apart on what a day means.
 */
export function createDailyAllocationAccumulator({ observedMs, maxAllocations = MAX_ALLOCATIONS }) {
  const state = createAllocationRowState({ observedMs, maxAllocations });

  function finish({ source, fetchedAt }) {
    const daily = [...state.buckets]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([date, bucket]) => ({
        date,
        totalMicros: bucket.amount.toString(),
        unlockedMicros: bucket.unlocked.toString(),
        pendingMicros: bucket.pending.toString(),
        licenseCount: bucket.licenses.size,
      }));
    return {
      data: {
        source,
        daily,
        coverage: {
          state: "complete",
          basis: BASIS,
          // One observation instant labels the whole answer: the day the window
          // ends on and the instant `availableAt` was compared against. Reading
          // "pending as of fetchedAt" therefore stays literally true.
          fetchedAt,
          // A complete scan proves the retained history through the moment it
          // ran, so the window ends on that instant's UTC day even when nothing
          // was rewarded that day, and an account with no history at all is a
          // complete zero window of that one day rather than an absent series.
          firstDate: daily.length ? daily[0].date : utcDayOf(observedMs),
          lastDate: utcDayOf(observedMs),
          allocationCount: state.allocationCount,
        },
      },
      nextUnlockAt: state.nextUnlockMs === null ? null : new Date(state.nextUnlockMs).toISOString(),
    };
  }

  return {
    add: state.add,
    finish,
    get allocationCount() { return state.allocationCount; },
  };
}

/**
 * Walk every allocation the account retains until the provider returns an
 * explicit empty page. A short page is never read as the end of the account: it
 * is only the provider declining to fill the requested window, so the walk
 * resumes just past the rows it did return and stops when a read comes back
 * empty. That keeps a final short page from truncating the scan, and it keeps a
 * mid-account cap change from silently skipping the rest of the window.
 *
 * After the walk the head page is read once more and compared with the first
 * read - including when the first read was empty. A changed head means the
 * account moved underneath the scan, so the day totals would mix two states and
 * the scan fails closed instead.
 */
export async function aggregateDailyAllocations({
  readPage,
  now = Date.now,
  probePageSize = PROBE_PAGE_SIZE,
  maxDurationMs = MAX_DURATION_MS,
  maxAllocations = MAX_ALLOCATIONS,
  maxRequests = MAX_SCAN_REQUESTS,
  log = console.log,
} = {}) {
  if (typeof readPage !== "function") throw new TypeError("DAILY_ALLOCATIONS_READER_INVALID");
  if (!Number.isSafeInteger(probePageSize) || probePageSize < 1) throw new TypeError("DAILY_ALLOCATIONS_PROBE_INVALID");
  const observedMs = now();
  const accumulator = createDailyAllocationAccumulator({ observedMs, maxAllocations });
  let requests = 0;

  const readWindow = async (offset, take) => {
    if (now() - observedMs > maxDurationMs) fail("DAILY_ALLOCATIONS_SCAN_TIMEOUT", 504);
    requests += 1;
    if (requests > maxRequests) fail("DAILY_ALLOCATIONS_SCAN_TOO_LARGE");
    const rows = await readPage(offset, take);
    // The budget is checked after the read as well: a slow provider must not be
    // able to run the scan past its window just by taking its time.
    if (now() - observedMs > maxDurationMs) fail("DAILY_ALLOCATIONS_SCAN_TIMEOUT", 504);
    if (!Array.isArray(rows) || rows.length > take) fail("DAILY_ALLOCATIONS_PAGE_INVALID");
    return rows;
  };

  const head = await readWindow(0, probePageSize);
  // A shorter first page is what the provider is willing to serve for this
  // read, so it becomes the scan's size - never a statement that the account
  // ends here. The walk below still continues to an explicit empty page.
  const pageSize = head.length > 0 && head.length < probePageSize ? head.length : probePageSize;
  for (const row of head) accumulator.add(row);
  const headFingerprint = pageFingerprint(head);

  if (head.length > 0) {
    let offset = pageSize;
    for (;;) {
      const offsets = Array.from({ length: PAGE_CONCURRENCY }, (_, index) => offset + index * pageSize);
      const pages = await Promise.all(offsets.map(value => readWindow(value, pageSize)));
      let ended = false;
      // The position just past a short page: the only place the walk can resume
      // without assuming the provider kept filling windows of `pageSize`.
      let shortTail = null;
      for (const [index, page] of pages.entries()) {
        if (page.length === 0) { ended = true; continue; }
        // Rows where an earlier read already proved the account had stopped, or
        // where a short page left an unread gap, mean the walk skipped or
        // duplicated a window. Neither can be turned into a trustworthy day.
        if (ended || shortTail !== null) fail("DAILY_ALLOCATIONS_PAGINATION_INVALID");
        for (const row of page) accumulator.add(row);
        if (page.length < pageSize) shortTail = offsets[index] + page.length;
      }
      if (shortTail !== null) {
        // Confirm the short page really was the last one: the position just past
        // it has to be empty, otherwise the rows in between were never read.
        if ((await readWindow(shortTail, pageSize)).length > 0) fail("DAILY_ALLOCATIONS_PAGINATION_INVALID");
        break;
      }
      if (ended) break;
      offset += pageSize * PAGE_CONCURRENCY;
    }
  }

  const after = await readWindow(0, probePageSize);
  if (pageFingerprint(after) !== headFingerprint) fail("DAILY_ALLOCATIONS_DRIFT");

  // One line per scan, naming the decision and nothing account-specific.
  log(JSON.stringify({ event: "daily_allocation_scan_pages", source: SOURCE_ID, pageSize, allocationCount: accumulator.allocationCount }));

  return accumulator.finish({ source: "upstream", fetchedAt: new Date(observedMs).toISOString() });
}

/**
 * SHA-256 over the exact head the scan starts from, folded together with the
 * account scope, the page size, and the walk's observation instant. Binding the
 * instant matters because pending is classified against it: a cursor relabelled
 * with another instant would merge two observations into one series even though
 * the rows never moved. The input is the canonical ISO form of the instant, so
 * the same moment spelled with an offset is still the same walk. The digest is
 * taken with the runtime's own WebCrypto so the same code runs in Node and in
 * the Worker; no account value, token, or wallet ever reaches the client
 * through it.
 */
export async function dailyAllocationsAnchor({ subjectScope, pageSize, asOf, headFingerprint }) {
  const subtle = globalThis.crypto?.subtle;
  if (typeof subtle?.digest !== "function") fail("DAILY_ALLOCATIONS_CRYPTO_UNAVAILABLE", 500);
  const digest = await subtle.digest("SHA-256", new TextEncoder().encode(`${subjectScope}\u0000${pageSize}\u0000${asOf}\u0000${headFingerprint}`));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

const CURSOR_KEYS = Object.freeze(["offset", "anchor", "asOf", "pageSize"]);
const ANCHOR_PATTERN = /^[a-f0-9]{64}$/;

function cursorInteger(value, min, max) {
  if (typeof value !== "string" || !/^\d{1,7}$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= min && parsed <= max ? parsed : null;
}

/**
 * The daily route's query is either absent (the walk opens at the head of the
 * scan) or exactly the four cursor fields an open walk needs. Nothing else is
 * accepted: no page, no account selector, no free-form filter can reach the
 * provider through this route.
 */
export function parseDailyAllocationsQuery(params) {
  const search = params instanceof URLSearchParams ? params : new URLSearchParams(params ?? undefined);
  const keys = [...search.keys()];
  if (keys.length === 0) return Object.freeze({ mode: "initial" });
  for (const key of keys) {
    if (!CURSOR_KEYS.includes(key) || search.getAll(key).length !== 1) throw new ProviderError("READ_QUERY_NOT_ALLOWED", 400);
  }
  if (keys.length !== CURSOR_KEYS.length) throw new ProviderError("READ_QUERY_NOT_ALLOWED", 400);
  const offset = cursorInteger(search.get("offset"), 0, MAX_ALLOCATIONS);
  const pageSize = cursorInteger(search.get("pageSize"), 1, MAX_ALLOCATION_PAGE_SIZE);
  const anchor = search.get("anchor");
  const asOf = search.get("asOf");
  if (offset === null || pageSize === null || !ANCHOR_PATTERN.test(anchor ?? "") || parseInstant(asOf) === null) {
    throw new ProviderError("DAILY_ALLOCATIONS_CURSOR_INVALID", 400);
  }
  return Object.freeze({ mode: "cursor", offset, pageSize, anchor, asOf });
}

/**
 * One bounded batch of the account's allocation walk.
 *
 * A batch is a transport window, not an answer: it reports the allocation ids
 * it covered and one aggregate row per UTC day it touched, and only the merged,
 * complete walk is ever published. Everything the batch claims about itself is
 * verifiable from the batch alone:
 *
 * - `coverage.anchor`, `coverage.fetchedAt` (the walk's one observation
 *   instant), and `coverage.pageSize` are identical on every batch of a walk;
 * - `coverage.offset` is the row index the batch starts at, and
 *   `coverage.nextOffset` is `offset + allocationIds.length` while building;
 * - `coverage.allocationCount` is that same cumulative count, so on the
 *   completing batch it equals the number of rows the whole walk read.
 *
 * The head page is read before the batch and again after it, and both reads
 * have to match the anchor: a scan that walks while the account moves would
 * otherwise publish a total that never existed at one instant. Batches are
 * stateless, so the cursor is the only thing carried between requests, and a
 * stale or future `asOf` is refused rather than merged into the walk.
 */
export async function readDailyAllocationBatch({
  readPage,
  subjectScope,
  cursor = null,
  now = Date.now,
  log = console.log,
  probePageSize = PROBE_PAGE_SIZE,
  maxPages = DAILY_ALLOCATIONS_MAX_BATCH_PAGES,
  maxReads = DAILY_ALLOCATIONS_MAX_BATCH_READS,
  maxAllocations = MAX_ALLOCATIONS,
  maxAsOfAgeMs = DAILY_ALLOCATIONS_MAX_ASOF_AGE_MS,
  maxDurationMs = MAX_DURATION_MS,
  source = "upstream",
} = {}) {
  if (typeof readPage !== "function") throw new TypeError("DAILY_ALLOCATIONS_READER_INVALID");
  if (typeof subjectScope !== "string" || subjectScope.length === 0) throw new TypeError("DAILY_ALLOCATIONS_SCOPE_INVALID");
  const initial = !cursor || cursor.mode !== "cursor";
  const observedMs = now();
  const asOfMs = initial ? observedMs : parseInstant(cursor.asOf);
  if (asOfMs === null) throw new ProviderError("DAILY_ALLOCATIONS_CURSOR_INVALID", 400);
  if (asOfMs > observedMs) fail("DAILY_ALLOCATIONS_ASOF_FUTURE", 409);
  if (observedMs - asOfMs > maxAsOfAgeMs) fail("DAILY_ALLOCATIONS_ASOF_STALE", 409);
  // One canonical spelling of the walk's instant, so the same moment written
  // with an offset still hashes to the walk's own anchor.
  const asOf = new Date(asOfMs).toISOString();

  let offset = initial ? 0 : cursor.offset;
  let pageSize = initial ? probePageSize : cursor.pageSize;
  let anchor = initial ? null : cursor.anchor;

  let reads = 0;
  const readWindow = async (skip, take) => {
    if (now() - observedMs > maxDurationMs) fail("DAILY_ALLOCATIONS_SCAN_TIMEOUT", 504);
    reads += 1;
    if (reads > maxReads) fail("DAILY_ALLOCATIONS_SCAN_TOO_LARGE");
    const rows = await readPage(skip, take);
    // The budget is checked after the read as well: a slow provider must not be
    // able to run one request past its window just by taking its time.
    if (now() - observedMs > maxDurationMs) fail("DAILY_ALLOCATIONS_SCAN_TIMEOUT", 504);
    if (!Array.isArray(rows) || rows.length > take) fail("DAILY_ALLOCATIONS_PAGE_INVALID");
    return rows;
  };

  // The head is the scan's identity: its exact rows are hashed into the anchor
  // (opening the walk) or checked against it (every later batch).
  const head = await readWindow(0, pageSize);
  // A shorter first page is the size this provider will actually serve, so it
  // becomes the walk's size - never a statement that the account ends here.
  if (initial && head.length > 0 && head.length < pageSize) pageSize = head.length;
  const headFingerprint = pageFingerprint(head);
  const expectedAnchor = await dailyAllocationsAnchor({ subjectScope, pageSize, asOf, headFingerprint });
  if (initial) anchor = expectedAnchor;
  else if (expectedAnchor !== anchor) fail("DAILY_ALLOCATIONS_DRIFT", 409);

  const state = createAllocationRowState({ observedMs: asOfMs, maxAllocations, collectAllocationIds: true, collectFamilies: true });
  let nextOffset = offset;
  let pages = 0;
  let complete = false;
  if (offset === 0) {
    // The opening batch already holds the head, so it is not read twice.
    for (const row of head) state.add(row);
    nextOffset = head.length;
    pages = 1;
    complete = head.length === 0;
  }
  // A walk may prove an account of exactly the row ceiling, but not one row
  // past it: the batch fails closed rather than publishing a truncated window.
  if (nextOffset > maxAllocations) fail("DAILY_ALLOCATIONS_SCAN_TOO_LARGE");
  while (!complete && pages < maxPages) {
    const page = await readWindow(nextOffset, pageSize);
    if (page.length === 0) {
      // An explicit empty page is the only proof the account ended here.
      complete = true;
      break;
    }
    if (nextOffset + page.length > maxAllocations) fail("DAILY_ALLOCATIONS_SCAN_TOO_LARGE");
    if (page.length < pageSize) {
      // A short page is not an ending: the position just past it has to be
      // empty, or the rows in between were never read.
      const probe = await readWindow(nextOffset + page.length, pageSize);
      if (probe.length > 0) fail("DAILY_ALLOCATIONS_PAGINATION_INVALID");
      for (const row of page) state.add(row);
      nextOffset += page.length;
      complete = true;
      break;
    }
    for (const row of page) state.add(row);
    nextOffset += page.length;
    pages += 1;
  }

  // The head is re-read so a changed account cannot be read as one instant.
  const after = await readWindow(0, pageSize);
  if (pageFingerprint(after) !== headFingerprint) fail("DAILY_ALLOCATIONS_DRIFT", 409);

  const daily = [...state.buckets]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([date, bucket]) => ({
      date,
      totalMicros: bucket.amount.toString(),
      unlockedMicros: bucket.unlocked.toString(),
      pendingMicros: bucket.pending.toString(),
      licenseIds: [...bucket.licenses].sort(),
    }));
  // The same rows, split by the provider's own family key. A missing key is the
  // baseline Telemetry family and stays `null`; the client resolves the label.
  // Keys sort with the null key first so a walk is deterministic across batches.
  const families = [...state.familyBuckets]
    .map(([key, bucket]) => ({
      key,
      allocationCount: bucket.count,
      totalMicros: bucket.amount.toString(),
      pendingMicros: bucket.pending.toString(),
      pendingCount: bucket.pendingCount,
      licenseIds: [...bucket.licenses].sort(),
    }))
    .sort((left, right) => {
      if (left.key === null || right.key === null) return left.key === right.key ? 0 : left.key === null ? -1 : 1;
      return left.key.localeCompare(right.key);
    });
  const data = {
    source,
    kind: DAILY_ALLOCATIONS_BATCH_KIND,
    daily,
    families,
    nextUnlockAt: state.nextUnlockMs === null ? null : new Date(state.nextUnlockMs).toISOString(),
    allocationIds: state.allocationIds,
    coverage: {
      state: complete ? "complete" : "building",
      basis: BASIS,
      // One observation instant labels the whole walk, so `pending` stays
      // literally true as of this timestamp even though the batch was read
      // later than it.
      fetchedAt: asOf,
      offset,
      nextOffset: complete ? null : nextOffset,
      anchor,
      pageSize,
      allocationCount: nextOffset,
      // Newest-first pages finish every day except the oldest one on the page,
      // which can continue on the next page. The client uses these bounds to
      // know which days already have their full license set.
      oldestDay: daily[0]?.date ?? null,
      newestDay: daily.at(-1)?.date ?? null,
    },
  };

  // One line per batch, naming the decision and nothing account-specific.
  log(JSON.stringify({ event: "daily_allocation_batch", source: SOURCE_ID, pageSize, offset, rows: nextOffset - offset, state: data.coverage.state }));

  return { data };
}

/**
 * A small synthetic account for local review: historical days, the current UTC
 * day, an unlock still pending on an earlier day and another one pending today,
 * a negative adjustment, and one day where two allocations share a license.
 * Dates are relative to the current UTC day so a browser check can show "today"
 * without a bulk dataset.
 */
export function createFixtureAllocationRows(now = Date.now()) {
  const todayStart = Date.parse(`${utcDayOf(now)}T00:00:00.000Z`);
  const at = (dayOffset, hour) => new Date(todayStart + dayOffset * DAY_MS + hour * 3600000).toISOString();
  // Only the family discriminator is carried in addition to the day fields. Two
  // rows name `cli_task` so a local walk shows both provider-paid families; the
  // rest stay keyless, which is the baseline Extended Telemetry family.
  const row = (id, licenseId, amountMicros, completedAt, availableAt = null, taskKey = null) => ({ id, userId: "fixture-uno-user-1", type: "node_reward", licenseId, amountMicros, completedAt, availableAt, taskKey });
  return [
    row("fixture-daily-history-1", "fixture-license-1", 412000, at(-2, 6), null, "cli_task"),
    row("fixture-daily-history-2", "fixture-license-2", 288500, at(-2, 11)),
    row("fixture-daily-history-3", "fixture-license-3", 96000, at(-2, 19)),
    row("fixture-daily-yesterday-1", "fixture-license-1", 305000, at(-1, 8), null, "cli_task"),
    row("fixture-daily-yesterday-2", "fixture-license-1", -45000, at(-1, 9)),
    row("fixture-daily-yesterday-3", "fixture-license-2", 174000, at(-1, 20), new Date(now + 3 * DAY_MS).toISOString()),
    row("fixture-daily-today-1", "fixture-license-1", 128000, at(0, 2)),
    row("fixture-daily-today-2", "fixture-license-4", 76000, at(0, 4), new Date(now + 2 * DAY_MS).toISOString()),
  ];
}

export function fixtureDailyAllocations(now = Date.now()) {
  const accumulator = createDailyAllocationAccumulator({ observedMs: now });
  for (const entry of createFixtureAllocationRows(now)) accumulator.add(entry);
  return accumulator.finish({ source: "synthetic-fixture", fetchedAt: new Date(now).toISOString() });
}

// The fixture account's identity for the walk anchor. It is a fixed label, not
// an account value, so a local anchor can never stand in for a real one.
const FIXTURE_SUBJECT_SCOPE = "synthetic-fixture:fixture-uno-user-1";

/**
 * One batch of the fixture account, over the same protocol the live route
 * speaks. The rows are generated from the walk's own observation instant rather
 * than from the wall clock, so every request of one walk sees the same account
 * and the same anchor, and the browser's coordinator is exercised across the
 * small page size instead of being handed a one-shot answer.
 */
export async function fixtureDailyAllocationBatch(params, now = Date.now()) {
  const cursor = parseDailyAllocationsQuery(params);
  const asOfMs = cursor.mode === "cursor" ? parseInstant(cursor.asOf) : now;
  // The fixture serves a deliberately small page, so one local walk takes
  // several requests; the page is capped rather than sized to the account.
  const rows = createFixtureAllocationRows(asOfMs);
  const readPage = async (offset, take) => rows.slice(offset, offset + Math.min(take, DAILY_ALLOCATIONS_FIXTURE_PAGE_SIZE));
  const { data } = await readDailyAllocationBatch({
    readPage,
    subjectScope: FIXTURE_SUBJECT_SCOPE,
    cursor,
    now: () => now,
    maxPages: DAILY_ALLOCATIONS_FIXTURE_MAX_PAGES,
    source: "synthetic-fixture",
    // The fixture answers local review traffic, so its batch lines are silent.
    log: () => {},
  });
  return data;
}

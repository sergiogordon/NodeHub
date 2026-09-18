/**
 * The account's license inventory, walked concurrently from the browser.
 *
 * `/api/licenses/inventory` answers the whole row set, but on the Workers Free
 * plan a 5,005-license account is more provider pages than one invocation may
 * read, so the server-side build finishes over several invocations and the first
 * paint waits 20-25 seconds. `/api/licenses/inventory/batch` moves the walk into
 * the browser: one request reads one provider page, the cursor is the whole
 * state, and this module is the walker that holds it.
 *
 * The walk is a page walk, not a guess. Every batch names the row index it
 * covers, the page size it was read at, the instant the walk is labelled with,
 * the provider's own total, and the anchor that binds the walk to one account's
 * head page. This walker folds batches in offset order, requests the next pages
 * concurrently, and stops the moment a batch repeats, conflicts, stops making
 * progress, or leaves the walk short of the provider's own total - a partial
 * walk publishes nothing, so the caller can fall back to the durable snapshot
 * instead of rendering a smaller account as if it were the whole one.
 */

import type { LicenseInventorySnapshot } from "./bff-client";

export const LICENSE_INVENTORY_BATCH_ROUTE = "/api/licenses/inventory/batch";
export const LICENSE_INVENTORY_BATCH_KIND = "license-inventory-batch";
export const LICENSE_INVENTORY_BATCH_BASIS = "licenses.list-page-walk";
/**
 * Provider page requests in flight at once. The reference client walks the same
 * account at ten concurrent pages; one request here is one Worker invocation
 * reading one provider page, so this is the concurrency, not a retry budget.
 */
export const LICENSE_INVENTORY_BATCH_CONCURRENCY = 10;
/** One global deadline for the entire walk, computed once and never extended. */
export const LICENSE_INVENTORY_BATCH_SCAN_MS = 900_000;
/**
 * The ceiling on pages one walk may request. It only stops a pathological walk
 * whose offsets stop making progress; the provider-total check and the row
 * ceiling below are the real limits.
 */
export const LICENSE_INVENTORY_BATCH_LIMIT = 10_000;

const MAX_LICENSE_LIST_PAGE_SIZE = 1000;
// The route's own row ceiling, repeated here so a payload cannot describe a walk
// larger than the route is allowed to run.
const MAX_LICENSE_INVENTORY_ROWS = 250_000;
const LICENSE_ID_MAX_LENGTH = 180;
const ANCHOR_PATTERN = /^[a-f0-9]{64}$/;
const SAFE_CODE = /^[A-Z0-9_]{1,96}$/;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;
const SOURCES = new Set<string>(["upstream", "synthetic-fixture"]);

/**
 * One projected license row, in the shape the inventory route publishes them.
 *
 * The fields mirror `LicenseRecord` exactly, and every one beyond `id` stays
 * optional so a row is assignable to that type without this module importing it.
 */
export type LicenseInventoryBatchRow = {
  id: string;
  alias?: string | null;
  isBound?: boolean | null;
  isLeased?: boolean | null;
  flagged?: boolean | null;
  attested?: boolean | null;
  nodeId?: string | null;
  deviceName?: string | null;
  isOnline?: boolean | null;
  uptime?: number | null;
  chainId?: number | null;
  inTransit?: boolean | null;
  activationStartAt?: string | null;
  activationEndAt?: string | null;
  leaseFrom?: string | null;
  leaseTo?: string | null;
  validationLastSuccessAt?: string | null;
  attestationTier?: string | null;
  flagReason?: string | null;
  distribution?: { unoPercentage: number; uloPercentage: number; source: "active-lease" | "license-default" } | null;
  sourcePage?: number;
};

/**
 * The bound/leased overlay the walk publishes once, beside its head page.
 *
 * The provider's list page does not carry those two flags, so the server reads
 * the identity catalog on the opening batch and the walker applies it to every
 * page it folds. A missing entry is not zero: the row keeps whatever the list
 * page said, which is the same precedence the server-side projection uses.
 */
export type LicenseInventoryIdentity = {
  id: string;
  isBound: boolean | null;
  isLeased: boolean | null;
};

export type LicenseInventoryBatchCoverage = {
  state: "building" | "complete";
  basis: string;
  fetchedAt: string;
  offset: number;
  nextOffset: number | null;
  indexedCount: number;
  pageSize: number;
  providerTotal: number;
  anchor: string;
};

export type LicenseInventoryBatch = {
  source: "upstream" | "synthetic-fixture";
  kind: "license-inventory-batch";
  licenses: LicenseInventoryBatchRow[];
  identities: LicenseInventoryIdentity[] | null;
  identitiesError?: string;
  coverage: LicenseInventoryBatchCoverage;
};

export type LicenseInventoryCounts = Record<"all" | "reporting" | "leased" | "bound" | "flagged" | "transit", number>;

export type LicenseInventoryWalk = {
  source: "upstream" | "synthetic-fixture";
  licenses: LicenseInventoryBatchRow[];
  counts: LicenseInventoryCounts;
  /** How many identities the opening batch contributed to the overlay. */
  identitiesFound: number;
  coverage: {
    state: "complete";
    indexedCount: number;
    providerTotal: number;
    pageSize: number;
    anchor: string;
    fetchedAt: string;
  };
};

export type LicenseInventoryWalkProgress = {
  state: "building" | "complete";
  nextOffset: number | null;
  pageSize: number;
  providerTotal: number;
  anchor: string;
  fetchedAt: string;
};

/**
 * What a walk has read so far, for copy that names the walk rather than a
 * spinner. It carries counts and no rows: the rows are published only once the
 * whole account has been folded, so a progress line can never disagree with the
 * catalog that follows it.
 */
export type LicenseInventoryWalkReport = {
  state: "building" | "complete";
  indexedCount: number;
  providerTotal: number;
  pageSize: number;
};

/**
 * Reads one batch and returns the route's `data` payload, or throws. The caller
 * supplies the transport (its own envelope reader), so this module owns the walk
 * and nothing else.
 */
export type LicenseInventoryBatchReader = (query: URLSearchParams | null) => Promise<unknown>;

/**
 * A failure this walker owns. `code` and `status` match the shape the BFF client
 * already throws, so a caller can treat a failed walk exactly like a failed
 * read: fall back to the durable snapshot rather than rendering a short account.
 */
export class LicenseInventoryBatchError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, status: number) {
    super(code);
    this.name = "LicenseInventoryBatchError";
    this.code = code;
    this.status = status;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A timestamp as its canonical ISO form, or null when it is not an instant. */
function instantOrNull(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0) return null;
  const milliseconds = Date.parse(value);
  return Number.isFinite(milliseconds) ? new Date(milliseconds).toISOString() : null;
}

function within(value: unknown, min: number, max: number): number | null {
  return Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max ? value as number : null;
}

function licenseRow(value: unknown): LicenseInventoryBatchRow | null {
  if (!isRecord(value)) return null;
  const id = value.id;
  if (typeof id !== "string" || id.length === 0 || id.length > LICENSE_ID_MAX_LENGTH || CONTROL_CHARACTERS.test(id)) return null;
  return value as unknown as LicenseInventoryBatchRow;
}

function identityRow(value: unknown): LicenseInventoryIdentity | null {
  if (!isRecord(value)) return null;
  const id = value.id;
  if (typeof id !== "string" || id.length === 0 || id.length > LICENSE_ID_MAX_LENGTH || CONTROL_CHARACTERS.test(id)) return null;
  const flag = (candidate: unknown) => candidate === true ? true : candidate === false ? false : null;
  return { id, isBound: flag(value.isBound), isLeased: flag(value.isLeased) };
}

/**
 * Strict reader for one `/api/licenses/inventory/batch` payload.
 *
 * Returns null for anything the walk cannot fold honestly: a row without a
 * usable identity, a coverage claim whose numbers do not add up, a page whose
 * offset is not a multiple of its own size, a building batch that does not
 * advance the walk, or a completing batch that stops anywhere other than the
 * provider's own total. Every one of those is a walk that would silently publish
 * a different account, so none of them is repaired here.
 */
export function parseLicenseInventoryBatch(value: unknown): LicenseInventoryBatch | null {
  if (!isRecord(value)) return null;
  if (value.kind !== LICENSE_INVENTORY_BATCH_KIND) return null;
  if (typeof value.source !== "string" || !SOURCES.has(value.source)) return null;
  const coverage = value.coverage;
  if (!isRecord(coverage)) return null;
  if (coverage.basis !== LICENSE_INVENTORY_BATCH_BASIS) return null;
  if (coverage.state !== "building" && coverage.state !== "complete") return null;
  const fetchedAt = instantOrNull(coverage.fetchedAt);
  const anchor = coverage.anchor;
  if (fetchedAt === null || typeof anchor !== "string" || !ANCHOR_PATTERN.test(anchor)) return null;

  const rawLicenses = value.licenses;
  if (!Array.isArray(rawLicenses) || rawLicenses.length > MAX_LICENSE_LIST_PAGE_SIZE) return null;
  const licenses: LicenseInventoryBatchRow[] = [];
  for (const entry of rawLicenses) {
    const row = licenseRow(entry);
    if (!row) return null;
    licenses.push(row);
  }

  const offset = within(coverage.offset, 0, MAX_LICENSE_INVENTORY_ROWS);
  const pageSize = within(coverage.pageSize, 1, MAX_LICENSE_LIST_PAGE_SIZE);
  const providerTotal = within(coverage.providerTotal, 1, MAX_LICENSE_INVENTORY_ROWS);
  const indexedCount = within(coverage.indexedCount, 0, MAX_LICENSE_INVENTORY_ROWS);
  if (offset === null || pageSize === null || providerTotal === null || indexedCount === null) return null;
  // A page starts at a multiple of its own size, never past the account, and
  // never reads more rows than it asked the provider for.
  if (offset % pageSize !== 0 || offset >= providerTotal) return null;
  if (licenses.length > pageSize) return null;
  // The batch's own arithmetic has to close: the rows it reports are exactly the
  // rows between its offset and its cumulative count.
  if (indexedCount !== offset + licenses.length) return null;
  if (indexedCount > providerTotal) return null;
  if (coverage.state === "building") {
    if (coverage.nextOffset !== indexedCount) return null;
  } else {
    if (coverage.nextOffset !== null) return null;
    // Completion is the provider's own total, never a short page.
    if (indexedCount !== providerTotal) return null;
  }

  const rawIdentities = value.identities;
  let identities: LicenseInventoryIdentity[] | null = null;
  if (rawIdentities !== null && rawIdentities !== undefined) {
    if (!Array.isArray(rawIdentities) || rawIdentities.length > MAX_LICENSE_INVENTORY_ROWS) return null;
    const seen = new Set<string>();
    identities = [];
    for (const entry of rawIdentities) {
      const identity = identityRow(entry);
      if (!identity || seen.has(identity.id)) return null;
      seen.add(identity.id);
      identities.push(identity);
    }
  }
  const error = value.identitiesError;
  if (error !== undefined && (typeof error !== "string" || !SAFE_CODE.test(error))) return null;

  return {
    source: value.source as LicenseInventoryBatch["source"],
    kind: LICENSE_INVENTORY_BATCH_KIND,
    licenses,
    identities,
    ...(error === undefined ? {} : { identitiesError: error as string }),
    coverage: {
      state: coverage.state,
      basis: LICENSE_INVENTORY_BATCH_BASIS,
      fetchedAt,
      offset,
      nextOffset: coverage.state === "building" ? indexedCount : null,
      indexedCount,
      pageSize,
      providerTotal,
      anchor,
    },
  };
}

const isReporting = (row: LicenseInventoryBatchRow) => row.isOnline === true || row.validationLastSuccessAt != null;

/**
 * The facet counts the inventory route publishes, from the same overlaid rows
 * the table renders, using the same predicates - so a count and a stage badge
 * cannot disagree about what the account holds.
 */
export function countLicenseInventory(rows: readonly LicenseInventoryBatchRow[]): LicenseInventoryCounts {
  const counts: LicenseInventoryCounts = { all: rows.length, reporting: 0, leased: 0, bound: 0, flagged: 0, transit: 0 };
  for (const row of rows) {
    if (isReporting(row)) counts.reporting += 1;
    if (row.isLeased === true) counts.leased += 1;
    if (row.isBound === true) counts.bound += 1;
    if (row.flagged === true) counts.flagged += 1;
    if (row.inTransit === true) counts.transit += 1;
  }
  return counts;
}

/**
 * The bound/leased precedence the server-side projection applies, over the
 * overlay the walk's opening batch published: an identity outranks the list
 * page, and a row the overlay does not name keeps what the page said.
 */
function overlayIdentity(row: LicenseInventoryBatchRow, identities: Map<string, LicenseInventoryIdentity>): LicenseInventoryBatchRow {
  const identity = identities.get(row.id);
  if (!identity) return row;
  const isBound = identity.isBound ?? row.isBound ?? null;
  const isLeased = identity.isLeased ?? row.isLeased ?? null;
  if (isBound === (row.isBound ?? null) && isLeased === (row.isLeased ?? null)) return row;
  return { ...row, isBound, isLeased };
}

export type LicenseInventoryScan = {
  /**
   * Folds one batch in and reports whether the walk is still one coherent scan.
   * A false result is final: the caller must not request another batch, so a
   * repeated or malformed cursor cannot make the walk fetch unbounded rows.
   */
  accept(batch: LicenseInventoryBatch): boolean;
  /** Where the walk stands, or null before its opening batch was accepted. */
  readonly progress: LicenseInventoryWalkProgress | null;
  /** Rows accepted so far, against the route's own row ceiling. */
  readonly rows: number;
  /** The merged catalog, or null while the scan has not completed. */
  finish(): LicenseInventoryWalk | null;
};

/**
 * Incremental, fail-closed merge of one account's license batches.
 *
 * Every check happens as a batch arrives rather than at the end, because the
 * walk drives real requests: an offset that stops making progress, a changed
 * anchor, page size or read instant, a row count that disagrees with the rows in
 * the batch, an id seen twice, or more rows than the route may walk all stop the
 * walk immediately. `finish` only answers for a completed scan, and only when
 * the rows it folded add up to the provider's own total, so a partial walk has no
 * catalog to publish.
 */
export function createLicenseInventoryScan(): LicenseInventoryScan {
  const pages = new Map<number, LicenseInventoryBatchRow[]>();
  const identities = new Map<string, LicenseInventoryIdentity>();
  const seenRows = new Set<string>();
  let opened = false;
  let stalled = false;
  let completed = false;
  let source: LicenseInventoryBatch["source"] = "upstream";
  let anchor = "";
  let fetchedAt = "";
  let pageSize = 0;
  let providerTotal = 0;
  let expectedOffset = 0;
  let rows = 0;
  const reject = () => {
    stalled = true;
    return false;
  };
  return {
    get rows() {
      return rows;
    },
    get progress() {
      if (!opened) return null;
      const progress: LicenseInventoryWalkProgress = {
        state: completed ? "complete" : "building",
        nextOffset: completed ? null : expectedOffset,
        pageSize,
        providerTotal,
        anchor,
        fetchedAt,
      };
      return progress;
    },
    accept(batch) {
      const coverage = batch.coverage;
      if (stalled || completed) return false;
      if (!opened) {
        // The walk always opens at the head of the account.
        if (coverage.offset !== 0) return reject();
        opened = true;
        source = batch.source;
        anchor = coverage.anchor;
        fetchedAt = coverage.fetchedAt;
        pageSize = coverage.pageSize;
        providerTotal = coverage.providerTotal;
        expectedOffset = 0;
        // The overlay is published once, with the head the walk is anchored to.
        for (const identity of batch.identities ?? []) {
          if (identities.has(identity.id)) return reject();
          identities.set(identity.id, identity);
        }
      } else if (batch.source !== source || coverage.anchor !== anchor || coverage.fetchedAt !== fetchedAt || coverage.pageSize !== pageSize || coverage.providerTotal !== providerTotal) {
        // One read has one identity: a batch that changed the account scope, the
        // page size it was read at, the instant the walk is labelled with, or the
        // provider's own total is a different walk and cannot be merged into this
        // one.
        return reject();
      } else if (batch.identities !== null) {
        return reject();
      }
      // The walk has to resume exactly where the last batch stopped, or a page
      // would be re-read or skipped.
      if (coverage.offset !== expectedOffset) return reject();
      // `indexedCount` is cumulative: the offset this batch starts at plus the
      // rows it just read. Anything else is a torn walk.
      if (coverage.indexedCount !== coverage.offset + batch.licenses.length) return reject();
      if (coverage.state === "building" && coverage.nextOffset !== coverage.indexedCount) return reject();
      for (const row of batch.licenses) {
        // A row read twice means the walk is not a single pass.
        if (seenRows.has(row.id)) return reject();
        seenRows.add(row.id);
      }
      rows += batch.licenses.length;
      if (rows > MAX_LICENSE_INVENTORY_ROWS) return reject();
      pages.set(coverage.offset, batch.licenses);
      expectedOffset = coverage.nextOffset ?? coverage.indexedCount;
      if (coverage.state === "complete") completed = true;
      return true;
    },
    finish() {
      if (!opened || !completed) return null;
      const ordered = [...pages.keys()].sort((left, right) => left - right);
      const licenses: LicenseInventoryBatchRow[] = [];
      for (const offset of ordered) {
        for (const row of pages.get(offset) ?? []) licenses.push(overlayIdentity(row, identities));
      }
      // The provider's own total is the only proof of completeness, so a row set
      // that does not reach it is not a catalog.
      if (licenses.length !== providerTotal) return null;
      return {
        source,
        licenses,
        counts: countLicenseInventory(licenses),
        identitiesFound: identities.size,
        coverage: { state: "complete", indexedCount: licenses.length, providerTotal, pageSize, anchor, fetchedAt },
      };
    },
  };
}

function abortFailure(signal?: AbortSignal): Error {
  const reason = signal?.reason;
  return reason instanceof Error ? reason : new DOMException("Aborted", "AbortError");
}

/**
 * Walk one account's license inventory with bounded concurrency.
 *
 * The opening batch measures the provider's page size and anchors the walk; from
 * there the walker requests up to `concurrency` page windows at once, folds them
 * in offset order, and keeps going until the batch that reaches the provider's
 * own total arrives. Nothing is published until then: a failure anywhere - a lost
 * session, an unreachable provider, a batch that conflicts with the walk's own
 * identity, or the walk's single global deadline - rejects, so the caller falls
 * back to the durable snapshot instead of drawing a short account.
 */
export async function walkLicenseInventoryBatches({
  readBatch,
  concurrency = LICENSE_INVENTORY_BATCH_CONCURRENCY,
  signal,
  onProgress,
  maxBatches = LICENSE_INVENTORY_BATCH_LIMIT,
  deadlineMs = LICENSE_INVENTORY_BATCH_SCAN_MS,
}: {
  readBatch: LicenseInventoryBatchReader;
  concurrency?: number;
  signal?: AbortSignal;
  /** Reports what the walk has read, as of each page it folds. */
  onProgress?: (report: LicenseInventoryWalkReport) => void;
  maxBatches?: number;
  deadlineMs?: number;
}): Promise<LicenseInventoryWalk> {
  if (typeof readBatch !== "function") throw new TypeError("LICENSE_INVENTORY_BATCH_READER_INVALID");
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 32) throw new TypeError("LICENSE_INVENTORY_BATCH_CONCURRENCY_INVALID");
  const deadline = Date.now() + deadlineMs;
  const scan = createLicenseInventoryScan();

  const report = () => {
    const progress = scan.progress;
    if (!progress || typeof onProgress !== "function") return;
    onProgress({ state: progress.state, indexedCount: scan.rows, providerTotal: progress.providerTotal, pageSize: progress.pageSize });
  };

  const budget = () => {
    if (signal?.aborted) throw abortFailure(signal);
    if (Date.now() >= deadline) throw new LicenseInventoryBatchError("LICENSE_INVENTORY_BATCH_TIMEOUT", 504);
  };
  const fold = (raw: unknown) => {
    const batch = parseLicenseInventoryBatch(raw);
    if (!batch || !scan.accept(batch)) throw new LicenseInventoryBatchError("LICENSE_INVENTORY_BATCH_INVALID", 502);
    return batch;
  };
  const readOne = async (query: URLSearchParams | null) => {
    budget();
    return fold(await readBatch(query));
  };

  // The head request carries no query: it opens the walk, measures the provider's
  // page size, and anchors every batch that follows it.
  await readOne(null);
  report();
  let requested = 1;
  for (;;) {
    const progress = scan.progress;
    if (!progress || progress.state === "complete") break;
    const nextOffset = progress.nextOffset;
    if (nextOffset === null) throw new LicenseInventoryBatchError("LICENSE_INVENTORY_BATCH_INVALID", 502);
    // The window is contiguous and never reaches past the account: a page that
    // starts at or after the provider's total does not exist.
    const offsets: number[] = [];
    for (let index = 0; index < concurrency; index += 1) {
      const offset = nextOffset + index * progress.pageSize;
      if (offset >= progress.providerTotal) break;
      offsets.push(offset);
    }
    if (offsets.length === 0) throw new LicenseInventoryBatchError("LICENSE_INVENTORY_BATCH_INVALID", 502);
    if (requested + offsets.length > maxBatches) throw new LicenseInventoryBatchError("LICENSE_INVENTORY_BATCH_TOO_LARGE", 504);
    // The budget is checked once per wave, before any request in it is issued, so
    // a spent deadline cannot be bought back by a queue of already-started reads.
    budget();
    const queries = offsets.map(offset => new URLSearchParams({
      offset: String(offset),
      providerTotal: String(progress.providerTotal),
      pageSize: String(progress.pageSize),
      anchor: progress.anchor,
      asOf: progress.fetchedAt,
    }));
    const raws = await Promise.all(queries.map(query => readBatch(query)));
    // Folding happens in offset order, so a wave that arrives out of order is
    // still one single-pass walk rather than several interleaved ones.
    for (const raw of raws) fold(raw);
    report();
    requested += offsets.length;
  }
  const walk = scan.finish();
  if (!walk) throw new LicenseInventoryBatchError("LICENSE_INVENTORY_BATCH_INVALID", 502);
  return walk;
}

/**
 * Fold a completed walk into the snapshot the Licenses page consumes.
 *
 * The walk answers the part of the snapshot that is expensive - the whole row
 * set and its facet counts - while the durable `licenses.inventory` read answers
 * the small companions (the account summary, the provider groups, the credit
 * total) that the walk never asks for. Keeping the previous snapshot's
 * companions here is what lets a walk answer the first paint without dropping
 * metadata the page already had; when none was on screen yet they stay null, and
 * the page reads them from its own fallbacks.
 *
 * The coverage is written as a complete, detailed index because the walk only
 * publishes after it has folded exactly the provider's own total, and every row
 * carries the same projected detail the durable index stores. Nothing here
 * claims a marker the walk did not verify.
 */
export function mergeInventoryWalkSnapshot(
  previous: LicenseInventorySnapshot | null,
  walk: LicenseInventoryWalk,
): LicenseInventorySnapshot {
  const indexedAt = walk.coverage.fetchedAt;
  return {
    source: walk.source,
    licenses: walk.licenses,
    summary: previous?.summary ?? null,
    groups: previous?.groups ?? [],
    groupsError: previous?.groupsError ?? null,
    activationCredits: previous?.activationCredits ?? null,
    providerTotal: walk.coverage.providerTotal,
    indexedAt,
    coverage: {
      state: "complete",
      indexedCount: walk.coverage.indexedCount,
      providerTotal: walk.coverage.providerTotal,
      indexedAt,
      detailsComplete: true,
    },
    counts: walk.counts,
    fetchedAt: indexedAt,
  };
}

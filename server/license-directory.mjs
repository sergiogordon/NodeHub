import { ProviderError } from "./provider-http.mjs";
import { MAX_LICENSE_LIST_PAGE_SIZE } from "./read-contracts.mjs";

export const LICENSE_DIRECTORY_SEARCH_ROUTE = "/api/licenses/search";
export const LICENSE_DIRECTORY_GROUPS_ROUTE = "/api/licenses/groups";
// The complete-inventory route. Unlike search it is not a paged view of the
// index: it answers the whole projected row set once, so the client can hold one
// snapshot and filter locally instead of re-reading the provider per page.
export const LICENSE_INVENTORY_ROUTE = "/api/licenses/inventory";
export const LICENSE_INDEX_PROGRESS_ROUTE = "/api/licenses/index";

// The first read of every build asks for the largest page the request contract
// admits; every later read reuses whatever size that probe proved the provider
// honors, so one build never mixes page sizes.
export const PROBE_PAGE_SIZE = MAX_LICENSE_LIST_PAGE_SIZE;
// One provider read is one subrequest, and a complete index has to fit inside
// the deployment's per-invocation ceiling. On the Workers Free plan that
// ceiling is a hard 50 that cannot be raised, so the build names its own budget
// below it and fails closed with this code rather than discovering the ceiling
// through the platform's raw "Too many subrequests" error.
const WORKER_SUBREQUEST_CEILING = 50;
// Reads the invocation spends outside this build, which must stay inside the
// same ceiling: the request boundary's session and storage work. The budget is
// the ceiling minus that reserve.
const OUTSIDE_BUILD_RESERVE = 5;
export const LICENSE_DIRECTORY_SUBREQUEST_BUDGET = WORKER_SUBREQUEST_CEILING - OUTSIDE_BUILD_RESERVE;
// The size the captured request used, and the size a refused ladder falls back
// to when no candidate above it is answered.
const PAGE_SIZE = 100;
// The ceiling on one account's index. It is exported because the D1 adapter
// stores the very same records and must refuse the same bound rather than
// inventing its own: one number means the two cannot drift apart.
export const LICENSE_INDEX_MAX_RECORDS = 250_000;
// The durable build's own reserve, subtracted from the shared provider-read
// budget because the store's D1 reads and writes are subrequests too and the
// request boundary hydrates and flushes every adapter around this handler. It is
// deliberately conservative: an invocation that stops early costs one more poll,
// while an invocation that exceeds the platform ceiling costs the whole search.
export const LICENSE_DIRECTORY_DURABLE_RESERVE = 12;
// The captured production read refused an oversized page outright rather than
// clamping it, so one refusal must not spend the build's whole chance. The
// probe descends this ladder and keeps the largest candidate the provider
// actually answers, which is what lets a big fleet finish inside the
// invocation's subrequest ceiling instead of landing on the fallback.
// Ordered largest first, and every candidate still above the fallback, so the
// ladder can only ever do better than the size a refused build already used.
export const PROBE_PAGE_SIZES = Object.freeze([PROBE_PAGE_SIZE, PROBE_PAGE_SIZE / 2, PROBE_PAGE_SIZE / 4].filter(size => Number.isSafeInteger(size) && size > PAGE_SIZE));
const PROVIDER_PAGE_SIZE = 20;
const MAX_PAGE = 100_000;
const MAX_RECORDS = 250_000;
// A durable build that fails one of these checks cannot finish the row set it
// started: every page it already appended is durable, and the next attempt would
// resume from that same prefix and fail the same way instead of retrying cleanly.
// The durable path drops the account's rows on the way out so the next attempt
// starts from an empty store. The storage failures that can be raised *inside* a
// build are here for that same poisoned-prefix reason: a refusal raised while
// appending a page lands after the pages before it are durable, so the prefix it
// leaves is one no later attempt can get past. What is deliberately absent:
// the budget path, because a build that merely ran out of budget returns
// normally and that progress is the point of the store; storage-unavailable,
// because a refused D1 write keeps its queued delta and is retried by the next
// flush with the same idempotent upserts, so dropping the account's rows would
// throw away progress a retry recovers; and construction-time config failures,
// which are raised before the store exists and so can never strand a prefix.
const FAIL_CLOSED_INDEX_CODES = new Set([
  "LICENSE_DIRECTORY_INCOMPLETE",
  "LICENSE_DIRECTORY_TOO_LARGE",
  "LICENSE_DIRECTORY_PAGE_INVALID",
  "LICENSE_DIRECTORY_PROJECTION_INVALID",
  "LICENSE_INDEX_STORAGE_INVALID",
  "LICENSE_INDEX_STORAGE_CAPACITY",
]);
const MAX_GROUPS = 10_000;
const MAX_CONCURRENCY = 4;
const DEFAULT_TTL_MS = 120_000;
// Match the account catalog's existing client policy. Normal navigation and a
// live-data refresh do not rebuild a mostly static fleet every two minutes.
export const LICENSE_CATALOG_TTL_MS = 7 * 24 * 60 * 60 * 1000;
// How long a stored snapshot may be served without a successful refresh, after
// which it is rebuilt in front of the operator instead of being served.
//
// The directory's freshness interval is the configured TTL, and a snapshot past
// it is refreshed behind the answer rather than dropped, so this bound exists for
// the case where no refresh ever succeeds: a provider that is down for hours must
// not leave an index that is never rebuilt. Six hours is a hundred times the
// default TTL - long enough that an operator searching twice a day still meets a
// current index instead of waiting for one - and it stays well inside the durable
// store's own 24-hour retention sweep, so the bound that decides is this one and
// not a row disappearing underneath it.
export const LICENSE_DIRECTORY_SNAPSHOT_MAX_AGE_MS = 6 * 60 * 60 * 1000;
// Progress polls resume a durable segment. A large wallet needs many segments,
// so the hint stays well under the client's five-second ceiling and well above
// a multi-request-per-second loop.
export const LICENSE_INDEX_PROGRESS_POLL_MS = 2_000;
const MAX_CACHE_ENTRIES = 32;
const QUERY_CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

function singleParam(params, key) {
  const values = params.getAll(key);
  if (values.length > 1) throw new ProviderError("LICENSE_DIRECTORY_QUERY_INVALID", 400);
  return values[0];
}

function parsePage(value, fallback = 1) {
  const raw = value ?? String(fallback);
  if (!/^[1-9]\d{0,5}$/.test(raw)) throw new ProviderError("LICENSE_DIRECTORY_PAGE_INVALID", 400);
  const page = Number(raw);
  if (!Number.isSafeInteger(page) || page < 1 || page > MAX_PAGE) throw new ProviderError("LICENSE_DIRECTORY_PAGE_INVALID", 400);
  return page;
}

function parsePageSize(value) {
  const raw = value ?? String(PAGE_SIZE);
  if (!/^\d{1,3}$/.test(raw)) throw new ProviderError("LICENSE_DIRECTORY_PAGE_SIZE_INVALID", 400);
  const pageSize = Number(raw);
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > PAGE_SIZE) throw new ProviderError("LICENSE_DIRECTORY_PAGE_SIZE_INVALID", 400);
  return pageSize;
}

function parseQueryValue(value) {
  const query = (value ?? "").trim().toLocaleLowerCase();
  if (query.length > 120 || QUERY_CONTROL_CHARACTERS.test(query)) throw new ProviderError("LICENSE_DIRECTORY_QUERY_INVALID", 400);
  return query;
}

function parseBoolean(value) {
  if (value === undefined) return false;
  if (value === "true" || value === "1") return true;
  if (value === "false" || value === "0") return false;
  throw new ProviderError("LICENSE_DIRECTORY_QUERY_INVALID", 400);
}

const DIRECTORY_STATUSES = new Set(["all", "reporting", "leased", "bound", "flagged", "transit"]);

function parseStatus(value) {
  const status = value ?? "all";
  if (!DIRECTORY_STATUSES.has(status)) throw new ProviderError("LICENSE_DIRECTORY_QUERY_INVALID", 400);
  return status;
}

function assertAllowedKeys(params, keys) {
  for (const key of params.keys()) if (!keys.includes(key)) throw new ProviderError("LICENSE_DIRECTORY_QUERY_INVALID", 400);
}

export function parseLicenseDirectoryQuery(params = new URLSearchParams()) {
  assertAllowedKeys(params, ["q", "page", "pageSize", "leasedOnly", "status", "attestedOnly", "onlineOnly", "inTransitOnly"]);
  return Object.freeze({
    query: parseQueryValue(singleParam(params, "q")),
    page: parsePage(singleParam(params, "page")),
    pageSize: parsePageSize(singleParam(params, "pageSize")),
    leasedOnly: parseBoolean(singleParam(params, "leasedOnly")),
    status: parseStatus(singleParam(params, "status")),
    attestedOnly: parseBoolean(singleParam(params, "attestedOnly")),
    onlineOnly: parseBoolean(singleParam(params, "onlineOnly")),
    inTransitOnly: parseBoolean(singleParam(params, "inTransitOnly")),
  });
}

export function parseLicenseDirectoryGroupsQuery(params = new URLSearchParams()) {
  assertAllowedKeys(params, ["q"]);
  return Object.freeze({ query: parseQueryValue(singleParam(params, "q")) });
}

/**
 * The inventory route's only parameter is the guarded rebuild.
 *
 * An empty query is the normal read: the account's stored snapshot, or a build
 * already in flight. `refresh=1` is the explicit, operator-initiated rebuild -
 * the one request allowed to spend the account-wide provider read while a
 * complete snapshot is still fresh - so it is the one value accepted here, and no
 * other spelling is quietly treated as it.
 */
// The first paint needs one stored chunk, not the account. This matches the
// durable adapter's chunk size so a head read is one chunk of rows.
export const LICENSE_INVENTORY_HEAD_ROWS = 200;

export function parseLicenseInventoryQuery(params = new URLSearchParams()) {
  assertAllowedKeys(params, ["refresh", "since", "view"]);
  const refresh = singleParam(params, "refresh");
  if (refresh !== undefined && refresh !== "1") throw new ProviderError("LICENSE_DIRECTORY_QUERY_INVALID", 400);
  const since = singleParam(params, "since");
  if (since !== undefined && (since.length > 40 || !Number.isFinite(Date.parse(since)))) throw new ProviderError("LICENSE_DIRECTORY_QUERY_INVALID", 400);
  const view = singleParam(params, "view");
  if (view !== undefined && view !== "head") throw new ProviderError("LICENSE_DIRECTORY_QUERY_INVALID", 400);
  return Object.freeze({ refresh: refresh === "1", since: since ?? null, view: view === "head" ? "head" : "full" });
}

function sessionKey(session) {
  if (!session || typeof session.subjectId !== "string" || !session.subjectId || typeof session.walletAddress !== "string" || !session.walletAddress) {
    throw new ProviderError("SIGN_IN_REQUIRED", 401);
  }
  return `${session.subjectId}:${session.walletAddress.toLocaleLowerCase()}`;
}

function totalCountFromRows(rows) {
  if (!Array.isArray(rows) || rows.length === 0 || rows.some(row => !Number.isSafeInteger(row?.totalCount) || row.totalCount < 0)) return null;
  const counts = rows.map(row => row.totalCount);
  if (!counts.every(value => value === counts[0])) return null;
  return counts[0];
}

// What a candidate response proves that the provider honors its requested size,
// and what size the accepted page therefore implies.
//
// The accepted first page is the measurement, and whatever it proves is the size
// the whole build uses. What a provider honoring the request must return is
// `min(requested, total)`; only a shorter non-empty page is a measurement of its
// own, because it is either the provider's cap or the account's whole inventory.
// A longer page means the provider ignored the request, so it keeps the requested
// size and leaves the page for the coverage check to reject instead of being
// adopted as a size this build never asked for.
//
// A non-empty page is the provider's answer at that size, possibly its own
// smaller cap. An empty page only proves the size when the provider reports an
// empty account, because zero is exactly what `min(size, total)` owes there; an
// empty page that reports no account size proves nothing, so the ladder keeps
// descending instead of adopting a size this build never saw honored. A response
// that is not a page at all is adopted so the page reader still fails closed on
// it rather than being laundered through the ladder.
function adoptPageSize(pageRows, requested) {
  if (!Array.isArray(pageRows)) return { size: requested, honored: false };
  const total = totalCountFromRows(pageRows);
  const expected = total === null ? requested : Math.min(requested, total);
  const size = pageRows.length > 0 && pageRows.length < expected ? pageRows.length : requested;
  return { size, honored: pageRows.length === expected };
}

function candidateHonored(pageRows) {
  return !Array.isArray(pageRows) || pageRows.length > 0 || totalCountFromRows(pageRows) === 0;
}

function normalized(value) {
  return typeof value === "string" ? value.trim().toLocaleLowerCase() : "";
}

function compactId(value) {
  return normalized(value).replace(/[^a-z0-9]/g, "");
}

function grams(value) {
  if (value.length < 3) return [];
  const result = new Set();
  for (let index = 0; index <= value.length - 3; index += 1) result.add(value.slice(index, index + 3));
  return [...result];
}

function searchText(row) {
  return [row.alias, row.id, row.nodeId, row.deviceName, row.flagReason].map(normalized).filter(Boolean).join(" ");
}

function isReporting(row) {
  return row.isOnline === true || row.validationLastSuccessAt != null;
}

function summarize(records) {
  const counts = { all: records.length, reporting: 0, leased: 0, bound: 0, flagged: 0, transit: 0 };
  for (const record of records) {
    if (isReporting(record)) counts.reporting += 1;
    if (record.isLeased === true) counts.leased += 1;
    if (record.isBound === true) counts.bound += 1;
    if (record.flagged === true) counts.flagged += 1;
    if (record.inTransit === true) counts.transit += 1;
  }
  return counts;
}

function matchesFilters(record, selection) {
  if (selection.status === "reporting" && !isReporting(record)) return false;
  if (selection.status === "leased" && record.isLeased !== true) return false;
  if (selection.status === "bound" && record.isBound !== true) return false;
  if (selection.status === "flagged" && record.flagged !== true) return false;
  if (selection.status === "transit" && record.inTransit !== true) return false;
  if (selection.attestedOnly && record.attested !== true) return false;
  if (selection.onlineOnly && record.isOnline !== true) return false;
  if (selection.inTransitOnly && record.inTransit !== true) return false;
  return true;
}

function intersect(left, right) {
  const result = new Set();
  for (const value of left) if (right.has(value)) result.add(value);
  return result;
}

function unionInto(target, values) {
  if (!values) return;
  for (const value of values) target.add(value);
}

function pageInfo(page, pageSize, returnedCount, totalCount) {
  const nextPage = page * pageSize < totalCount ? page + 1 : null;
  return { page, pageSize, returnedCount, totalCount, nextPage, unavailable: false };
}

function chunk(values, size) {
  const chunks = [];
  for (let index = 0; index < values.length; index += size) chunks.push(values.slice(index, index + size));
  return chunks;
}

function projectGroup(group) {
  if (!group || typeof group !== "object" || typeof group.id !== "string" || typeof group.name !== "string" || !Number.isSafeInteger(group.licenseCount) || group.licenseCount < 0) {
    throw new ProviderError("LICENSE_DIRECTORY_GROUP_SCHEMA_INVALID", 502);
  }
  return { id: group.id, name: group.name, licenseCount: group.licenseCount };
}

export function createLicenseDirectory({ readPage, readMembership, readGroups, projectLicense, now = Date.now, store = null, ttlMs = store?.withBuildLease ? LICENSE_CATALOG_TTL_MS : DEFAULT_TTL_MS, subrequestBudget = LICENSE_DIRECTORY_SUBREQUEST_BUDGET, log = console.log } = {}) {
  if (typeof readPage !== "function" || typeof readMembership !== "function" || typeof readGroups !== "function" || typeof projectLicense !== "function") throw new Error("LICENSE_DIRECTORY_DEPENDENCY_INVALID");
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 1_000 || ttlMs > (store?.withBuildLease ? LICENSE_CATALOG_TTL_MS : 900_000)) throw new Error("LICENSE_DIRECTORY_TTL_INVALID");
  if (!Number.isSafeInteger(subrequestBudget) || subrequestBudget < 2) throw new Error("LICENSE_DIRECTORY_SUBREQUEST_BUDGET_INVALID");
  if (typeof log !== "function") throw new Error("LICENSE_DIRECTORY_LOG_INVALID");
  // The durable store is optional, and with none supplied this directory behaves
  // exactly as it always has: one in-process build per TTL, no persistence, and
  // the same fail-closed budget code when the fleet cannot fit in one invocation.
  if (store !== null && (typeof store.load !== "function" || typeof store.append !== "function" || typeof store.complete !== "function" || typeof store.reset !== "function")) throw new Error("LICENSE_DIRECTORY_STORE_INVALID");
  const cache = new Map();
  const snapshotIndexes = new WeakMap();
  const groupCache = new Map();
  // The isolate's record of the replacement building behind an answer, one entry
  // per account key. `running` marks the segment in flight, `state` is that
  // segment's own progress, and `progress` holds the counts the last finished
  // segment reported, so the next read continues from where the replacement
  // actually got to instead of reporting zero again. `superseded` is set by
  // `invalidate`: a replacement whose rows were read before a write that made the
  // index wrong on purpose must not promote them afterwards.
  const refreshes = new Map();
  const touch = (bucket, key, value) => { bucket.delete(key); bucket.set(key, value); return value; };

  async function build(session) {
    const key = sessionKey(session);
    // `pages` counts provider page reads and `spent` every provider read the
    // build makes, the membership read included, because each one is a
    // subrequest. Neither is account material.
    const state = { pageSize: PROBE_PAGE_SIZE, probeHonored: false, probeFellBack: false, probes: 0, pages: 0, owned: null, complete: false, spent: 0 };
    try {
      const index = await indexInventory(session, key, state);
      state.owned = index.totalCount;
      state.complete = true;
      return index;
    } finally {
      // One line per build, naming the decision. `owned` is the provider's own
      // count for the account, which is what tells a short page apart from a
      // complete one; like the scan's line it carries no license id, alias or
      // wallet address.
      try {
        // `probes` counts candidate reads, so it is bounded by the ladder and
        // grows with neither the fleet nor anything account-specific.
        log(JSON.stringify({ event: "license_directory_pages", source: "licenses.list", pageSize: state.pageSize, probeHonored: state.probeHonored, probeFellBack: state.probeFellBack, probes: state.probes, pages: state.pages, owned: state.owned, complete: state.complete }));
      } catch {
        // Diagnostics never outrank the build's own outcome: a logger that
        // throws must not replace a fail-closed error with its own failure.
      }
    }
  }

  // The caller's `readPage` is one provider subrequest per call. A build that
  // would spend past the budget stops here instead of letting the platform's
  // own subrequest ceiling become the answer to the search.
  /**
   * The ladder both builds start with: ask for the largest candidate page, and
   * when the provider refuses it ask for the next one down rather than giving up,
   * so an oversized page costs the build a probe instead of its whole chance.
   *
   * Every candidate refused falls back to the size the build asked for before the
   * ladder existed and behaves exactly as it did then: the retry stays the
   * previous behaviour rather than adding a failure of its own, and a provider
   * that is simply down still surfaces its original error.
   */
  async function probeFirstPage(session, state, readPageWithinBudget) {
    let first = null;
    let requested = PAGE_SIZE;
    let firstRefusal;
    for (const candidate of PROBE_PAGE_SIZES) {
      state.probes += 1;
      try {
        const pageRows = await readPageWithinBudget(0, candidate);
        if (!candidateHonored(pageRows)) continue;
        first = pageRows;
        requested = candidate;
        break;
      } catch (error) {
        if (error?.code === "LICENSE_DIRECTORY_SUBREQUEST_BUDGET") throw error;
        firstRefusal ??= error;
      }
    }
    if (first !== null) return { first, requested };
    try {
      const fallback = await readPageWithinBudget(0, PAGE_SIZE);
      state.probeFellBack = true;
      return { first: fallback, requested: PAGE_SIZE };
    } catch (retryError) {
      if (retryError?.code === "LICENSE_DIRECTORY_SUBREQUEST_BUDGET") throw retryError;
      throw firstRefusal ?? retryError;
    }
  }

  /**
   * The envelope a build in progress answers with: the same shape a completed
   * search has, with coverage naming exactly how far the index got and no license
   * rows, because the rows are not what this answer is claiming to have.
   */
  function buildingResult(selection, progress) {
    return {
      query: selection.query,
      licenses: [],
      pagination: pageInfo(selection.page, selection.pageSize, 0, 0),
      coverage: { state: "building", indexedCount: progress.indexedCount, providerTotal: progress.providerTotal, indexedAt: null },
      counts: { all: 0, reporting: 0, leased: 0, bound: 0, flagged: 0, transit: 0 },
    };
  }

  /**
   * Build the durable index for one account, or resume the build an earlier
   * invocation started.
   *
   * A complete stored snapshot is always answered from the store: served as it is
   * while it is current, and served with a refresh beside it once it is old,
   * because the rows to show are already here and the operator's wait for the
   * provider should not be. A first durable read may seed a complete identity
   * catalog from `licenses.ids`; that skeleton is served immediately while a
   * detailed replacement builds behind it. Only a snapshot past the maximum age,
   * or no snapshot at all when the seed cannot be trusted, is built in front of
   * the operator. In every other case this invocation spends at most the durable
   * budget on provider page reads, queues every page it indexed and the progress
   * that implies, and answers with that progress when the budget runs out, so the
   * next invocation continues instead of starting over.
   */
  async function buildDurable(session, key, { refresh = false, seed = false, background = null, waitForRefresh = false } = {}) {
    const state = { pageSize: null, probeHonored: false, probeFellBack: false, probes: 0, pages: 0, owned: null, indexed: 0, complete: false, spent: 0 };
    try {
      const result = store.withBuildLease
        ? await coordinatedInventory(session, key, state, refresh, seed, background, waitForRefresh)
        : await indexInventoryDurable(session, key, state, refresh, seed, background, waitForRefresh);
      state.owned = result.totalCount;
      state.indexed = result.indexedCount;
      state.complete = result.complete;
      if (!result.complete) return { state: "building", progress: { indexedCount: result.indexedCount, providerTotal: result.totalCount } };
      // A snapshot that owes a refresh is served with the replacement's own
      // progress beside it; one inside the refresh interval is served as the
      // current index it is. Either way the stored rows are the whole answer.
      return result.refreshing
        ? { state: "ready", index: result.index, refreshing: result.refreshing, detailsComplete: result.detailsComplete !== false }
        : { state: "ready", index: result.index, detailsComplete: result.detailsComplete !== false };
    } catch (error) {
      // The pages this build appended are already durable, so a fail-closed
      // completeness or integrity check must drop them rather than leave a prefix
      // that every later attempt resumes from and fails against the same way. A
      // store that cannot drop its own rows does not replace the reason the build
      // failed: that failure is still the answer this invocation owes.
      if (!store.withBuildLease && FAIL_CLOSED_INDEX_CODES.has(error?.code)) {
        try {
          store.reset(key);
        } catch {
          // Nothing better is available here; the original error still surfaces.
        }
      }
      throw error;
    } finally {
      // One line per invocation, naming the durable decision and never an account
      // identifier: `owned` is the provider's own count, `indexed` what the store
      // holds, and neither is a license id, alias or wallet address.
      try {
        log(JSON.stringify({ event: "license_directory_index", source: "licenses.list", pageSize: state.pageSize, probes: state.probes, pages: state.pages, owned: state.owned, indexed: state.indexed, complete: state.complete }));
      } catch {
        // Diagnostics never outrank the build's own outcome.
      }
    }
  }

  /**
   * The store slot a refresh builds into, beside the account's own slot.
   *
   * The two are separate because the rows under the account's key are the only
   * complete index that account has: a refresh writing into that slot would have
   * to drop the rows it is about to replace, and every search until the refresh's
   * last page would then have nothing complete to answer from - which is the wait
   * this path exists to remove. The suffix is the account's own key, which the
   * store already bounds as a storage identifier, plus one word.
   */
  function refreshSlot(key) {
    return `${key}:refresh`;
  }

  /**
   * A membership seed is a usable identity catalog, but not yet the detailed
   * license projection the list endpoint supplies. The durable store has no
   * extra schema column for that state: a complete row set with a null page size
   * is reserved for this one purpose. Empty accounts never use the marker - they
   * still make the list probe so a transiently empty membership read cannot turn
   * into a complete empty inventory.
   */
  function detailsPending(state) {
    return state?.complete === true && state.pageSize === null && Number.isSafeInteger(state.providerTotal) && state.providerTotal > 0;
  }

  /** Ensure the durable refresh marker is strictly newer than the snapshot stamp. */
  function nextRefreshStamp(indexedAt) {
    const floor = Date.parse(indexedAt) + 1;
    const observed = now();
    const timestamp = Number.isFinite(observed) ? Math.max(Math.ceil(observed), floor) : floor;
    return new Date(timestamp).toISOString();
  }

  /** One account's stored snapshot, in the shape a search serves it. */
  function snapshotIndex(key, persisted) {
    const cached = snapshotIndexes.get(persisted.records);
    if (cached?.key === key && cached.indexedAt === persisted.state.indexedAt) return cached.index;
    const index = assembleIndex(key, persisted.records, persisted.state.providerTotal ?? persisted.records.length, persisted.state.indexedAt);
    snapshotIndexes.set(persisted.records, { key, indexedAt: persisted.state.indexedAt, index });
    return index;
  }

  async function coordinatedInventory(session, key, state, refresh, seed, background, waitForRefresh = false) {
    const persisted = await store.loadFresh(key);
    if (persisted?.state.complete && now() - Date.parse(persisted.state.indexedAt) <= LICENSE_CATALOG_TTL_MS) {
      const index = snapshotIndex(key, persisted);
      const pendingDetails = detailsPending(persisted.state);
      const refreshOwed = persisted.state.updatedAt !== persisted.state.indexedAt;
      if (!refresh && !pendingDetails && !refreshOwed && now() - Date.parse(persisted.state.indexedAt) <= ttlMs) {
        return { complete: true, totalCount: index.totalCount, indexedCount: index.records.length, index, refreshing: null, detailsComplete: true };
      }
      return serveSnapshotAndRefresh(session, key, persisted, index, refresh, pendingDetails, background, waitForRefresh);
    }
    const attempt = await store.withBuildLease(key, async () => {
      try {
        return await indexInventoryDurable(session, key, state, refresh, seed, background, waitForRefresh);
      } catch (error) {
        if (FAIL_CLOSED_INDEX_CODES.has(error?.code)) {
          store.reset(key);
          await store.flush();
        }
        throw error;
      }
    });
    if (attempt.acquired) return attempt.value;
    // Another isolate is seeding/building this account. Return its durable
    // progress instead of walking the same provider pages in this invocation.
    const latest = await store.loadFresh(key);
    return { complete: false, totalCount: latest?.state.providerTotal ?? null, indexedCount: latest?.state.indexedCount ?? 0 };
  }

  /**
   * The durable path: answer from the best complete snapshot the store holds, and
   * only build one in front of the operator when there is nothing complete to
   * answer with.
   *
   *   - a snapshot inside the refresh interval is simply current, and is answered
   *     with no upstream read at all;
   *   - a snapshot past the refresh interval is still an answer, served as it is
   *     with a refresh beside it, so the wait for the provider is never on the
   *     operator's screen while the rows to show are already here;
   *   - a snapshot past the maximum age is not served as current, and its rows go
   *     with the refresh that could never finish it.
   */
  async function indexInventoryDurable(session, key, state, refresh = false, seed = false, background = null, waitForRefresh = false) {
    const persisted = await store.load(key);
    if (persisted?.state.complete === true) {
      const pendingDetails = detailsPending(persisted.state);
      const age = now() - Date.parse(persisted.state.indexedAt);
      if (age <= LICENSE_DIRECTORY_SNAPSHOT_MAX_AGE_MS) {
        const index = snapshotIndex(key, persisted);
        state.pageSize = persisted.state.pageSize;
        state.owned = index.totalCount;
        state.indexed = index.records.length;
        // A rebuild the operator asked for skips the freshness shortcut: the
        // whole point of `refresh=1` is to replace a snapshot that is still
        // inside its TTL.
        if (!refresh && age <= ttlMs && !pendingDetails) return Object.freeze({ complete: true, totalCount: index.totalCount, indexedCount: index.records.length, index, refreshing: null, detailsComplete: true });
        return await serveSnapshotAndRefresh(session, key, persisted, index, refresh, pendingDetails, background, waitForRefresh);
      }
      // Past the maximum age the snapshot is not served as current, whatever else
      // happens: the rows go, and the refresh built against those rows goes with
      // them, so the answer the operator waits for here is a current index rather
      // than the same snapshot being served for as long as the account searches.
      store.reset(key);
      store.reset(refreshSlot(key));
    }
    // The whole-account membership read is fast and already carries the safe
    // identity facts (id, alias, bound, leased, and attestation). Persist that
    // usable skeleton immediately, then let the detailed `licenses.list` walk
    // fill a replacement slot behind it. This is the first-paint path for a
    // large fleet: the operator can browse and search all IDs while the slower
    // health/device/lease metadata catches up.
    if (seed && persisted?.state.complete !== true && persisted) {
      // A search or another inventory caller may have left a detailed prefix in
      // the account slot. It is not a complete answer and cannot be appended to
      // by the membership seed, so replace that unusable prefix with the safe
      // identity catalog before the detail replacement starts behind it.
      store.reset(key);
    }
    if (seed) {
      const seeded = await seedMembershipSnapshot(session, key, state);
      if (seeded) return seeded;
    }
    return await walkDurable(session, key, key, state);
  }

  /**
   * Serve the complete snapshot, and refresh behind the answer.
   *
   * Every answer of a dusty episode is the snapshot: the rows already in the
   * store, stamped as served-old, with the replacement building beside the
   * answer rather than in front of it. No request in the episode spends the
   * operator's wait on the provider, and every request in between keeps
   * answering from the snapshot - with the replacement's own progress beside it
   * - until a build that reached the provider's total replaces it.
   *
   * The stamp is the durable half of "this snapshot was served old, so the next
   * request owes the refresh": completing a build always writes `updatedAt`
   * equal to `indexedAt`, so the two stamps differing is exactly the owed
   * refresh, and it survives the isolate that served this answer. Without it an
   * isolate recycled mid-refresh would leave a snapshot no later isolate knew to
   * replace.
   */
  async function serveSnapshotAndRefresh(session, key, persisted, index, force = false, pendingDetails = false, background = null, waitForRefresh = false) {
    // A forced refresh - `refresh=1` - has already asked for the wait, so this
    // invocation builds the replacement in front of the operator instead of
    // building it behind the answer. It still never starts a second walk over a
    // slot that already has one: a replacement already running is the rebuild
    // that was asked for, so the forced read waits for that one.
    if (force && !store.withBuildLease) {
      const replacement = await beginRefresh(session, key, persisted, background).promise;
      if (replacement.index) {
        return Object.freeze({ complete: true, totalCount: replacement.index.records.length, indexedCount: replacement.index.records.length, index: replacement.index, refreshing: null, detailsComplete: true });
      }
      return Object.freeze({
        complete: true,
        totalCount: index.totalCount,
        indexedCount: index.records.length,
        index,
        refreshing: { indexedCount: replacement.indexedCount, providerTotal: replacement.providerTotal ?? index.totalCount },
        detailsComplete: !pendingDetails,
      });
    }
    // A snapshot past the refresh interval is still an answer: it is served as it
    // is, with the replacement building behind the response, so the wait for the
    // provider is never on the operator's screen while the rows to show are
    // already here. The stamp below records durably that this snapshot was served
    // old, and the replacement is handed to the request boundary through
    // `background` because it outlives the response that started it.
    if (!store.withBuildLease && persisted.state.updatedAt === persisted.state.indexedAt) {
      store.complete(key, { indexedAt: persisted.state.indexedAt, updatedAt: nextRefreshStamp(persisted.state.indexedAt) });
    }
    const entry = beginRefresh(session, key, persisted, background);
    // A forced refresh of a still-fresh snapshot must persist its owed-refresh
    // marker before answering, otherwise a poll in another isolate could report
    // the old snapshot as ready and stop before the new segment finishes.
    if (force && store.withBuildLease && waitForRefresh) {
      // Private callers such as the wallet-scoped License Pass adapter cannot
      // use the old complete snapshot while a forced replacement is pending.
      // Wait for the bounded durable segment to finish; if it reaches the
      // provider/D1 budget first, return its indexing marker so the caller can
      // fail closed and resume on a later request. The public inventory UI keeps
      // the fast snapshot-and-refresh behavior unless it opts into this contract.
      const replacement = await entry.promise;
      if (replacement.index) {
        return Object.freeze({ complete: true, totalCount: replacement.index.totalCount, indexedCount: replacement.index.records.length, index: replacement.index, refreshing: null, detailsComplete: true });
      }
      return Object.freeze({
        complete: true,
        totalCount: index.totalCount,
        indexedCount: index.records.length,
        index,
        refreshing: { indexedCount: replacement.indexedCount ?? 0, providerTotal: replacement.providerTotal ?? index.totalCount },
        detailsComplete: !pendingDetails,
      });
    }
    if (force && store.withBuildLease) await entry.started;
    return Object.freeze({
      complete: true,
      totalCount: index.totalCount,
      indexedCount: index.records.length,
      index,
      refreshing: refreshProgress(entry, index),
      detailsComplete: !pendingDetails,
    });
  }

  /**
   * Start the replacement for one account, or join the one already running.
   *
   * The entry is registered before the walk begins, so a read that arrives while
   * this one is still setting the walk up joins it instead of reserving a second
   * slot: one account has one replacement in flight at a time in this isolate,
   * which is what keeps two concurrent reads from walking the same rows twice.
   * A segment that stops on its budget stays behind as its own progress, so the
   * next read resumes it and reports the counts it reached rather than starting
   * from zero.
   *
   * `background` is the request boundary's handle on work that outlives the
   * response - on the Worker, the execution context's `waitUntil`, so the
   * replacement is not killed when the response returns. Without one the
   * rejection is still handled here rather than left unhandled.
   */
  function beginRefresh(session, key, persisted, background) {
    const existing = refreshes.get(key);
    if (existing?.running === true) return existing;
    const entry = existing ?? { running: false, state: null, progress: null, promise: null, superseded: false };
    if (!existing) {
      // Bound the isolate's registry the way the caches beside it are bounded. A
      // segment that is not running is the safe one to drop: the durable slot
      // still holds its prefix, so only the in-memory counts go, while a running
      // one is exactly the reservation that keeps a second read from walking the
      // same rows.
      if (refreshes.size >= MAX_CACHE_ENTRIES) {
        for (const [candidate, held] of refreshes) {
          if (held.running === false) { refreshes.delete(candidate); break; }
        }
      }
      refreshes.set(key, entry);
    }
    entry.running = true;
    // The segment measures its own progress. It is deliberately a fresh object
    // rather than the answering invocation's: that invocation stamps its own
    // counts on its own state on the way out, and those must never overwrite the
    // counts a walk that is still running is reporting.
    entry.state = refreshState();
    entry.superseded = false;
    entry.started = new Promise(resolve => { entry.startResolved = resolve; });
    entry.promise = refreshBehind(session, key, entry, persisted).then(result => {
      entry.startResolved();
      if (refreshes.get(key) !== entry) return result;
      // A promoted replacement is the account's new snapshot: the next read
      // answers from it and owes no refresh, so the reservation goes with it.
      if (result?.index) {
        refreshes.delete(key);
        return result;
      }
      // Progress, not failure: the rows are durable in the replacement's slot,
      // and the next read is the one that continues them.
      entry.running = false;
      entry.progress = { indexedCount: result.indexedCount ?? 0, providerTotal: result.providerTotal ?? null };
      return result;
    }, error => {
      entry.startResolved();
      if (refreshes.get(key) === entry) refreshes.delete(key);
      throw error;
    });
    // The replacement outlives the response, so its rejection has to be someone's
    // to catch: the request boundary's handle when there is one, and this
    // isolate's own quiet catch otherwise.
    if (typeof background === "function") {
      try { background(entry.promise); } catch { entry.promise.catch(() => {}); }
    } else {
      entry.promise.catch(() => {});
    }
    return entry;
  }

  /**
   * One replacement segment's own measure of how far it has got. It is the same
   * shape the durable build carries, so `walkDurable` reads it the same way it
   * reads the account slot's.
   */
  function refreshState() {
    return { pageSize: null, probeHonored: false, probeFellBack: false, probes: 0, pages: 0, owned: null, indexed: 0, complete: false, spent: 0 };
  }

  /**
   * The counts a served snapshot reports for the replacement beside it: the
   * segment running now when there is one, otherwise the last counts a finished
   * segment reported, and the snapshot's own total only when nothing has been
   * measured yet.
   */
  function refreshProgress(entry, index) {
    const live = entry.state;
    const indexedCount = Math.max(
      Number.isSafeInteger(entry.progress?.indexedCount) ? entry.progress.indexedCount : 0,
      Number.isSafeInteger(live?.indexed) ? live.indexed : 0,
    );
    const providerTotal = Number.isSafeInteger(live?.owned)
      ? live.owned
      : Number.isSafeInteger(entry.progress?.providerTotal) ? entry.progress.providerTotal : index.totalCount;
    return { indexedCount, providerTotal };
  }

  /**
   * Seed a durable account slot from the verified whole-account membership read.
   * The seed is deliberately limited to non-empty memberships: an empty list has
   * to be confirmed by `licenses.list` before NodeHub can claim the account is
   * empty. The list walk later promotes a detailed replacement atomically.
   */
  async function seedMembershipSnapshot(session, key, state) {
    const budget = Math.max(2, subrequestBudget - LICENSE_DIRECTORY_DURABLE_RESERVE);
    if (state.spent >= budget) return null;
    state.spent += 1;
    const membership = await readMembership(session);
    if (!Array.isArray(membership)) throw new ProviderError("LICENSE_DIRECTORY_SOURCE_INVALID", 502);
    if (membership.length === 0) return null;
    if (membership.length > MAX_RECORDS) throw new ProviderError("LICENSE_DIRECTORY_TOO_LARGE", 503);
    const seen = new Set();
    const records = membership.map(identity => {
      if (!identity || typeof identity.id !== "string" || !identity.id || seen.has(identity.id)) throw new ProviderError("LICENSE_DIRECTORY_INCOMPLETE", 503);
      seen.add(identity.id);
      const row = { id: identity.id, alias: identity.alias, isBound: identity.isBound, isLeased: identity.isLeased, attested: identity.attested, attestationTier: identity.attestationTier };
      const projected = projectLicense(row, identity);
      if (!projected || projected.id !== identity.id) throw new ProviderError("LICENSE_DIRECTORY_PROJECTION_INVALID", 502);
      // `sourcePage` is intentionally absent: membership has no list-page order,
      // and exact license reads do not rely on this optional detail hint.
      return Object.freeze({ ...projected });
    });
    const indexedAt = new Date(now()).toISOString();
    const updatedAt = nextRefreshStamp(indexedAt);
    store.append(key, { records, pageSize: null, providerTotal: records.length, startedAt: null, updatedAt: indexedAt });
    // Arm the detailed replacement before returning. The first response still
    // spends only the membership read; the browser's next bounded poll can start
    // the list walk immediately instead of paying an extra arm-only round trip.
    store.complete(key, { indexedAt, updatedAt });
    state.pageSize = null;
    state.owned = records.length;
    state.indexed = records.length;
    state.complete = true;
    return Object.freeze({
      complete: true,
      totalCount: records.length,
      indexedCount: records.length,
      index: assembleIndex(key, records, records.length, indexedAt),
      refreshing: { indexedCount: 0, providerTotal: records.length },
      detailsComplete: false,
    });
  }

  /**
   * Build the replacement index behind the answer, or resume the one an earlier
   * invocation started.
   *
   * The replacement is built under its own slot and promoted only once it has
   * proved itself complete against the provider's own total, so the rows a search
   * is answering from are untouched until there is a whole index to replace them
   * with, and a refresh that cannot finish leaves a complete snapshot serving
   * rather than an operator waiting for one. A failure here is therefore logged
   * and swallowed: the snapshot is an answer, and a refresh that cannot be built
   * is not the same thing as a search that cannot be answered.
   *
   * It returns the promoted index, or how far the replacement has got - which is
   * progress rather than failure, and is what the next request continues.
   */
  async function refreshBehind(session, key, entry, persisted) {
    if (!store.withBuildLease) return refreshBehindOwned(session, key, entry, persisted);
    const attempt = await store.withBuildLease(key, async () => {
      const current = await store.load(key);
      // Invalidation revokes the old generation. It must be seeded again from
      // current membership, never restored from the snapshot captured earlier.
      if (!current?.state.complete) return { indexedCount: 0, providerTotal: null };
      if (current.revision !== persisted.revision && !detailsPending(current.state)
        && current.state.updatedAt === current.state.indexedAt
        && now() - Date.parse(current.state.indexedAt) <= ttlMs) {
        return { index: snapshotIndex(key, current) };
      }
      if (current.state.updatedAt === current.state.indexedAt) {
        store.complete(key, { indexedAt: current.state.indexedAt, updatedAt: nextRefreshStamp(current.state.indexedAt) });
        await store.flush();
      }
      entry.startResolved();
      return refreshBehindOwned(session, key, entry, current);
    });
    if (attempt.acquired) return attempt.value;
    const progress = await store.loadFresh(refreshSlot(key));
    return { indexedCount: progress?.state.indexedCount ?? 0, providerTotal: progress?.state.providerTotal ?? persisted.state.providerTotal };
  }

  async function refreshBehindOwned(session, key, entry, persisted) {
    const state = entry.state;
    const slot = refreshSlot(key);
    try {
      let stored = await store.load(slot);
      // A replacement has to be newer than the snapshot it replaces: a complete
      // slot that is not is a leftover from a snapshot that is already gone, and
      // it is dropped rather than promoted.
      if (stored?.state.complete === true && Date.parse(stored.state.indexedAt) <= Date.parse(persisted.state.indexedAt)) {
        store.reset(slot);
        stored = null;
      }
      // An unfinished replacement carries the snapshot it was started against in
      // its `started_at`, so rows left behind by an earlier snapshot's episode are
      // never resumed into this one: they would be the older read's aliases served
      // as the current index, and a replacement that is only partly this
      // snapshot's is not a replacement for it.
      if (stored && stored.state.startedAt !== persisted.state.indexedAt) {
        store.reset(slot);
        stored = null;
      }
      if (stored?.state.complete !== true) {
        const walked = await walkDurable(session, slot, key, state, persisted.state.indexedAt);
        // Out of budget: the rows this invocation read are durable, and the
        // progress they represent is the answer's refresh indicator.
        if (!walked.complete) return { indexedCount: walked.indexedCount, providerTotal: walked.totalCount };
      }
      const built = await store.load(slot);
      const totalCount = built?.state?.providerTotal ?? built?.records?.length ?? 0;
      // A verified alias write while this replacement ran makes the index wrong
      // on purpose, and the rows a replacement read before that write are not
      // allowed to promote over the rebuild it asked for: they go, and the
      // snapshot keeps answering until a later refresh reads the new state.
      if (entry.superseded) {
        store.reset(slot);
        return { indexedCount: state.indexed ?? 0, providerTotal: state.owned ?? null };
      }
      // Only the account's whole row set is a replacement: a slot whose records
      // and reported total disagree is never promoted, and the snapshot keeps
      // answering instead.
      if (!built || built.state.complete !== true || built.records.length !== totalCount) throw new ProviderError("LICENSE_DIRECTORY_INCOMPLETE", 503);
      // The swap, as one queued delta per slot: the old rows are deleted in the
      // same write that stores the new ones, so the account's slot never holds
      // both row sets at once and its record count can never double.
      store.reset(key);
      store.append(key, { records: built.records, pageSize: built.state.pageSize ?? null, providerTotal: totalCount, startedAt: null, updatedAt: built.state.indexedAt });
      store.complete(key, { indexedAt: built.state.indexedAt, updatedAt: built.state.indexedAt });
      store.reset(slot);
      return { index: assembleIndex(key, built.records, totalCount, built.state.indexedAt) };
    } catch (error) {
      // Rows a refresh cannot finish must not become the prefix every later
      // attempt resumes from and fails against the same way.
      if (FAIL_CLOSED_INDEX_CODES.has(error?.code)) {
        try {
          store.reset(slot);
        } catch {
          // The snapshot still answers; the original reason is logged below.
        }
      }
      try {
        // Counts only, and never an account identifier or a license id.
        log(JSON.stringify({ event: "license_directory_refresh_failed", source: "licenses.list", code: error?.code ?? "unknown", indexed: state.indexed ?? 0, owned: state.owned ?? null }));
      } catch {
        // Diagnostics never outrank the answer the store already holds.
      }
      // The count beside the failure is how far the refresh itself got, which is
      // what the indicator reports until the snapshot is replaced.
      return { indexedCount: state.indexed ?? 0, providerTotal: state.owned ?? null };
    }
  }

  /**
   * The resumable half of a durable build: read one slot's persisted rows, resume
   * from the number of records that could actually be read back, and stop at the
   * durable budget rather than at the platform's ceiling.
   *
   * The caller hands this walk a slot that is absent or holds an unfinished build.
   * A complete row set reaching here is dropped before anything is appended to it,
   * because appended records extend the same prefix: rebuilding on top of a
   * complete index is exactly how one slot would end up holding the account's
   * records twice.
   *
   * `origin` is the stamp a replacement is anchored to - the snapshot it replaces.
   * It is written as the slot's own start, which is what lets a later invocation
   * tell a replacement of this snapshot from rows an earlier one left behind. A
   * build of the account's own slot passes null and is stamped with its own start.
   */
  async function walkDurable(session, slot, indexKey, state, origin = null) {
    // Stop starting new batches after ten seconds. Provider reads have their
    // own ten-second timeout, keeping a segment inside the Worker background
    // lifetime and the longer database lease even on a slow provider.
    const deadline = Date.now() + 10_000;
    const budget = Math.max(2, subrequestBudget - LICENSE_DIRECTORY_DURABLE_RESERVE - (store.withBuildLease ? 4 : 0));
    const claimSubrequest = () => {
      if (state.spent >= budget || Date.now() >= deadline) throw new ProviderError("LICENSE_DIRECTORY_SUBREQUEST_BUDGET", 503);
      state.spent += 1;
    };
    const readPageWithinBudget = async (offset, take) => {
      claimSubrequest();
      state.pages += 1;
      return readPage(session, { offset, pageSize: take });
    };

    const stored = await store.load(slot);
    if (stored?.state.complete === true) store.reset(slot);
    const resume = stored?.state.complete === true ? null : stored;
    let records = resume ? [...resume.records] : [];
    let providerTotal = resume?.state.providerTotal ?? null;
    let pageSize = resume?.state.pageSize ?? null;
    let startedAt = resume?.state.startedAt ?? null;
    state.pageSize = pageSize;
    state.owned = providerTotal;
    state.indexed = records.length;
    const seen = new Set(records.map(record => record.id));
    let offset = records.length;

    // One membership read enriches every projection this invocation makes, and it
    // is read again rather than persisted: it is provider data, not index state.
    claimSubrequest();
    const membership = await readMembership(session);
    if (!Array.isArray(membership)) throw new ProviderError("LICENSE_DIRECTORY_SOURCE_INVALID", 502);
    const identityById = new Map(membership.filter(row => row && typeof row.id === "string").map(row => [row.id, row]));

    const appendPage = (pageRows, at, limit) => {
      if (!Array.isArray(pageRows) || pageRows.length > limit) throw new ProviderError("LICENSE_DIRECTORY_PAGE_INVALID", 502);
      if (pageRows.length === 0) throw new ProviderError("LICENSE_DIRECTORY_INCOMPLETE", 503);
      const projected = pageRows.map((row, index) => {
        const record = projectRow(row, at + index, identityById);
        // The same duplicate rule the in-process build applies: an index that
        // holds one license twice is not an index of that account.
        if (seen.has(record.id)) throw new ProviderError("LICENSE_DIRECTORY_INCOMPLETE", 503);
        seen.add(record.id);
        return record;
      });
      records.push(...projected);
      // The count this slot holds right now, which is what a refresh that stops
      // reports as its own progress.
      state.indexed = records.length;
      // Queued before the next page read, so an invocation that ends here has
      // already made this page durable.
      store.append(slot, { records: projected, pageSize, providerTotal, startedAt, updatedAt: new Date(now()).toISOString() });
    };

    if (pageSize === null) {
      let probed;
      try {
        probed = await probeFirstPage(session, state, readPageWithinBudget);
      } catch (error) {
        // The probe ladder can be the whole invocation when the provider refuses
        // every candidate and the budget is small. Nothing has been persisted yet,
        // so this is honest progress with no records rather than a failure: the
        // next invocation measures again from the same empty starting point.
        if (error?.code !== "LICENSE_DIRECTORY_SUBREQUEST_BUDGET" || state.spent < budget) throw error;
        state.indexed = records.length;
        return Object.freeze({ complete: false, totalCount: providerTotal, indexedCount: records.length });
      }
      const { first, requested } = probed;
      const adopted = adoptPageSize(first, requested);
      pageSize = adopted.size;
      state.pageSize = pageSize;
      // Honored means the first candidate, the one the whole build sizes itself
      // by, came back as a full page; a build that adopted a smaller candidate or
      // fell back is deliberately not honored.
      state.probeHonored = requested === PROBE_PAGE_SIZE && adopted.honored;
      providerTotal = totalCountFromRows(first);
      state.owned = providerTotal;
      if (providerTotal !== null && providerTotal > MAX_RECORDS) throw new ProviderError("LICENSE_DIRECTORY_TOO_LARGE", 503);
      startedAt = origin ?? new Date(now()).toISOString();
      // An empty first page is the whole index of an account the provider reports
      // as empty, not a truncated build: the in-process build ends its walk on the
      // same read and assembles an index with zero records. The provider's own
      // total has to agree that there is nothing to walk before this read is
      // terminal, and it stays terminal only here - a zero-row page at any later
      // offset still fails closed, which is what keeps a transiently empty page
      // from being laundered into a complete index for a large fleet.
      const reportedEmpty = providerTotal === 0 || providerTotal === null;
      if (first.length === 0 && reportedEmpty && identityById.size === 0 && membership.length === 0) {
        const indexedAt = new Date(now()).toISOString();
        // The store accepts an empty page only as the statement it is here: the
        // provider reported this account as empty. That statement is what lets a
        // slot holding no records be completed.
        store.append(slot, { records: [], pageSize, providerTotal: 0, startedAt, updatedAt: indexedAt });
        store.complete(slot, { indexedAt, updatedAt: indexedAt });
        state.indexed = 0;
        return Object.freeze({
          complete: true,
          totalCount: 0,
          indexedCount: 0,
          index: assembleIndex(indexKey, [], 0, indexedAt),
        });
      }
      appendPage(first, 0, requested);
      offset = records.length;
    }

    // The provider's own total ends the walk when it reports one; a short page is
    // the only end marker that exists when it does not, which is the same rule the
    // in-process build uses. When the provider gives us a total, the remaining
    // offsets are known before any of them are read. Fetch up to the existing
    // bounded concurrency in parallel, then append the results in offset order so
    // the durable prefix and its resume boundary remain deterministic. The old
    // durable path spent one network round-trip per page here, which made a
    // 5,005-row account (especially at the provider's 20-row cap) feel like a
    // multi-minute blocking snapshot even though every read was independent.
    if (providerTotal !== null) {
      while (offset < providerTotal) {
        const available = budget - state.spent;
        if (available <= 0 || Date.now() >= deadline) {
          state.indexed = records.length;
          return Object.freeze({ complete: false, totalCount: providerTotal, indexedCount: records.length });
        }
        if (offset > MAX_RECORDS) throw new ProviderError("LICENSE_DIRECTORY_TOO_LARGE", 503);
        const batchSize = Math.min(MAX_CONCURRENCY, available);
        const offsets = [];
        for (let next = offset; next < providerTotal && offsets.length < batchSize; next += pageSize) offsets.push(next);
        const pages = await Promise.all(offsets.map(pageOffset => readPageWithinBudget(pageOffset, pageSize)));
        pages.forEach((pageRows, index) => appendPage(pageRows, offsets[index], pageSize));
        // Advance by the requested ranges, not by the returned row count. A
        // short non-terminal page will therefore be caught by the final total
        // comparison instead of causing a speculative batch to start at a
        // shifted offset; any such failure resets the durable prefix.
        offset = offsets.at(-1) + pageSize;
      }
    } else {
      while (offset < providerTotal || providerTotal === null) {
        if (state.spent >= budget || Date.now() >= deadline) {
          state.indexed = records.length;
          return Object.freeze({ complete: false, totalCount: providerTotal, indexedCount: records.length });
        }
        if (offset > MAX_RECORDS) throw new ProviderError("LICENSE_DIRECTORY_TOO_LARGE", 503);
        const pageRows = await readPageWithinBudget(offset, pageSize);
        appendPage(pageRows, offset, pageSize);
        offset = records.length;
        if (pageRows.length < pageSize) break;
      }
    }
    // Never complete on a disagreement: the index is complete only when the
    // records it holds are the records the provider said the account has.
    if (providerTotal !== null && records.length !== providerTotal) throw new ProviderError("LICENSE_DIRECTORY_INCOMPLETE", 503);
    const indexedAt = new Date(now()).toISOString();
    // Completing writes the two stamps equal, which is what tells the next
    // request this row set owes no refresh.
    store.complete(slot, { indexedAt, updatedAt: indexedAt });
    state.indexed = records.length;
    return Object.freeze({
      complete: true,
      totalCount: providerTotal ?? records.length,
      indexedCount: records.length,
      index: assembleIndex(indexKey, records, providerTotal ?? records.length, indexedAt),
    });
  }

  async function indexInventory(session, key, state) {
    const claimSubrequest = () => {
      if (state.spent >= subrequestBudget) throw new ProviderError("LICENSE_DIRECTORY_SUBREQUEST_BUDGET", 503);
      state.spent += 1;
    };
    const readPageWithinBudget = async (offset, take) => {
      claimSubrequest();
      state.pages += 1;
      return readPage(session, { offset, pageSize: take });
    };
    const rows = [];
    const addPage = (pageRows, offset, limit) => {
      if (!Array.isArray(pageRows) || pageRows.length > limit) throw new ProviderError("LICENSE_DIRECTORY_PAGE_INVALID", 502);
      pageRows.forEach((row, index) => rows.push({ row, offset: offset + index }));
    };
    // The first read is the measurement, and the ladder behind it keeps the error
    // from the largest refused candidate, so a build the provider serves nothing
    // surfaces that provider failure instead of one the ladder invented.
    const { first, requested } = await probeFirstPage(session, state, readPageWithinBudget);
    const adopted = adoptPageSize(first, requested);
    const pageSize = adopted.size;
    state.pageSize = pageSize;
    // Honored means the first candidate, the one the whole build used to size
    // itself, came back as a full page. With a reported total a smaller account
    // still counts, because `min(probe, total)` is exactly what a provider
    // honoring the request must return; a shorter page that reports no total is
    // recorded as not honored, because the account's size and the provider's own
    // cap cannot be told apart. A build that adopted a smaller candidate or fell
    // back is deliberately not honored.
    state.probeHonored = requested === PROBE_PAGE_SIZE && adopted.honored;
    addPage(first, 0, requested);
    const reportedTotal = totalCountFromRows(first);
    state.owned = reportedTotal;
    if (reportedTotal !== null && reportedTotal > MAX_RECORDS) throw new ProviderError("LICENSE_DIRECTORY_TOO_LARGE", 503);
    // Some provider responses keep the observed 20-row page size even when a
    // larger take is requested, and a build never mixes page sizes: the probe
    // above measured the provider's boundary into `pageSize` and every later
    // read reuses it, so the index never skips a range and fails closed only
    // when the provider truly drifts.
    if (reportedTotal !== null) {
      const offsets = [];
      for (let offset = pageSize; offset < reportedTotal; offset += pageSize) offsets.push(offset);
      for (const batch of chunk(offsets, MAX_CONCURRENCY)) {
        const pages = await Promise.all(batch.map(offset => readPageWithinBudget(offset, pageSize)));
        pages.forEach((pageRows, index) => addPage(pageRows, batch[index], pageSize));
      }
    } else {
      let offset = first.length;
      let pageRows;
      while (first.length === pageSize || (rows.length > 0 && rows.at(-1)?.row)) {
        if (offset > MAX_RECORDS) throw new ProviderError("LICENSE_DIRECTORY_TOO_LARGE", 503);
        pageRows = await readPageWithinBudget(offset, pageSize);
        addPage(pageRows, offset, pageSize);
        if (pageRows.length < pageSize) break;
        offset += pageRows.length;
      }
    }

    const seen = new Set();
    const orderedRows = rows.sort((left, right) => left.offset - right.offset).map(({ row, offset }) => {
      if (!row || typeof row.id !== "string" || !row.id || seen.has(row.id)) throw new ProviderError("LICENSE_DIRECTORY_INCOMPLETE", 503);
      seen.add(row.id);
      return { row, offset };
    });
    if (reportedTotal !== null && seen.size !== reportedTotal) throw new ProviderError("LICENSE_DIRECTORY_INCOMPLETE", 503);

    claimSubrequest();
    const membership = await readMembership(session);
    if (!Array.isArray(membership)) throw new ProviderError("LICENSE_DIRECTORY_SOURCE_INVALID", 502);
    if (first.length === 0 && reportedTotal === null && membership.length > 0) throw new ProviderError("LICENSE_DIRECTORY_INCOMPLETE", 503);
    const identityById = new Map(membership.filter(row => row && typeof row.id === "string").map(row => [row.id, row]));
    const records = orderedRows.map(({ row, offset }) => projectRow(row, offset, identityById));
    return assembleIndex(key, records, reportedTotal ?? records.length, new Date(now()).toISOString());
  }

  /** One projected record, at the offset the provider's page walk found it. */
  function projectRow(row, offset, identityById) {
    if (!row || typeof row.id !== "string" || !row.id) throw new ProviderError("LICENSE_DIRECTORY_INCOMPLETE", 503);
    const projected = projectLicense(row, identityById.get(row.id));
    if (!projected || projected.id !== row.id) throw new ProviderError("LICENSE_DIRECTORY_PROJECTION_INVALID", 502);
    return Object.freeze({ ...projected, sourcePage: Math.floor(offset / PROVIDER_PAGE_SIZE) + 1 });
  }

  /**
   * The searchable form of a projected record set. Both builds end here, so a
   * served index is assembled from the same rules whether it came from one
   * invocation or was read back from the durable store.
   */
  function assembleIndex(key, records, totalCount, indexedAt) {
    const recordsById = new Map();
    for (const record of records) recordsById.set(record.id, record);
    // Search grams are built on the first search, not while serving inventory.
    return Object.freeze({
      key,
      indexedAt,
      records,
      recordsById,
      totalCount,
    });
  }

  const searchIndexes = new WeakMap();

  function searchIndexFor(index) {
    const cached = searchIndexes.get(index);
    if (cached) return cached;
    const suffixIndex = new Map();
    const trigramIndex = new Map();
    for (const record of index.records) {
      const suffix = compactId(record.id).slice(-4);
      if (suffix.length === 4) {
        if (!suffixIndex.has(suffix)) suffixIndex.set(suffix, new Set());
        suffixIndex.get(suffix).add(record.id);
      }
      for (const gram of grams(searchText(record))) {
        if (!trigramIndex.has(gram)) trigramIndex.set(gram, new Set());
        trigramIndex.get(gram).add(record.id);
      }
    }
    const built = { suffixIndex, trigramIndex };
    searchIndexes.set(index, built);
    return built;
  }

  async function getGroups(session) {
    const key = sessionKey(session);
    const cached = groupCache.get(key);
    if (cached?.groups && cached.expires > now()) return touch(groupCache, key, cached);
    if (cached?.pending) return cached.pending;
    if (groupCache.size >= MAX_CACHE_ENTRIES) groupCache.delete(groupCache.keys().next().value);
    const pending = Promise.resolve().then(async () => {
      const rawGroups = await readGroups(session);
      if (!Array.isArray(rawGroups) || rawGroups.length > MAX_GROUPS) throw new ProviderError("LICENSE_DIRECTORY_SOURCE_INVALID", 502);
      return { key, groups: rawGroups.map(projectGroup).sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id)), indexedAt: new Date(now()).toISOString() };
    });
    groupCache.set(key, { pending });
    pending.then(value => {
      if (groupCache.get(key)?.pending !== pending) return;
      groupCache.set(key, { ...value, expires: now() + ttlMs });
    }, () => {
      if (groupCache.get(key)?.pending === pending) groupCache.delete(key);
    });
    return pending;
  }

  /**
   * Load the account's index, from the isolate cache when it is warm, from the
   * durable store whenever it holds a complete snapshot there, and otherwise by
   * building it. The result says which of the two things it is: a ready index -
   * with a refresh indicator when that snapshot is old enough to be replaced - or
   * the honest progress of a build that has not finished.
   */
  async function load(session, { refresh = false, seed = false, background = null, waitForRefresh = false } = {}) {
    const key = sessionKey(session);
    const cached = cache.get(key);
    // A forced rebuild skips the warm answer: replacing it is what it was asked
    // for. A forced request that meets a normal build already in flight queues
    // one forced walk behind it rather than starting a second walk in parallel;
    // the queued promise is shared by any other forced callers.
    if (!store?.withBuildLease && !refresh && cached?.result && cached.expires > now() && (seed || cached.result.detailsComplete !== false)) return touch(cache, key, cached).result;
    const startBuild = (forced, allowSeed) => {
      if (cache.size >= MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value);
      const pending = store
        ? buildDurable(session, key, { refresh: forced, seed: allowSeed, background, waitForRefresh })
        : build(session).then(index => ({ state: "ready", index, detailsComplete: true }));
      cache.set(key, { pending, refresh: forced });
      pending.then(result => {
        if (cache.get(key)?.pending !== pending) return;
        // A build that is still running is deliberately not cached: the next
        // request must continue it, and caching progress would replay a stale
        // answer until the TTL closed.
        // A served snapshot that owes a refresh is not cached either: the next
        // request is the one that replaces it, and a cached answer would hold that
        // replacement back for a whole TTL while the index stayed old.
        if (result.state === "building" || result.refreshing) cache.delete(key);
        else cache.set(key, { result, expires: now() + ttlMs });
      }, () => {
        if (cache.get(key)?.pending === pending) cache.delete(key);
      });
      return pending;
    };
    if (cached?.pending) {
      if (!refresh || cached.refresh === true) return cached.pending;
      const queued = cached.pending.then(() => startBuild(true, seed), () => startBuild(true, seed));
      cache.set(key, { pending: queued, refresh: true });
      return queued;
    }
    return startBuild(refresh, seed);
  }

  /**
   * The account's whole projected inventory, in the shape the inventory route
   * serves it: every row the index holds, the group list beside it, the facet
   * counts those rows imply, and the coverage that says how far the build got.
   *
   * This is the one read that answers with the complete row set instead of a
   * page, because it exists so the client can hold the fleet once and filter
   * locally rather than the provider being walked again on every interaction.
   * When no complete identity or detailed snapshot exists, a build answers with
   * honest progress and no rows: the caller keeps whatever complete snapshot it
   * already has on screen, which is the same rule the search route's building
   * envelope follows. A non-empty durable account normally reaches the identity
   * seed before this branch, so the first useful paint is not blank.
   */
  function presentInventory(body, query) {
    const ready = body.coverage.state === "complete" && !body.coverage.indexing && body.coverage.detailsComplete !== false;
    if (!ready || query.refresh) return { ...body, delivery: "full" };
    if (query.since && body.coverage.indexedAt === query.since) return { ...body, licenses: [], delivery: "unchanged" };
    if (query.view === "head" && body.licenses.length > LICENSE_INVENTORY_HEAD_ROWS) {
      return { ...body, licenses: body.licenses.slice(0, LICENSE_INVENTORY_HEAD_ROWS), delivery: "prefix" };
    }
    return { ...body, delivery: "full" };
  }

  async function snapshot(session, params = new URLSearchParams(), { background = null, waitForRefresh = false } = {}) {
    const query = parseLicenseInventoryQuery(params);
    const { refresh } = query;
    // Groups are part of the static catalog returned by this route. An explicit
    // inventory rebuild should re-read them too, while the client continues to
    // show its previous complete snapshot until the new response is ready.
    if (refresh) {
      const key = sessionKey(session);
      // Join an already-running group read just as the index path joins its
      // refresh promise. A second forced request must refresh a completed cache,
      // but it must not discard an in-flight read and spend that provider call a
      // second time for the same account.
      if (!groupCache.get(key)?.pending) groupCache.delete(key);
    }
    const [loaded, companion] = await Promise.all([
      load(session, { refresh, seed: true, background, waitForRefresh }),
      getGroups(session).then(index => ({ index, error: null }), error => ({ index: null, error })),
    ]);
    const groupIndex = companion.index;
    const groupsError = companion.error;
    // Optional groups never hide usable rows; ownership failures still fail the
    // whole request. The independent reads overlap on the cold catalog path.
    if (groupsError?.status === 401) throw groupsError;
    if (loaded.state === "building") {
      return {
        state: "building",
        licenses: [],
        groups: groupIndex?.groups ?? [],
        ...(groupsError ? { groupsError: groupsError.code ?? "PROVIDER_READ_FAILED" } : {}),
        counts: { all: 0, reporting: 0, leased: 0, bound: 0, flagged: 0, transit: 0 },
        coverage: { state: "building", indexedCount: loaded.progress.indexedCount, providerTotal: loaded.progress.providerTotal, indexedAt: null },
      };
    }
    const index = loaded.index;
    return presentInventory({
      // A row-complete index with an unavailable companion is still useful, but
      // it is not a fully ready catalog. Keep that distinction in the directory
      // result itself as well as the route's per-source status so a direct
      // caller cannot mistake an empty group list for a successful group read.
      state: groupsError ? "partial" : "ready",
      licenses: index.records,
      groups: groupIndex?.groups ?? [],
      ...(groupsError ? { groupsError: groupsError.code ?? "PROVIDER_READ_FAILED" } : {}),
      counts: summarize(index.records),
      coverage: {
        state: "complete",
        indexedCount: index.records.length,
        providerTotal: index.totalCount,
        indexedAt: index.indexedAt,
        ...(loaded.detailsComplete === false ? { detailsComplete: false } : {}),
        // A snapshot served while its replacement is underway names that
        // replacement's progress, exactly as the search route's coverage does.
        ...(loaded.refreshing ? { indexing: loaded.refreshing } : {}),
      },
    }, query);
  }

  // Progress has its own small response. Polling it can resume a durable segment
  // without serializing the fleet or re-reading groups, credits, and summaries.
  async function progress(session, params = new URLSearchParams(), { background = null } = {}) {
    assertAllowedKeys(params, []);
    const loaded = await load(session, { seed: true, background });
    const pending = loaded.state === "building" ? loaded.progress : loaded.refreshing;
    return {
      phase: pending || loaded.detailsComplete === false ? "indexing" : "ready",
      indexedCount: pending?.indexedCount ?? loaded.index?.records.length ?? 0,
      providerTotal: pending?.providerTotal ?? loaded.index?.totalCount ?? null,
      indexedAt: loaded.index?.indexedAt ?? null,
      detailsComplete: loaded.state === "ready" && loaded.detailsComplete !== false,
      pollAfterMs: pending || loaded.detailsComplete === false ? LICENSE_INDEX_PROGRESS_POLL_MS : null,
    };
  }

  async function search(session, params = new URLSearchParams(), { background = null } = {}) {
    const selection = parseLicenseDirectoryQuery(params);
    const loaded = await load(session, { background });
    if (loaded.state === "building") return buildingResult(selection, loaded.progress);
    // A snapshot request may have seeded the fast membership catalog while its
    // detailed list replacement is still running. Search keeps its original
    // fail-closed contract until that replacement is complete, so a direct
    // provider lookup remains the instant path for simple non-empty queries.
    if (loaded.detailsComplete === false) return buildingResult(selection, loaded.refreshing ?? { indexedCount: 0, providerTotal: loaded.index?.totalCount ?? null });
    return searchIndex(loaded, selection);
  }

  // Interactive directory consumers should reuse a ready catalog before doing
  // a provider lookup. This read never starts a whole-fleet build on a cold key.
  async function searchIfReady(session, params = new URLSearchParams()) {
    const selection = parseLicenseDirectoryQuery(params);
    const key = sessionKey(session);
    let loaded;
    if (store) {
      const persisted = await (store.loadFresh ? store.loadFresh(key) : store.load(key));
      if (!persisted?.state.complete || detailsPending(persisted.state)
        || persisted.state.updatedAt !== persisted.state.indexedAt
        || now() - Date.parse(persisted.state.indexedAt) > ttlMs) return null;
      loaded = { index: snapshotIndex(key, persisted), detailsComplete: true };
    } else {
      const cached = cache.get(key);
      if (!cached?.result || cached.expires <= now() || cached.result.detailsComplete === false || cached.result.refreshing) return null;
      loaded = cached.result;
    }
    return searchIndex(loaded, selection);
  }

  function searchIndex(loaded, selection) {
    const index = loaded.index;
    const search = searchIndexFor(index);
    let candidateIds;
    if (!selection.query) {
      candidateIds = new Set(index.records.map(record => record.id));
    } else {
      candidateIds = new Set();
      if (/^[a-z0-9]{4}$/.test(selection.query)) unionInto(candidateIds, search.suffixIndex.get(selection.query));
      const queryGrams = grams(selection.query);
      if (queryGrams.length) {
        const gramSets = queryGrams.map(gram => search.trigramIndex.get(gram) ?? new Set()).sort((left, right) => left.size - right.size);
        let trigramMatches = gramSets[0] ?? new Set();
        for (const gramSet of gramSets.slice(1)) trigramMatches = intersect(trigramMatches, gramSet);
        unionInto(candidateIds, trigramMatches);
      } else {
        unionInto(candidateIds, index.records.map(record => record.id));
      }
    }
    const queryMatches = [...candidateIds].map(id => index.recordsById.get(id)).filter(Boolean).filter(record => {
      if (selection.leasedOnly && record.isLeased !== true) return false;
      return !selection.query || searchText(record).includes(selection.query);
    });
    const matches = queryMatches.filter(record => matchesFilters(record, selection)).sort((left, right) => (left.alias ?? "").localeCompare(right.alias ?? "") || left.id.localeCompare(right.id));
    const start = (selection.page - 1) * selection.pageSize;
    // A snapshot that owes a refresh is still the complete index this answer is
    // built from: the indicator beside it names the replacement's progress, not
    // the coverage of the rows served here.
    const coverage = {
      state: "complete",
      indexedCount: index.records.length,
      providerTotal: index.totalCount,
      indexedAt: index.indexedAt,
      ...(loaded.detailsComplete === false ? { detailsComplete: false } : {}),
    };
    if (loaded.refreshing) coverage.indexing = loaded.refreshing;
    return {
      query: selection.query,
      licenses: matches.slice(start, start + selection.pageSize),
      pagination: pageInfo(selection.page, selection.pageSize, Math.max(0, Math.min(selection.pageSize, matches.length - start)), matches.length),
      counts: summarize(queryMatches),
      coverage,
    };
  }

  async function groups(session, params = new URLSearchParams()) {
    const selection = parseLicenseDirectoryGroupsQuery(params);
    const index = await getGroups(session);
    const filtered = selection.query ? index.groups.filter(group => `${group.name} ${group.id}`.toLocaleLowerCase().includes(selection.query)) : index.groups;
    return {
      query: selection.query,
      groups: filtered,
      coverage: { state: "complete", indexedCount: null, providerTotal: null, indexedAt: index.indexedAt },
    };
  }

  function invalidate(session) {
    const key = sessionKey(session);
    cache.delete(key);
    groupCache.delete(key);
    // A replacement already running read its rows before the write that made the
    // index wrong, so it is told not to promote them and stops being this
    // isolate's refresh in flight.
    const running = refreshes.get(key);
    if (running) {
      running.superseded = true;
      refreshes.delete(key);
    }
    // A verified alias write is the one event that makes an index wrong on
    // purpose rather than merely old, so the durable rows go with the in-memory
    // ones: the next search rebuilds from the provider instead of serving the
    // stored index for the rest of its TTL. The replacement a refresh may have
    // started goes with them: it was read before the write that made it wrong.
    if (store?.invalidateAccount) return store.invalidateAccount(key);
    store?.reset(key);
    store?.reset(refreshSlot(key));
  }

  return Object.freeze({ load, snapshot, progress, search, searchIfReady, groups, invalidate });
}

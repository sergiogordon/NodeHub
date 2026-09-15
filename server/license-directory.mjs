import { ProviderError } from "./provider-http.mjs";
import { MAX_LICENSE_LIST_PAGE_SIZE } from "./read-contracts.mjs";

export const LICENSE_DIRECTORY_SEARCH_ROUTE = "/api/licenses/search";
export const LICENSE_DIRECTORY_GROUPS_ROUTE = "/api/licenses/groups";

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
const MAX_GROUPS = 10_000;
const MAX_CONCURRENCY = 4;
const DEFAULT_TTL_MS = 120_000;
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

function sessionKey(session) {
  if (!session || typeof session.subjectId !== "string" || !session.subjectId || typeof session.walletAddress !== "string" || !session.walletAddress) {
    throw new ProviderError("SIGN_IN_REQUIRED", 401);
  }
  return `${session.subjectId}:${session.walletAddress.toLocaleLowerCase()}`;
}

function totalCountFromRows(rows) {
  const counts = rows.map(row => row?.totalCount).filter(value => Number.isSafeInteger(value) && value >= 0);
  if (!counts.length || !counts.every(value => value === counts[0])) return null;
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

export function createLicenseDirectory({ readPage, readMembership, readGroups, projectLicense, now = Date.now, ttlMs = DEFAULT_TTL_MS, subrequestBudget = LICENSE_DIRECTORY_SUBREQUEST_BUDGET, log = console.log, store = null } = {}) {
  if (typeof readPage !== "function" || typeof readMembership !== "function" || typeof readGroups !== "function" || typeof projectLicense !== "function") throw new Error("LICENSE_DIRECTORY_DEPENDENCY_INVALID");
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 1_000 || ttlMs > 900_000) throw new Error("LICENSE_DIRECTORY_TTL_INVALID");
  if (!Number.isSafeInteger(subrequestBudget) || subrequestBudget < 2) throw new Error("LICENSE_DIRECTORY_SUBREQUEST_BUDGET_INVALID");
  if (typeof log !== "function") throw new Error("LICENSE_DIRECTORY_LOG_INVALID");
  // The durable store is optional, and with none supplied this directory behaves
  // exactly as it always has: one in-process build per TTL, no persistence, and
  // the same fail-closed budget code when the fleet cannot fit in one invocation.
  if (store !== null && (typeof store.load !== "function" || typeof store.append !== "function" || typeof store.complete !== "function" || typeof store.reset !== "function")) throw new Error("LICENSE_DIRECTORY_STORE_INVALID");
  const cache = new Map();
  const groupCache = new Map();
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
   * A complete, still-fresh index is served straight from the store with no
   * upstream inventory read at all. Otherwise this invocation spends at most the
   * durable budget on provider page reads, queues every page it indexed and the
   * progress that implies, and answers with that progress when the budget runs
   * out, so the next invocation continues instead of starting over.
   */
  async function buildDurable(session, key) {
    const state = { pageSize: null, probeHonored: false, probeFellBack: false, probes: 0, pages: 0, owned: null, indexed: 0, complete: false, spent: 0 };
    try {
      const result = await indexInventoryDurable(session, key, state);
      state.owned = result.totalCount;
      state.indexed = result.indexedCount;
      state.complete = result.complete;
      return result.complete
        ? { state: "ready", index: result.index }
        : { state: "building", progress: { indexedCount: result.indexedCount, providerTotal: result.totalCount } };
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
   * The resumable half of the durable build. It reads the persisted row set,
   * resumes from the number of records it could actually read back, and stops at
   * the durable budget rather than at the platform's ceiling.
   */
  async function indexInventoryDurable(session, key, state) {
    const budget = Math.max(2, subrequestBudget - LICENSE_DIRECTORY_DURABLE_RESERVE);
    const claimSubrequest = () => {
      if (state.spent >= budget) throw new ProviderError("LICENSE_DIRECTORY_SUBREQUEST_BUDGET", 503);
      state.spent += 1;
    };
    const readPageWithinBudget = async (offset, take) => {
      claimSubrequest();
      state.pages += 1;
      return readPage(session, { offset, pageSize: take });
    };

    const persisted = await store.load(key);
    let records = persisted ? [...persisted.records] : [];
    let providerTotal = persisted?.state.providerTotal ?? null;
    let pageSize = persisted?.state.pageSize ?? null;
    let startedAt = persisted?.state.startedAt ?? null;
    if (persisted?.state.complete === true) {
      const indexedAt = persisted.state.indexedAt;
      state.pageSize = pageSize;
      state.owned = providerTotal;
      if (Date.parse(indexedAt) + ttlMs > now()) {
        // The whole point of the store: a fresh complete index is served without
        // a single upstream read.
        return Object.freeze({
          complete: true,
          totalCount: providerTotal ?? records.length,
          indexedCount: records.length,
          index: assembleIndex(key, records, providerTotal ?? records.length, indexedAt),
        });
      }
      // The stored snapshot has left the TTL, so this build starts over rather
      // than serving it or appending to it.
      store.reset(key);
      records = [];
      providerTotal = null;
      pageSize = null;
      startedAt = null;
    }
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
      // Queued before the next page read, so an invocation that ends here has
      // already made this page durable.
      store.append(key, { records: projected, pageSize, providerTotal, startedAt, updatedAt: new Date(now()).toISOString() });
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
      startedAt = new Date(now()).toISOString();
      appendPage(first, 0, requested);
      offset = records.length;
    }

    // The provider's own total ends the walk when it reports one; a short page is
    // the only end marker that exists when it does not, which is the same rule the
    // in-process build uses.
    while (providerTotal === null || offset < providerTotal) {
      if (state.spent >= budget) {
        state.indexed = records.length;
        return Object.freeze({ complete: false, totalCount: providerTotal, indexedCount: records.length });
      }
      if (offset > MAX_RECORDS) throw new ProviderError("LICENSE_DIRECTORY_TOO_LARGE", 503);
      const pageRows = await readPageWithinBudget(offset, pageSize);
      appendPage(pageRows, offset, pageSize);
      offset = records.length;
      if (providerTotal === null && pageRows.length < pageSize) break;
    }
    // Never complete on a disagreement: the index is complete only when the
    // records it holds are the records the provider said the account has.
    if (providerTotal !== null && records.length !== providerTotal) throw new ProviderError("LICENSE_DIRECTORY_INCOMPLETE", 503);
    const indexedAt = new Date(now()).toISOString();
    store.complete(key, { indexedAt, updatedAt: indexedAt });
    state.indexed = records.length;
    return Object.freeze({
      complete: true,
      totalCount: providerTotal ?? records.length,
      indexedCount: records.length,
      index: assembleIndex(key, records, providerTotal ?? records.length, indexedAt),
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
    const suffixIndex = new Map();
    const trigramIndex = new Map();
    const recordsById = new Map();
    for (const record of records) {
      recordsById.set(record.id, record);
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

    return Object.freeze({
      key,
      indexedAt,
      records,
      recordsById,
      totalCount,
      suffixIndex,
      trigramIndex,
    });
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
   * durable store when it is fresh there, and otherwise by building it. The
   * result says which of the two things it is: a ready index, or the honest
   * progress of a build that has not finished.
   */
  async function load(session) {
    const key = sessionKey(session);
    const cached = cache.get(key);
    if (cached?.result && cached.expires > now()) return touch(cache, key, cached).result;
    if (cached?.pending) return cached.pending;
    if (cache.size >= MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value);
    const pending = store
      ? buildDurable(session, key)
      : build(session).then(index => ({ state: "ready", index }));
    cache.set(key, { pending });
    pending.then(result => {
      if (cache.get(key)?.pending !== pending) return;
      // A build that is still running is deliberately not cached: the next
      // request must continue it, and caching progress would replay a stale
      // answer until the TTL closed.
      if (result.state === "building") cache.delete(key);
      else cache.set(key, { result, expires: now() + ttlMs });
    }, () => {
      if (cache.get(key)?.pending === pending) cache.delete(key);
    });
    return pending;
  }

  async function search(session, params = new URLSearchParams()) {
    const selection = parseLicenseDirectoryQuery(params);
    const loaded = await load(session);
    if (loaded.state === "building") return buildingResult(selection, loaded.progress);
    const index = loaded.index;
    let candidateIds;
    if (!selection.query) {
      candidateIds = new Set(index.records.map(record => record.id));
    } else {
      candidateIds = new Set();
      if (/^[a-z0-9]{4}$/.test(selection.query)) unionInto(candidateIds, index.suffixIndex.get(selection.query));
      const queryGrams = grams(selection.query);
      if (queryGrams.length) {
        const gramSets = queryGrams.map(gram => index.trigramIndex.get(gram) ?? new Set()).sort((left, right) => left.size - right.size);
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
    return {
      query: selection.query,
      licenses: matches.slice(start, start + selection.pageSize),
      pagination: pageInfo(selection.page, selection.pageSize, Math.max(0, Math.min(selection.pageSize, matches.length - start)), matches.length),
      counts: summarize(queryMatches),
      coverage: { state: "complete", indexedCount: index.records.length, providerTotal: index.totalCount, indexedAt: index.indexedAt },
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
    // A verified alias write is the one event that makes an index wrong on
    // purpose rather than merely old, so the durable rows go with the in-memory
    // ones: the next search rebuilds from the provider instead of serving the
    // stored index for the rest of its TTL.
    store?.reset(key);
  }

  return Object.freeze({ load, search, groups, invalidate });
}

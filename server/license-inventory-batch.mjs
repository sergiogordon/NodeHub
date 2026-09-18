import { ProviderError } from "./provider-http.mjs";
import { parseInstant } from "./daily-allocations.mjs";
import { MAX_LICENSE_LIST_PAGE_SIZE } from "./read-contracts.mjs";
import { LICENSE_INDEX_MAX_RECORDS, PROBE_PAGE_SIZE, PROBE_PAGE_SIZES } from "./license-directory.mjs";

/**
 * The account's license inventory as a bounded, client-driven page walk.
 *
 * `/api/licenses/inventory` builds the same row set server-side, and a build
 * that spans more provider pages than one invocation may read has to resume
 * across invocations through the durable store. On the Workers Free plan the
 * per-invocation subrequest ceiling is a hard 50, so a 5,005-license account is
 * not one read of that shape at all: it is a walk that finishes over several
 * invocations, which is why the first paint waits 20-25 seconds.
 *
 * This route changes who drives the walk, not what it reads. One request reads
 * one provider page, so the ceiling stops mattering; the browser holds the
 * cursor and issues page requests concurrently, exactly as the reference client
 * does. Nothing is cached between requests - the cursor is the whole state, so
 * one account can never be handed another account's window - and the durable
 * index is untouched. `/api/licenses/inventory` remains the durable cache and
 * the fallback whenever a walk is not run.
 *
 * Completion is never a guess. Every page reports the provider's own
 * `totalCount`, the walk completes only when the rows it read add up to that
 * number exactly, and the batch that reaches it re-reads the head the walk was
 * anchored to before it claims anything: an account that moved under the walk is
 * two states, not one inventory.
 */
export const LICENSE_INVENTORY_BATCH_ROUTE = "/api/licenses/inventory/batch";
export const LICENSE_INVENTORY_BATCH_KIND = "license-inventory-batch";
export const LICENSE_INVENTORY_BATCH_BASIS = "licenses.list-page-walk";
// The size the captured production read used, and the size the probe ladder
// falls back to when no larger candidate is answered. It is the same fallback
// the directory's own build lands on, named here so a walk can never assume a
// page size the request contract does not admit.
export const LICENSE_INVENTORY_BATCH_FALLBACK_PAGE_SIZE = 100;
// The ceiling on one account's walk, shared with the directory's index so the
// two cannot disagree about what an account may hold.
export const LICENSE_INVENTORY_BATCH_MAX_ROWS = LICENSE_INDEX_MAX_RECORDS;
// One observation instant labels a whole walk, so a cursor older than this is
// stale and the client restarts against a fresh head rather than merging two
// observations into one inventory.
export const LICENSE_INVENTORY_BATCH_MAX_ASOF_AGE_MS = 900_000;
// The fixture walks the same protocol at a deliberately small page, so a local
// check exercises the client's concurrent walker instead of a one-shot answer.
export const LICENSE_INVENTORY_BATCH_FIXTURE_PAGE_SIZE = 2;
// The probe ladder, ordered largest first and derived from the directory's own so
// a new candidate size cannot be added to one walk and missed by the other.
export const LICENSE_INVENTORY_BATCH_PROBE_PAGE_SIZES = PROBE_PAGE_SIZES;

function fail(code, status = 502) {
  throw new ProviderError(code, status);
}

const CURSOR_KEYS = Object.freeze(["offset", "providerTotal", "pageSize", "anchor", "asOf"]);
const ANCHOR_PATTERN = /^[a-f0-9]{64}$/;
const SAFE_CODE = /^[A-Z0-9_]{1,96}$/;

function cursorInteger(value, min, max) {
  if (typeof value !== "string" || !/^\d{1,7}$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= min && parsed <= max ? parsed : null;
}

/**
 * The batch route's query is either absent (the walk opens at the head of the
 * account) or exactly the five cursor fields an open walk needs. Nothing else is
 * accepted: no page, no filter, and no account or licence selector can reach the
 * provider through this route.
 */
export function parseLicenseInventoryBatchQuery(params) {
  const search = params instanceof URLSearchParams ? params : new URLSearchParams(params ?? undefined);
  const keys = [...search.keys()];
  if (keys.length === 0) return Object.freeze({ mode: "initial" });
  for (const key of keys) {
    if (!CURSOR_KEYS.includes(key) || search.getAll(key).length !== 1) throw new ProviderError("READ_QUERY_NOT_ALLOWED", 400);
  }
  if (keys.length !== CURSOR_KEYS.length) throw new ProviderError("READ_QUERY_NOT_ALLOWED", 400);
  const offset = cursorInteger(search.get("offset"), 0, LICENSE_INVENTORY_BATCH_MAX_ROWS);
  const providerTotal = cursorInteger(search.get("providerTotal"), 1, LICENSE_INVENTORY_BATCH_MAX_ROWS);
  const pageSize = cursorInteger(search.get("pageSize"), 1, MAX_LICENSE_LIST_PAGE_SIZE);
  const anchor = search.get("anchor");
  const asOf = search.get("asOf");
  if (
    offset === null || providerTotal === null || pageSize === null
    // The provider's list request is a page tree - read `offset` is
    // `offset / take + 1` - and the contract refuses a skip that is not a
    // multiple of take. A walk only ever advances by its own page size, so this
    // rejects a cursor that was never minted here.
    || offset % pageSize !== 0
    || offset >= providerTotal
    || !ANCHOR_PATTERN.test(anchor ?? "")
    || parseInstant(asOf) === null
  ) {
    throw new ProviderError("LICENSE_INVENTORY_CURSOR_INVALID", 400);
  }
  return Object.freeze({ mode: "cursor", offset, providerTotal, pageSize, anchor, asOf });
}

/**
 * The provider's own account size, as one page of license rows reports it.
 *
 * Every row of a page has to agree, exactly as the directory's own completeness
 * check requires: a walk's completion claim is "the rows reached this number",
 * so a page that disagrees with itself, or that omits the count entirely, cannot
 * be the page that proves it.
 */
function pageTotal(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return null;
  const counts = rows.map(row => row?.totalCount);
  if (!counts.every(value => Number.isSafeInteger(value) && value >= 0)) return null;
  if (!counts.every(value => value === counts[0])) return null;
  return counts[0];
}

/**
 * What an accepted page proves the provider serves, and therefore the size the
 * whole walk uses.
 *
 * A provider honoring the request owes `min(requested, total)` rows, so only a
 * shorter non-empty page is a measurement of its own - either the provider's cap
 * or the account's whole inventory. A longer page means the provider ignored the
 * request, and the page is left for the size check to refuse rather than being
 * adopted as a size this walk never asked for.
 */
function adoptProbedPageSize(rows, requested) {
  const total = pageTotal(rows);
  const owed = total === null ? requested : Math.min(requested, total);
  return rows.length > 0 && rows.length < owed ? rows.length : requested;
}

/** The ladder: the largest candidate first, then each smaller one still above the fallback. */
function probeLadder(probePageSize) {
  if (!Number.isSafeInteger(probePageSize) || probePageSize < 1 || probePageSize > MAX_LICENSE_LIST_PAGE_SIZE) throw new TypeError("LICENSE_INVENTORY_PROBE_INVALID");
  return [probePageSize, ...LICENSE_INVENTORY_BATCH_PROBE_PAGE_SIZES.filter(size => size < probePageSize && size > LICENSE_INVENTORY_BATCH_FALLBACK_PAGE_SIZE)];
}

/**
 * Measure the provider's page boundary with one read.
 *
 * Each candidate refused costs a probe instead of the walk's whole chance, and a
 * provider that is simply down still surfaces its original error through the
 * fallback read. An empty page only proves a size when the provider also reports
 * an empty account, because zero is exactly what `min(size, total)` owes there
 * and nothing else; an empty page that reports no account size proves nothing,
 * so the ladder keeps descending.
 */
async function probeLicensesFirstPage(readWindow, probePageSize) {
  let firstRefusal = null;
  for (const candidate of probeLadder(probePageSize)) {
    try {
      const rows = await readWindow(0, candidate);
      if (rows.length > 0 || pageTotal(rows) === 0) return { rows, pageSize: adoptProbedPageSize(rows, candidate) };
    } catch (error) {
      firstRefusal ??= error;
    }
  }
  // Every candidate refused falls back to the size the captured read used and
  // behaves exactly as it did before the ladder existed, so a provider that is
  // simply down still surfaces its original failure instead of the fallback's.
  try {
    const rows = await readWindow(0, LICENSE_INVENTORY_BATCH_FALLBACK_PAGE_SIZE);
    return { rows, pageSize: adoptProbedPageSize(rows, LICENSE_INVENTORY_BATCH_FALLBACK_PAGE_SIZE) };
  } catch (retryError) {
    throw firstRefusal ?? retryError;
  }
}

/**
 * One row's contribution to the head fingerprint.
 *
 * The head page is the walk's identity, so the values hashed here are the ones a
 * second read of the same head would have to reproduce: a different row order, a
 * different set of ids, or a changed assignment is a different page. The digest
 * never reaches the client as anything but its own hash, so no account value is
 * published through it.
 */
function licenseRowFingerprint(row) {
  const flag = (value) => value === true ? "1" : value === false ? "0" : "";
  return [
    row?.id ?? "",
    row?.alias ?? "",
    row?.nodeId ?? "",
    row?.deviceName ?? "",
    row?.leaseTo ?? "",
    flag(row?.isBound),
    flag(row?.isLeased),
    flag(row?.flagged),
    flag(row?.inTransit),
  ].join("\u0001");
}

export function licenseHeadFingerprint(rows) {
  return Array.isArray(rows) ? rows.map(licenseRowFingerprint).join("\u0000") : "";
}

/**
 * SHA-256 over the walk's identity: the account scope it belongs to, the page
 * size it measured, the instant it labels itself with, the provider's own total,
 * and the exact head it started from. The digest is taken with the runtime's own
 * WebCrypto so the same code runs in Node and in the Worker; no account value,
 * wallet address, or licence id reaches the client through it.
 */
export async function licenseInventoryWalkAnchor({ subjectScope, pageSize, asOf, providerTotal, headFingerprint }) {
  const subtle = globalThis.crypto?.subtle;
  if (typeof subtle?.digest !== "function") fail("LICENSE_INVENTORY_CRYPTO_UNAVAILABLE", 500);
  const digest = await subtle.digest("SHA-256", new TextEncoder().encode(`${subjectScope}\u0000${pageSize}\u0000${asOf}\u0000${providerTotal}\u0000${headFingerprint}`));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * The identity overlay the walk publishes beside its rows.
 *
 * The provider's list page does not carry the bound/leased flags, which is why
 * every other read path joins them from the validated identity catalog. The walk
 * reads that catalog once, on its opening batch, and publishes the two flags the
 * projection actually consumes so the client can apply them to every page of the
 * walk. The read is decoration rather than part of the row set, so a provider
 * that refuses it leaves the walk usable: the rows keep whatever the list page
 * said, and the failure is named instead of being folded into the rows.
 */
async function readLicenseIdentities(readIdentities, maxRows) {
  if (typeof readIdentities !== "function") return { identities: null, error: null };
  try {
    const rows = await readIdentities();
    if (!Array.isArray(rows) || rows.length > maxRows) fail("LICENSE_INVENTORY_IDENTITIES_INVALID", 502);
    const seen = new Set();
    const identities = [];
    for (const row of rows) {
      if (!row || typeof row !== "object" || Array.isArray(row) || typeof row.id !== "string" || row.id.length === 0 || seen.has(row.id)) {
        fail("LICENSE_INVENTORY_IDENTITIES_INVALID", 502);
      }
      seen.add(row.id);
      identities.push(Object.freeze({
        id: row.id,
        isBound: row.isBound === true ? true : row.isBound === false ? false : null,
        isLeased: row.isLeased === true ? true : row.isLeased === false ? false : null,
      }));
    }
    return { identities: Object.freeze(identities), error: null };
  } catch (error) {
    // A lost session is not a missing decoration: it is rethrown so the caller's
    // sign-out path still runs.
    if (error?.status === 401) throw error;
    return { identities: null, error: SAFE_CODE.test(error?.code ?? "") ? error.code : "PROVIDER_READ_FAILED" };
  }
}

/**
 * One bounded batch of the account's license walk.
 *
 * A batch is a transport window, not an answer: it reports the projected rows of
 * one provider page and the coverage that says which rows those are. Everything
 * it claims about itself is verifiable from the batch alone:
 *
 * - `coverage.anchor`, `coverage.fetchedAt` (the walk's one observation
 *   instant), `coverage.pageSize`, and `coverage.providerTotal` are identical on
 *   every batch of a walk;
 * - `coverage.offset` is the row index the batch starts at and
 *   `coverage.indexedCount` is `offset + licenses.length`, so on the completing
 *   batch it equals the number of rows the whole walk read;
 * - `coverage.nextOffset` is that same cumulative count while building and null
 *   once complete, exactly as the allocation walk reports it.
 *
 * `readPage(offset, pageSize)` is one provider read, `projectLicense` is the same
 * projection the directory index uses, and `readIdentities` is the optional
 * membership read that supplies the bound/leased overlay on the opening batch.
 */
export async function readLicenseInventoryBatch({
  readPage,
  projectLicense,
  subjectScope,
  cursor = null,
  readIdentities = null,
  now = Date.now,
  log = console.log,
  probePageSize = PROBE_PAGE_SIZE,
  maxAsOfAgeMs = LICENSE_INVENTORY_BATCH_MAX_ASOF_AGE_MS,
  maxRows = LICENSE_INVENTORY_BATCH_MAX_ROWS,
  source = "upstream",
} = {}) {
  if (typeof readPage !== "function") throw new TypeError("LICENSE_INVENTORY_READER_INVALID");
  if (typeof projectLicense !== "function") throw new TypeError("LICENSE_INVENTORY_PROJECTION_INVALID");
  if (typeof subjectScope !== "string" || subjectScope.length === 0) throw new TypeError("LICENSE_INVENTORY_SCOPE_INVALID");
  const initial = !cursor || cursor.mode !== "cursor";
  const observedMs = now();
  const asOfMs = initial ? observedMs : parseInstant(cursor.asOf);
  if (asOfMs === null) throw new ProviderError("LICENSE_INVENTORY_CURSOR_INVALID", 400);
  if (asOfMs > observedMs) fail("LICENSE_INVENTORY_ASOF_FUTURE", 409);
  if (observedMs - asOfMs > maxAsOfAgeMs) fail("LICENSE_INVENTORY_ASOF_STALE", 409);
  // One canonical spelling of the walk's instant, so the same moment written with
  // an offset still hashes to the walk's own anchor.
  const asOf = new Date(asOfMs).toISOString();

  const readWindow = async (offset, take) => {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset % take !== 0) throw new ProviderError("LICENSE_INVENTORY_CURSOR_INVALID", 400);
    const rows = await readPage(offset, take);
    if (!Array.isArray(rows) || rows.length > take) fail("LICENSE_INVENTORY_PAGE_INVALID", 502);
    return rows;
  };

  const offset = initial ? 0 : cursor.offset;
  let pageSize = initial ? probePageSize : cursor.pageSize;
  let providerTotal = initial ? null : cursor.providerTotal;
  let anchor = initial ? null : cursor.anchor;
  let identities = null;
  let identitiesError = null;
  let rows;

  if (initial) {
    const probed = await probeLicensesFirstPage(readWindow, probePageSize);
    pageSize = probed.pageSize;
    rows = probed.rows;
    providerTotal = pageTotal(rows);
    // Without the provider's own count there is no number a completion claim
    // could be checked against, so the walk refuses to start rather than
    // publishing a row set it cannot call complete.
    if (providerTotal === null) fail("LICENSE_INVENTORY_TOTAL_UNAVAILABLE", 502);
    if (providerTotal > maxRows) fail("LICENSE_INVENTORY_TOO_LARGE", 503);
    anchor = await licenseInventoryWalkAnchor({ subjectScope, pageSize, asOf, providerTotal, headFingerprint: licenseHeadFingerprint(rows) });
    const read = await readLicenseIdentities(readIdentities, maxRows);
    identities = read.identities;
    identitiesError = read.error;
  } else {
    rows = await readWindow(offset, pageSize);
    // Every row of every page carries the provider's own total, so a page whose
    // rows name a different account size is the account moving under the walk.
    const reported = pageTotal(rows);
    if (rows.length > 0 && reported === null) fail("LICENSE_INVENTORY_TOTAL_UNAVAILABLE", 502);
    if (reported !== null && reported !== providerTotal) fail("LICENSE_INVENTORY_DRIFT", 409);
  }

  const indexedCount = offset + rows.length;
  if (indexedCount > providerTotal) fail("LICENSE_INVENTORY_PAGINATION_INVALID", 502);
  const complete = indexedCount === providerTotal;
  // A short page is not an ending: it is either the provider declining to fill
  // the window or a gap the walk would otherwise publish as a smaller account.
  if (!complete && rows.length < pageSize) fail("LICENSE_INVENTORY_PAGINATION_INVALID", 502);

  // The completing batch is the only one that can honestly claim the account
  // stood still for the whole walk, so it is the one that re-reads the head the
  // walk was anchored to. A changed head means the row set would mix two states,
  // so the walk fails closed instead of publishing either.
  if (!initial && complete) {
    const after = await readWindow(0, pageSize);
    const afterAnchor = await licenseInventoryWalkAnchor({ subjectScope, pageSize, asOf, providerTotal, headFingerprint: licenseHeadFingerprint(after) });
    if (afterAnchor !== anchor) fail("LICENSE_INVENTORY_DRIFT", 409);
  }

  const licenses = rows.map(row => {
    const projected = projectLicense(row, undefined);
    if (!projected || projected.id !== row?.id) fail("LICENSE_INVENTORY_PROJECTION_INVALID", 502);
    return Object.freeze({ ...projected });
  });

  const data = {
    source,
    kind: LICENSE_INVENTORY_BATCH_KIND,
    licenses,
    identities,
    ...(identitiesError ? { identitiesError } : {}),
    coverage: {
      state: complete ? "complete" : "building",
      basis: LICENSE_INVENTORY_BATCH_BASIS,
      // One observation instant labels the whole walk, so every batch of it
      // reports the same value even though it was read later than that.
      fetchedAt: asOf,
      offset,
      nextOffset: complete ? null : indexedCount,
      indexedCount,
      pageSize,
      providerTotal,
      anchor,
    },
  };

  // One line per batch, naming the decision and nothing account-specific.
  log(JSON.stringify({
    event: "license_inventory_batch",
    source: "licenses.list",
    pageSize,
    offset,
    rows: rows.length,
    providerTotal,
    state: data.coverage.state,
    identities: identities === null ? null : identities.length,
  }));

  return { data };
}

// The fixture walk's own scope label. It is a fixed string, not an account
// value, so a local anchor can never stand in for a real one.
const FIXTURE_SUBJECT_SCOPE = "synthetic-fixture:license-inventory-batch";

/**
 * One batch of the fixture account, over the same protocol the live route
 * speaks. The rows are the fixture's own catalog, stamped with its own total so
 * the walk's completeness check has the one number it needs, and the page is
 * capped rather than sized to the account, so one local walk takes several
 * requests and the browser's concurrent walker is exercised instead of being
 * handed a one-shot answer.
 */
export async function fixtureLicenseInventoryBatch({
  params,
  rows,
  projectLicense,
  readIdentities = null,
  now = Date.now,
  pageSize = LICENSE_INVENTORY_BATCH_FIXTURE_PAGE_SIZE,
  source = "synthetic-fixture",
  log = () => {},
} = {}) {
  if (!Array.isArray(rows)) throw new TypeError("LICENSE_INVENTORY_FIXTURE_INVALID");
  const cursor = parseLicenseInventoryBatchQuery(params);
  const providerRows = rows.map(row => ({ ...row, totalCount: rows.length }));
  const readPage = async (offset, take) => providerRows.slice(offset, offset + Math.min(take, pageSize));
  // The fixture accepts either a clock or a fixed instant, so a test can pin the
  // walk to one observed moment without having to wrap it itself.
  const clock = typeof now === "function" ? now : () => now;
  const { data } = await readLicenseInventoryBatch({
    readPage,
    projectLicense,
    readIdentities,
    cursor,
    subjectScope: FIXTURE_SUBJECT_SCOPE,
    now: clock,
    source,
    log,
  });
  return data;
}

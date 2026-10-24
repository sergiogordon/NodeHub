import { ProviderError } from "./provider-http.mjs";
import { createLicensePageWalker, MAX_LICENSES } from "./license-paging.mjs";

export const FLEET_PERFORMANCE_ROUTE = "/api/statistics/fleet-performance";
const SCAN_SOURCE = "statistics.license-performance";
const MAX_DURATION_MS = 120000;
const MAX_GROUPS_PER_LICENSE = 128;

function fail(code) {
  throw new ProviderError(code, 502);
}

function readMicros(value) {
  if (Number.isSafeInteger(value)) return value;
  if (typeof value === "string" && /^-?\d{1,128}$/.test(value)) {
    const amount = BigInt(value);
    const max = BigInt(Number.MAX_SAFE_INTEGER);
    const min = BigInt(Number.MIN_SAFE_INTEGER);
    if (amount <= max && amount >= min) return Number(amount);
    return value;
  }
  fail("PROVIDER_SCHEMA_INVALID");
}

function readUptime(value) {
  if (value === undefined || value === null) return null;
  const number = typeof value === "number" ? value : typeof value === "string" && /^(?:0|1|0?\.\d+)$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isFinite(number) || number < 0 || number > 1) fail("PROVIDER_SCHEMA_INVALID");
  return number;
}

/**
 * The provider's per-license `groups` column is not a captured schema: only the
 * column's existence is observed, so every entry is reduced to a stable
 * reference instead of being forwarded as the provider shaped it. A reference
 * keeps whichever of `id` and `name` the provider supplied, plus a bounded
 * `licenseCount` when one is present; nested license rows, owner columns and
 * arbitrary keys are dropped. An entry with no identity at all is not group
 * membership NodeHub can name or link, so it fails closed.
 *
 * A row whose payload has no group column is `null` (unavailable), which stays
 * distinct from an empty list: unavailable never renders as "belongs to no
 * groups".
 */
export function projectPerformanceGroups(groups) {
  if (groups === undefined || groups === null) return null;
  if (!Array.isArray(groups) || groups.length > MAX_GROUPS_PER_LICENSE) fail("PROVIDER_SCHEMA_INVALID");
  return groups.map(group => {
    if (!group || typeof group !== "object" || Array.isArray(group)) fail("PROVIDER_SCHEMA_INVALID");
    const { id, name } = group;
    const licenseCount = group.licenseCount ?? group.count;
    if (id !== undefined && id !== null && (typeof id !== "string" || !id)) fail("PROVIDER_SCHEMA_INVALID");
    if (name !== undefined && name !== null && (typeof name !== "string" || !name)) fail("PROVIDER_SCHEMA_INVALID");
    if (licenseCount !== undefined && licenseCount !== null && (!Number.isSafeInteger(licenseCount) || licenseCount < 0)) fail("PROVIDER_SCHEMA_INVALID");
    if (typeof id !== "string" && typeof name !== "string") fail("PROVIDER_SCHEMA_INVALID");
    return { id: id ?? null, name: name ?? null, licenseCount: licenseCount ?? null };
  });
}

function normalizeRow(row, ownedCount, markGroupsDegraded) {
  if (!row || typeof row !== "object" || typeof row.licenseId !== "string" || typeof row.nodeId !== "string") fail("FLEET_COVERAGE_UNAVAILABLE");
  if (row.totalCount !== ownedCount || row.alias !== undefined && row.alias !== null && typeof row.alias !== "string") fail("PROVIDER_SCHEMA_INVALID");
  const uptime7d = readUptime(row.uptime7d);
  const micros = {
    ups24hMicros: readMicros(row.ups24hMicros),
    ups7dMicros: readMicros(row.ups7dMicros),
    ups30dMicros: readMicros(row.ups30dMicros),
    upsAllMicros: readMicros(row.upsAllMicros),
  };
  for (const field of ["leased", "bound", "flagged"]) if (typeof row[field] !== "boolean") fail("PROVIDER_SCHEMA_INVALID");
  let groups = null;
  if (row.groups === undefined || row.groups === null) markGroupsDegraded("METADATA_UNAVAILABLE");
  else {
    try { groups = projectPerformanceGroups(row.groups); }
    catch { markGroupsDegraded(); }
  }
  return {
    licenseId: row.licenseId,
    nodeId: row.nodeId,
    alias: row.alias ?? null,
    leased: row.leased,
    bound: row.bound,
    flagged: row.flagged,
    uptime7d,
    ...micros,
    groups,
  };
}

/**
 * Read every owned performance page and return only the operational fields
 * needed by NodeHub's analytics. A partial or changing fleet is an error, not
 * a basis for a misleading whole-fleet ranking.
 */
export async function scanFleetPerformance({ readMembership, readPage, now = Date.now }) {
  const started = now();
  const membership = await readMembership();
  const owned = new Set(membership.map(row => row.id));
  if (owned.size !== membership.length || owned.size > MAX_LICENSES) fail("FLEET_COVERAGE_UNAVAILABLE");

  const seen = new Set();
  const rows = [];
  let groupsDegraded = false;
  let groupsDegradedCode = null;
  const markGroupsDegraded = (code = "PROVIDER_SCHEMA_INVALID") => { groupsDegraded = true; groupsDegradedCode ??= code; };
  const consume = (page, offset, pageSize) => {
    if (now() - started > MAX_DURATION_MS) throw new ProviderError("FLEET_SCAN_TIMEOUT", 504);
    if (!Array.isArray(page) || page.length !== Math.min(pageSize, owned.size - offset)) fail("FLEET_COVERAGE_UNAVAILABLE");
    for (const row of page) {
      if (!owned.has(row?.licenseId) || seen.has(row.licenseId)) fail("FLEET_COVERAGE_UNAVAILABLE");
      seen.add(row.licenseId);
      rows.push(normalizeRow(row, owned.size, markGroupsDegraded));
    }
  };

  if (owned.size > 0) {
    // The first read discovers the honored page size, so it stands alone; every
    // round after it keeps at most four simultaneous upstream reads at that one
    // size.
    const walker = createLicensePageWalker({ readPage, ownedSize: owned.size, source: SCAN_SOURCE });
    // The probe read adopts the page size, so the size is read back *after* the
    // await: the first page's coverage check has to use the size the provider
    // honored, not the one that was asked for.
    const firstPage = await walker.read(0, walker.pageSize);
    const pageSize = walker.pageSize;
    consume(firstPage, 0, pageSize);
    for (let offset = pageSize; offset < owned.size; offset += pageSize * 4) {
      const offsets = Array.from({ length: 4 }, (_, index) => offset + index * pageSize).filter(value => value < owned.size);
      const pages = await Promise.all(offsets.map(value => walker.read(value, pageSize)));
      pages.forEach((page, index) => consume(page, offsets[index], pageSize));
    }
  }

  const after = await readMembership();
  const afterIds = new Set(after.map(row => row.id));
  if (after.length !== owned.size || afterIds.size !== owned.size || after.some(row => !owned.has(row.id)) || seen.size !== owned.size) fail("FLEET_COVERAGE_UNAVAILABLE");
  return {
    source: "upstream",
    totalLicenses: owned.size,
    coverage: "complete",
    metadataCoverage: groupsDegraded ? { groups: "partial", code: groupsDegradedCode } : { groups: "complete" },
    startedAt: new Date(started).toISOString(),
    fetchedAt: new Date(now()).toISOString(),
    rows,
  };
}

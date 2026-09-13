import { ProviderError } from "./provider-http.mjs";

export const FLEET_PERFORMANCE_ROUTE = "/api/statistics/fleet-performance";
// The provider's native Statistics > Licenses table requests 25 rows per
// page. Keep complete scans on that observed contract instead of assuming a
// larger page limit that the provider may reject.
const PAGE_SIZE = 25;
const MAX_LICENSES = 10000;
const MAX_DURATION_MS = 120000;

function fail(code) {
  throw new ProviderError(code, 502);
}

function normalizeRow(row, ownedCount) {
  if (!row || typeof row !== "object" || typeof row.licenseId !== "string" || typeof row.nodeId !== "string") fail("FLEET_COVERAGE_UNAVAILABLE");
  if (row.totalCount !== ownedCount || row.alias !== undefined && row.alias !== null && typeof row.alias !== "string" || row.uptime7d !== undefined && row.uptime7d !== null && typeof row.uptime7d !== "number" || row.uptime7d !== undefined && row.uptime7d !== null && (!Number.isFinite(row.uptime7d) || row.uptime7d < 0 || row.uptime7d > 1)) fail("PROVIDER_SCHEMA_INVALID");
  for (const field of ["ups24hMicros", "ups7dMicros", "ups30dMicros", "upsAllMicros"]) if (!Number.isSafeInteger(row[field])) fail("PROVIDER_SCHEMA_INVALID");
  for (const field of ["leased", "bound", "flagged"]) if (typeof row[field] !== "boolean") fail("PROVIDER_SCHEMA_INVALID");
  return {
    licenseId: row.licenseId,
    nodeId: row.nodeId,
    alias: row.alias ?? null,
    leased: row.leased,
    bound: row.bound,
    flagged: row.flagged,
    uptime7d: row.uptime7d ?? null,
    ups24hMicros: row.ups24hMicros,
    ups7dMicros: row.ups7dMicros,
    ups30dMicros: row.ups30dMicros,
    upsAllMicros: row.upsAllMicros,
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
  const consume = (page, offset) => {
    if (now() - started > MAX_DURATION_MS) throw new ProviderError("FLEET_SCAN_TIMEOUT", 504);
    if (!Array.isArray(page) || page.length !== Math.min(PAGE_SIZE, owned.size - offset)) fail("FLEET_COVERAGE_UNAVAILABLE");
    for (const row of page) {
      if (!owned.has(row?.licenseId) || seen.has(row.licenseId)) fail("FLEET_COVERAGE_UNAVAILABLE");
      seen.add(row.licenseId);
      rows.push(normalizeRow(row, owned.size));
    }
  };

  for (let offset = 0; offset < owned.size; offset += PAGE_SIZE * 4) {
    const offsets = Array.from({ length: 4 }, (_, index) => offset + index * PAGE_SIZE).filter(value => value < owned.size);
    const pages = await Promise.all(offsets.map(value => readPage(value, PAGE_SIZE)));
    pages.forEach((page, index) => consume(page, offsets[index]));
  }

  const after = await readMembership();
  const afterIds = new Set(after.map(row => row.id));
  if (after.length !== owned.size || afterIds.size !== owned.size || after.some(row => !owned.has(row.id)) || seen.size !== owned.size) fail("FLEET_COVERAGE_UNAVAILABLE");
  return {
    source: "upstream",
    totalLicenses: owned.size,
    coverage: "complete",
    startedAt: new Date(started).toISOString(),
    fetchedAt: new Date(now()).toISOString(),
    rows,
  };
}

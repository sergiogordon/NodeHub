import { ProviderError } from "./provider-http.mjs";
import { createLicensePageWalker, MAX_LICENSES } from "./license-paging.mjs";

export const EARNING_LICENSES_ROUTE = "/api/statistics/earning-licenses";
const SCAN_SOURCE = "statistics.license-performance";
const MAX_DURATION_MS = 120000;

// No page-local extrapolation: return counts only after every owned license
// has one validated performance row and membership remains unchanged.
export async function countEarningLicenses({ readMembership, readPage, now = Date.now }) {
  const started = now();
  const membership = await readMembership();
  const owned = new Set(membership.map(row => row.id));
  if (owned.size !== membership.length || owned.size > MAX_LICENSES) throw new ProviderError("FLEET_COVERAGE_UNAVAILABLE", 502);
  const seen = new Set();
  let last24h = 0, last7Days = 0, last30Days = 0;
  const consume = (rows, offset, pageSize) => {
    if (now() - started > MAX_DURATION_MS) throw new ProviderError("FLEET_SCAN_TIMEOUT", 504);
    if (rows.length !== Math.min(pageSize, owned.size - offset)) throw new ProviderError("FLEET_COVERAGE_UNAVAILABLE", 502);
    for (const row of rows) {
      if (!owned.has(row.licenseId) || seen.has(row.licenseId) || row.totalCount !== owned.size) throw new ProviderError("FLEET_COVERAGE_UNAVAILABLE", 502);
      seen.add(row.licenseId);
      for (const field of ["ups24hMicros", "ups7dMicros", "ups30dMicros"]) if (!Number.isSafeInteger(row[field])) throw new ProviderError("PROVIDER_SCHEMA_INVALID", 502);
      if (row.ups24hMicros > 0) last24h++;
      if (row.ups7dMicros > 0) last7Days++;
      if (row.ups30dMicros > 0) last30Days++;
    }
  };
  if (owned.size > 0) {
    // The first read discovers the honored page size, so it stands alone;
    // every round after it keeps at most four simultaneous, read-only upstream
    // requests at that one size.
    const walker = createLicensePageWalker({ readPage, ownedSize: owned.size, source: SCAN_SOURCE });
    // The probe read adopts the page size, so the size is read back *after* the
    // await: the first page's coverage check has to use the size the provider
    // honored, not the one that was asked for.
    const firstPage = await walker.read(0, walker.pageSize);
    const pageSize = walker.pageSize;
    consume(firstPage, 0, pageSize);
    for (let offset = pageSize; offset < owned.size; offset += pageSize * 4) {
      const offsets = Array.from({ length: 4 }, (_, i) => offset + i * pageSize).filter(n => n < owned.size);
      const pages = await Promise.all(offsets.map(n => walker.read(n, pageSize)));
      pages.forEach((rows, index) => consume(rows, offsets[index], pageSize));
    }
  }
  const after = await readMembership();
  if (after.length !== owned.size || new Set(after.map(row => row.id)).size !== owned.size || after.some(row => !owned.has(row.id)) || seen.size !== owned.size) throw new ProviderError("FLEET_COVERAGE_UNAVAILABLE", 502);
  return { source: "upstream", totalLicenses: owned.size, last24h, last7Days, last30Days, startedAt: new Date(started).toISOString(), fetchedAt: new Date(now()).toISOString(), coverage: "complete", basis: "positive-net-rewards" };
}

import { ProviderError } from "./provider-http.mjs";
import { parseLicenseDirectoryQuery } from "./license-directory.mjs";

// Interactive lookup is a provider-filtered page, not a fleet-index job. Never
// make a keystroke wait for a full inventory scan or spend its subrequest budget.
export function supportsDirectLookup(selection) {
  return Boolean(selection.query) && !selection.attestedOnly && !selection.onlineOnly && !selection.inTransitOnly && ["all", "leased", "bound"].includes(selection.status);
}

export function createLicenseLookup({ readPage, projectLicense, now = Date.now, ttlMs = 30_000, maxEntries = 64 }) {
  const cache = new Map();
  const accountKey = session => JSON.stringify([session.tenantId ?? null, session.subjectId, session.walletAddress.toLowerCase()]);
  async function search(session, params) {
    const selection = parseLicenseDirectoryQuery(params);
    if (!supportsDirectLookup(selection)) throw new ProviderError("LICENSE_LOOKUP_FILTER_UNSUPPORTED", 400);
    const pageSize = Math.min(selection.pageSize, 20);
    const offset = (selection.page - 1) * pageSize;
    if (offset > 100_000) throw new ProviderError("LICENSE_DIRECTORY_PAGE_INVALID", 400);
    const account = accountKey(session);
    const key = JSON.stringify([account, selection]);
    let entry = cache.get(key);
    if (!entry || entry.expiresAt <= now()) {
      // Install the promise before awaiting: concurrent readers share a single
      // provider request. Failed reads are never cached and tenants never share.
      entry = { account, expiresAt: now() + ttlMs, pending: null };
      entry.pending = (async () => {
        const rows = await readPage(session, {
          offset, pageSize, search: selection.query,
          ...(selection.leasedOnly || selection.status === "leased" ? { isLeased: true } : {}),
          ...(selection.status === "bound" ? { isBound: true } : {}),
        });
        if (!Array.isArray(rows) || rows.length > pageSize || new Set(rows.map(row => row.id)).size !== rows.length) throw new ProviderError("LICENSE_DIRECTORY_PAGE_INVALID", 502);
        const totals = rows.map(row => row.totalCount).filter(value => Number.isSafeInteger(value) && value >= 0);
        if (totals.length && totals.some(value => value !== totals[0])) throw new ProviderError("LICENSE_DIRECTORY_PAGE_INVALID", 502);
        const totalCount = totals[0] ?? (selection.page === 1 && rows.length === 0 ? 0 : null);
        if (totalCount !== null && totalCount < offset + rows.length) throw new ProviderError("LICENSE_DIRECTORY_PAGE_INVALID", 502);
        const fetchedAt = new Date(now()).toISOString();
        return {
          query: selection.query,
          licenses: rows.map(row => projectLicense(row)),
          pagination: { page: selection.page, pageSize, returnedCount: rows.length, totalCount, nextPage: totalCount === null ? (rows.length === pageSize ? selection.page + 1 : null) : offset + rows.length < totalCount ? selection.page + 1 : null, unavailable: false },
          // A filtered page does not prove account-wide facet totals. Unknown
          // stays unknown rather than turning into a misleading zero.
          counts: { all: selection.status === "all" ? totalCount : null, reporting: null, leased: null, bound: null, flagged: null, transit: null },
          coverage: { state: "complete", strategy: "provider-query", indexedCount: null, providerTotal: totalCount, indexedAt: fetchedAt },
        };
      })();
      cache.delete(key);
      cache.set(key, entry);
      while (cache.size > maxEntries) cache.delete(cache.keys().next().value);
      entry.pending.catch(() => { if (cache.get(key) === entry) cache.delete(key); });
    }
    return entry.pending;
  }
  function invalidate(session) {
    const account = accountKey(session);
    for (const [key, value] of cache) if (value.account === account) cache.delete(key);
  }
  return { search, invalidate };
}

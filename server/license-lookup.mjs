import { ProviderError } from "./provider-http.mjs";
import { parseLicenseDirectoryQuery } from "./license-directory.mjs";

// Interactive lookup is a provider-filtered page, not a fleet-index job. Never
// make a keystroke wait for a full inventory scan or spend its subrequest budget.
export function supportsDirectLookup(selection) {
  return Boolean(selection.query) && !selection.attestedOnly && !selection.onlineOnly && !selection.inTransitOnly && ["all", "leased", "bound"].includes(selection.status);
}

export function createLicenseLookup({ readPage, readIdentities, projectLicense, now = Date.now, ttlMs = 30_000, maxEntries = 64 }) {
  const cache = new Map();
  const memberships = new Map();
  // Mirror the directory's session guard: a session without a validated wallet
  // is a signed-out request, not a 500 from calling toLowerCase on nothing.
  function accountKey(session) {
    if (!session || typeof session.subjectId !== "string" || !session.subjectId || typeof session.walletAddress !== "string" || !session.walletAddress) {
      throw new ProviderError("SIGN_IN_REQUIRED", 401);
    }
    return JSON.stringify([session.tenantId ?? null, session.subjectId, session.walletAddress.toLowerCase()]);
  }

  // Captured `licenses.list` rows do not carry the bound/leased flags: they are
  // joined from the account's validated identity list by exact license ID, the
  // same join the directory path performs. One cached read per account keeps a
  // keystroke from paying for it again.
  function membershipsFor(account, session) {
    let entry = memberships.get(account);
    if (!entry || entry.expiresAt <= now()) {
      entry = { expiresAt: now() + ttlMs, pending: null };
      entry.pending = (async () => {
        const rows = await readIdentities(session);
        if (!Array.isArray(rows)) throw new ProviderError("LICENSE_DIRECTORY_PAGE_INVALID", 502);
        return new Map(rows.map(row => [row.id, row]));
      })();
      memberships.set(account, entry);
      entry.pending.catch(() => { if (memberships.get(account) === entry) memberships.delete(account); });
    }
    return entry.pending;
  }

  // The provider filter is the fast path, not the guarantee. A provider that
  // ignores `isLeased`/`isBound` must not present an unleased license as a
  // messaging target, so the requested exact filters are re-applied here.
  // `search` stays provider-side: it is a fuzzy match this layer cannot verify.
  function matchesRequestedFilters(row, identity, selection) {
    if ((selection.leasedOnly || selection.status === "leased") && (identity?.isLeased ?? row.isLeased ?? null) !== true) return false;
    if (selection.status === "bound" && (identity?.isBound ?? row.isBound ?? null) !== true) return false;
    return true;
  }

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
        const [rows, identities] = await Promise.all([
          readPage(session, {
            offset, pageSize, search: selection.query,
            ...(selection.leasedOnly || selection.status === "leased" ? { isLeased: true } : {}),
            ...(selection.status === "bound" ? { isBound: true } : {}),
          }),
          membershipsFor(account, session),
        ]);
        if (!Array.isArray(rows) || rows.length > pageSize || new Set(rows.map(row => row.id)).size !== rows.length) throw new ProviderError("LICENSE_DIRECTORY_PAGE_INVALID", 502);
        const totals = rows.map(row => row.totalCount).filter(value => Number.isSafeInteger(value) && value >= 0);
        if (totals.length && totals.some(value => value !== totals[0])) throw new ProviderError("LICENSE_DIRECTORY_PAGE_INVALID", 502);
        const matched = rows.filter(row => matchesRequestedFilters(row, identities.get(row.id), selection));
        // Rows dropped by the re-applied filter mean the provider's own filter
        // disagreed with the request, so its total is no longer a trustworthy
        // account-wide number. Unknown stays unknown rather than becoming a
        // count that silently omits rows.
        const totalCount = matched.length !== rows.length ? null : totals[0] ?? (selection.page === 1 && rows.length === 0 ? 0 : null);
        if (totalCount !== null && totalCount < offset + rows.length) throw new ProviderError("LICENSE_DIRECTORY_PAGE_INVALID", 502);
        const fetchedAt = new Date(now()).toISOString();
        return {
          query: selection.query,
          licenses: matched.map(row => projectLicense(row, identities.get(row.id))),
          pagination: { page: selection.page, pageSize, returnedCount: matched.length, totalCount, nextPage: totalCount === null ? (rows.length === pageSize ? selection.page + 1 : null) : offset + rows.length < totalCount ? selection.page + 1 : null, unavailable: false },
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
    memberships.delete(account);
  }
  return { search, invalidate };
}

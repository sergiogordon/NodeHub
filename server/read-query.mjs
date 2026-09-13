import { ProviderError } from "./provider-http.mjs";

// Only pagination parameters evidenced in the captured request contracts are
// variable. No arbitrary sort, filter, owner, role, chain, or URL is forwarded.
export const PAGED_READS = Object.freeze({
  "/api/licenses": { source: "licenses.list", pageSize: 20 },
  "/api/statistics": { source: "statistics.license-performance", pageSize: 25 },
  "/api/rewards/withdrawals": { source: "rewards.withdrawals", pageSize: 20 },
  "/api/rewards/allocations": { source: "rewards.allocations", pageSize: 20 },
});
const MAX_OFFSET = 100000;

export function parseReadQuery(pathname, params = new URLSearchParams()) {
  const definition = PAGED_READS[pathname];
  for (const key of params.keys()) {
    if (!definition || key !== "page" || params.getAll(key).length !== 1) throw new ProviderError("READ_QUERY_NOT_ALLOWED", 400);
  }
  if (!definition) return null;
  const raw = params.get("page") ?? "1";
  if (!/^[1-9]\d{0,4}$/.test(raw)) throw new ProviderError("READ_PAGE_INVALID", 400);
  const page = Number(raw), offset = (page - 1) * definition.pageSize;
  if (offset > MAX_OFFSET) throw new ProviderError("READ_PAGE_INVALID", 400);
  return Object.freeze({ ...definition, page, offset, maxPage: Math.floor(MAX_OFFSET / definition.pageSize) + 1 });
}

export function pageMetadata(query, rows) {
  if (!query) return undefined;
  if (rows === undefined) return { page: query.page, pageSize: query.pageSize, returnedCount: null, totalCount: null, nextPage: null, unavailable: true };
  const counts = rows.map(row => row.totalCount).filter(n => Number.isSafeInteger(n) && n >= 0);
  // Empty pages and providers without an explicit count do not imply a total
  // of zero. Use a count only if every returned row agrees on it.
  const totalCount = counts.length === rows.length && counts.length > 0 && counts.every(n => n === counts[0]) && counts[0] >= query.offset + rows.length ? counts[0] : null;
  const more = totalCount === null ? rows.length === query.pageSize : query.offset + rows.length < totalCount;
  return { page: query.page, pageSize: query.pageSize, returnedCount: rows.length, totalCount, nextPage: more && query.page < query.maxPage ? query.page + 1 : null, unavailable: false };
}

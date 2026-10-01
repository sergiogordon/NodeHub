import { parseLicenseHistoryQuery } from "./license-history.mjs";
import { ProviderError } from "./provider-http.mjs";

export const LICENSE_OWNER_REWARDS_ROUTE = "/api/licenses/owner-rewards";
export const OWNER_REWARDS_PAGE_SIZE = 20;
export const OWNER_REWARDS_MAX_PAGE = 500;

export function parseOwnerRewardsQuery(params) {
  const rawPage = params.get("page");
  if (params.getAll("page").length !== 1 || !/^[1-9]\d{0,2}$/.test(rawPage ?? "") || Number(rawPage) > OWNER_REWARDS_MAX_PAGE) throw new ProviderError("READ_PAGE_INVALID", 400);
  const historyParams = new URLSearchParams(params);
  historyParams.delete("page");
  return { ...parseLicenseHistoryQuery(historyParams), page: Number(rawPage) };
}

export function projectOwnerRewardsPage(rows, selection) {
  if (rows.length > OWNER_REWARDS_PAGE_SIZE || rows.some(row => row.licenseId !== selection.licenseId)) throw new ProviderError("OWNER_REWARDS_ATTRIBUTION_UNAVAILABLE", 502);
  if (rows.length === OWNER_REWARDS_PAGE_SIZE && selection.page === OWNER_REWARDS_MAX_PAGE) throw new ProviderError("OWNER_REWARDS_SCAN_TOO_LARGE", 502);
  return {
    source: "upstream", ...selection,
    nextPage: rows.length === OWNER_REWARDS_PAGE_SIZE ? selection.page + 1 : null,
    examinedIds: rows.map(row => row.id),
    // Only recipient-checked owner incentives are a UNO conversion input.
    allocations: rows.filter(row => row.type === "license_owner").map(row => ({ id: row.id, amountMicros: String(row.amountMicros), completedAt: row.completedAt ?? null })),
  };
}

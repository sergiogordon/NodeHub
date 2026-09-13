import { ProviderError } from "./provider-http.mjs";

export const LICENSE_PENDING_REWARDS_ROUTE = "/api/licenses/pending-rewards";

const PAGE_SIZE = 20;
const MAX_ALLOCATIONS = 10000;
const MAX_DURATION_MS = 120000;

function fail(code) {
  throw new ProviderError(code, 502);
}

/**
 * The provider's rewards RPC supports isCompleted=false and returns a
 * licenseId on the allocation rows. Aggregate only after checking every row
 * against the session's current license membership; an unscoped or foreign
 * allocation must never become a per-license value in NodeHub.
 */
export async function aggregatePendingRewards({ readMembership, readPage, now = Date.now }) {
  const started = now();
  const membership = await readMembership();
  const owned = new Set(membership.map(row => row.id));
  if (owned.size !== membership.length) fail("PENDING_REWARDS_MEMBERSHIP_INVALID");

  const totals = new Map();
  let offset = 0;
  let allocationCount = 0;
  while (true) {
    if (now() - started > MAX_DURATION_MS) fail("PENDING_REWARDS_SCAN_TIMEOUT");
    const page = await readPage(offset, PAGE_SIZE);
    if (!Array.isArray(page) || page.length > PAGE_SIZE) fail("PENDING_REWARDS_PAGE_INVALID");
    for (const row of page) {
      if (typeof row.licenseId !== "string" || !owned.has(row.licenseId)) fail("PENDING_REWARDS_ATTRIBUTION_UNAVAILABLE");
      if (!Number.isSafeInteger(row.amountMicros)) fail("PENDING_REWARDS_AMOUNT_INVALID");
      totals.set(row.licenseId, (totals.get(row.licenseId) ?? 0n) + BigInt(row.amountMicros));
    }
    allocationCount += page.length;
    if (allocationCount > MAX_ALLOCATIONS) fail("PENDING_REWARDS_SCAN_TOO_LARGE");
    if (page.length < PAGE_SIZE) break;
    offset += PAGE_SIZE;
  }

  const after = await readMembership();
  const afterIds = new Set(after.map(row => row.id));
  if (after.length !== owned.size || afterIds.size !== owned.size || after.some(row => !owned.has(row.id))) {
    fail("PENDING_REWARDS_MEMBERSHIP_CHANGED");
  }

  return {
    source: "upstream",
    coverage: "complete",
    allocationCount,
    pendingByLicense: Object.fromEntries([...totals].map(([licenseId, amount]) => [licenseId, amount.toString()])),
    fetchedAt: new Date(now()).toISOString(),
  };
}

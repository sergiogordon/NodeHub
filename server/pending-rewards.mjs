import { ProviderError } from "./provider-http.mjs";

export const LICENSE_PENDING_REWARDS_ROUTE = "/api/licenses/pending-rewards";

const PAGE_SIZE = 20;
const MAX_ALLOCATIONS = 10000;
const MAX_DURATION_MS = 120000;

function fail(code) {
  throw new ProviderError(code, 502);
}

/**
 * `availableAt` is the only field NodeHub is willing to read as provider
 * availability metadata, and only when it parses as a real timestamp. A
 * missing, empty, non-string or unparsable value is "unknown": NodeHub then
 * publishes no availability date and no locked amount for that license,
 * because a lock or an unlock that the provider did not report is not
 * something this service can claim. No other allocation field is promoted
 * into unlock meaning.
 */
function unlockMillisAt(value) {
  if (typeof value !== "string" || value.length === 0) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function createPendingUnlockAccumulator() {
  return { amountMicros: 0n, allocationCount: 0, unknownUnlockCount: 0, futureUnlocks: new Map() };
}

export function addPendingAllocation(accumulator, { amountMicros, availableAt }, observedMs) {
  const amount = BigInt(amountMicros);
  accumulator.amountMicros += amount;
  accumulator.allocationCount += 1;
  const unlockMs = unlockMillisAt(availableAt);
  if (unlockMs === null) accumulator.unknownUnlockCount += 1;
  else if (unlockMs > observedMs) accumulator.futureUnlocks.set(unlockMs, (accumulator.futureUnlocks.get(unlockMs) ?? 0n) + amount);
  return accumulator;
}

/**
 * Sanitized per-license availability view. `unlockState` is the only thing a
 * consumer may branch on:
 * - "scheduled": every pending allocation on the license carried a
 *   provider-reported, parseable `availableAt` and at least one is still ahead
 *   of `observedAt`. This is an availability signal, not a settlement
 *   guarantee.
 * - "none": every pending allocation carried a parseable provider timestamp
 *   and none is still ahead.
 * - "unknown": at least one pending allocation carried no verifiable unlock
 *   timestamp, so date and availability amounts stay empty instead of being
 *   guessed. `lockedMicros` remains null for every state because the provider
 *   has not exposed an explicit lock-state contract.
 */
export function pendingUnlockEntry({ amountMicros, allocationCount, unknownUnlockCount, futureUnlocks }) {
  const amount = amountMicros.toString();
  if (unknownUnlockCount === 0 && futureUnlocks.size > 0) {
    let nextMs = null;
    let nextAmount = 0n;
    for (const [unlockMs, unlockAmount] of futureUnlocks) {
      if (nextMs === null || unlockMs < nextMs) {
        nextMs = unlockMs;
        nextAmount = unlockAmount;
      }
    }
    return { amountMicros: amount, allocationCount, unlockState: "scheduled", nextUnlockAt: new Date(nextMs).toISOString(), nextUnlockAmountMicros: nextAmount.toString(), lockedMicros: null };
  }
  return {
    amountMicros: amount,
    allocationCount,
    unlockState: unknownUnlockCount === 0 ? "none" : "unknown",
    nextUnlockAt: null,
    nextUnlockAmountMicros: null,
    // The provider does not expose an explicit lock-state contract. Keep the
    // field visibly unavailable rather than treating a future availableAt as
    // proof that funds are locked.
    lockedMicros: null,
  };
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
  const unlockAccumulators = new Map();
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
      // Unlock metadata only ever carries `availableAt` forward; the raw
      // allocation row stays inside this request and is never persisted.
      const accumulator = unlockAccumulators.get(row.licenseId) ?? createPendingUnlockAccumulator();
      addPendingAllocation(accumulator, { amountMicros: row.amountMicros, availableAt: row.availableAt }, started);
      unlockAccumulators.set(row.licenseId, accumulator);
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
    pendingUnlocks: {
      observedAt: new Date(started).toISOString(),
      byLicense: Object.fromEntries([...unlockAccumulators].map(([licenseId, accumulator]) => [licenseId, pendingUnlockEntry(accumulator)])),
    },
    fetchedAt: new Date(now()).toISOString(),
  };
}

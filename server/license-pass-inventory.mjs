import { ProviderError } from "./provider-http.mjs";
import { deriveLicenseLeaseState } from "./license-pass-provider.mjs";
import { validatedPassTerms, normalizedWalletAddress } from "./license-pass-policy.mjs";

const fail = code => { throw new ProviderError(code, 503); };

// Keep lock lookup capacity aligned with the complete authenticated directory
// snapshot size. `license-pass-inventory.test.mjs` pins this against the
// directory's exported limit without introducing a runtime import cycle.
export const LICENSE_PASS_INVENTORY_CANDIDATE_LIMIT = 250_000;

/**
 * Select a bounded, wallet-owned current inventory snapshot for a scalable
 * dispenser. The caller supplies only server-read data; no client license IDs
 * or group membership is accepted by this function.
 */
const preparedWalletInventorySelections = new WeakSet();

/** Validate one fresh provider snapshot and prepare the complete eligible set. */
export function prepareWalletInventorySelection({ owner, snapshot, groups, walletSettings, groupOverrides = [], passTerms = null, inventoryLimit = 1000, now = Date.now(), maxAgeMs = 30_000 } = {}) {
  const ownerWalletAddress = normalizedWalletAddress(owner?.walletAddress);
  if (!owner || typeof owner.subjectId !== "string" || !owner.subjectId || !ownerWalletAddress) fail("LICENSE_PASS_OWNER_IDENTITY_UNAVAILABLE");
  if (!Number.isSafeInteger(inventoryLimit) || inventoryLimit < 1 || inventoryLimit > 1000) fail("LICENSE_PASS_INVENTORY_LIMIT_INVALID");
  if (!snapshot || snapshot.state !== "ready" || snapshot.coverage?.state !== "complete"
    || snapshot.coverage.indexing || snapshot.coverage.detailsComplete === false
    || !Number.isSafeInteger(snapshot.coverage.indexedCount)
    || !Number.isSafeInteger(snapshot.coverage.providerTotal)
    || snapshot.coverage.providerTotal > LICENSE_PASS_INVENTORY_CANDIDATE_LIMIT
    || snapshot.coverage.indexedCount !== snapshot.coverage.providerTotal
    || !Array.isArray(snapshot.licenses) || snapshot.licenses.length !== snapshot.coverage.providerTotal
    || typeof snapshot.coverage.indexedAt !== "string"
    || !Number.isFinite(Date.parse(snapshot.coverage.indexedAt))
    || now - Date.parse(snapshot.coverage.indexedAt) < 0
    || now - Date.parse(snapshot.coverage.indexedAt) > maxAgeMs) fail("LICENSE_PASS_INVENTORY_SNAPSHOT_UNAVAILABLE");
  if (!Array.isArray(groups) || groups.some(group => !group || typeof group.id !== "string" || !Array.isArray(group.licenseIds)
    || group.licenseIds.some(id => typeof id !== "string"))) fail("LICENSE_PASS_GROUP_MEMBERSHIP_UNAVAILABLE");
  if (!walletSettings || !Number.isSafeInteger(walletSettings.licenseLeaseDefaultSharePercentage)
    || !Number.isSafeInteger(walletSettings.licenseLeaseDefaultDurationMonths)
    || !Number.isSafeInteger(walletSettings.licenseLeaseDefaultMinUptimePercentage)
    || typeof walletSettings.licenseMarketplaceOn !== "boolean") fail("LICENSE_PASS_WALLET_DEFAULTS_UNAVAILABLE");
  const walletDefaults = validatedPassTerms({
    sharePercentage: walletSettings.licenseLeaseDefaultSharePercentage,
    durationMonths: walletSettings.licenseLeaseDefaultDurationMonths,
    minUptimePercentage: walletSettings.licenseLeaseDefaultMinUptimePercentage,
    marketplaceOn: walletSettings.licenseMarketplaceOn,
  });
  // Issuance terms belong to the pass. Wallet defaults stay available for a
  // caller that has not saved a pass yet; they must not replace a pass that has.
  const issuanceBase = passTerms ? validatedPassTerms(passTerms) : walletDefaults;
  const groupsById = new Map();
  for (const group of groups) {
    if (groupsById.has(group.id)) fail("LICENSE_PASS_GROUP_MEMBERSHIP_AMBIGUOUS");
    const members = new Set(group.licenseIds);
    if (members.size !== group.licenseIds.length) fail("LICENSE_PASS_GROUP_MEMBERSHIP_AMBIGUOUS");
    groupsById.set(group.id, members);
  }
  const overrides = new Map();
  for (const override of groupOverrides) {
    if (!override || typeof override.groupId !== "string" || !groupsById.has(override.groupId)
      || !override.leaseTerms || typeof override.leaseTerms !== "object" || Array.isArray(override.leaseTerms)) fail("LICENSE_PASS_GROUP_OVERRIDE_NOT_OWNED");
    overrides.set(override.groupId, override.leaseTerms);
  }

  const seen = new Set();
  const eligible = [];
  for (const row of snapshot.licenses) {
    if (!row || typeof row.id !== "string" || !row.id || seen.has(row.id)) fail("LICENSE_PASS_INVENTORY_SNAPSHOT_INVALID");
    seen.add(row.id);
    if (normalizedWalletAddress(row.ownerWalletAddress) !== ownerWalletAddress
      || typeof row.isLeased !== "boolean" || typeof row.isBound !== "boolean"
      || typeof row.flagged !== "boolean" || typeof row.inTransit !== "boolean") fail("LICENSE_PASS_INVENTORY_FACTS_UNKNOWN");
    const leaseState = deriveLicenseLeaseState(row);
    if (leaseState === "unknown") fail("LICENSE_PASS_INVENTORY_FACTS_UNKNOWN");
    if (row.isLeased !== false || row.isBound !== false || row.flagged !== false
      || row.inTransit !== false || leaseState !== "not_leased") continue;
    const matchingOverrides = [...overrides.keys()].filter(groupId => groupsById.get(groupId).has(row.id));
    if (matchingOverrides.length > 1) fail("LICENSE_PASS_GROUP_OVERRIDE_AMBIGUOUS");
    const selectedGroupId = matchingOverrides[0] ?? null;
    const groupTerms = selectedGroupId ? overrides.get(selectedGroupId) : {};
    const termsSnapshot = validatedPassTerms({ ...issuanceBase, ...groupTerms });
    const hasLeaseWindow = (typeof row.leaseFrom === "string" && row.leaseFrom.length > 0)
      || (typeof row.leaseTo === "string" && row.leaseTo.length > 0);
    const observedEnd = typeof row.leaseTo === "string" && row.leaseTo.length > 0 ? Date.parse(row.leaseTo) : null;
    // Provider timestamps need not include milliseconds or use UTC. Persist
    // canonical instants; an unusable lease observation excludes this license
    // rather than invalidating every other license in the snapshot.
    if (observedEnd !== null && !Number.isFinite(observedEnd)) continue;
    eligible.push({
      licenseId: row.id,
      alias: typeof row.alias === "string" && row.alias.length > 0 ? row.alias.slice(0, 128) : null,
      leaseState,
      selectedGroupId,
      termsSnapshot,
      hasLeaseWindow,
      observedLeaseEndAt: observedEnd === null ? null : new Date(observedEnd).toISOString(),
    });
  }
  const prepared = Object.freeze({
    snapshotId: snapshot.coverage.indexedAt,
    ownerSubjectId: owner.subjectId,
    ownerWalletAddress,
    walletDefaults,
    ownedGroups: Object.freeze(groups.map(group => Object.freeze({
      groupId: group.id,
      name: typeof group.name === "string" && group.name.trim() ? group.name.trim().slice(0, 128) : group.id,
      licenseCount: group.licenseIds.length,
    })).sort((left, right) => left.name.localeCompare(right.name) || left.groupId.localeCompare(right.groupId))),
    eligible: Object.freeze(eligible.map(row => Object.freeze(row))),
  });
  preparedWalletInventorySelections.add(prepared);
  return prepared;
}

/** Apply durable locks after the store has checked every eligible candidate. */
export function selectPreparedWalletInventory(prepared, { durableLockedLicenseIds, cooldownLicenseIds = [], inventoryLimit = 1000 } = {}) {
  if (!preparedWalletInventorySelections.has(prepared)) fail("LICENSE_PASS_INVENTORY_INVALID");
  if (!Number.isSafeInteger(inventoryLimit) || inventoryLimit < 1 || inventoryLimit > 1000) fail("LICENSE_PASS_INVENTORY_LIMIT_INVALID");
  if (!Array.isArray(durableLockedLicenseIds) && !(durableLockedLicenseIds instanceof Set)) fail("LICENSE_PASS_INVENTORY_INVALID");
  if (!Array.isArray(cooldownLicenseIds)) fail("LICENSE_PASS_INVENTORY_INVALID");
  const { eligible } = prepared;
  const excludedIds = new Set([...durableLockedLicenseIds, ...cooldownLicenseIds]);
  const selected = selectLicensePassInventory({
    providerEligibleLicenses: eligible,
    durableLockedLicenseIds: excludedIds,
    inventoryLimit,
    compare: (left, right) => left.licenseId.localeCompare(right.licenseId),
    licenseIdOf: row => row.licenseId,
  });
  const unlockedEligible = eligible.filter(row => !excludedIds.has(row.licenseId));
  return Object.freeze({
    snapshotId: prepared.snapshotId,
    ownerSubjectId: prepared.ownerSubjectId,
    ownerWalletAddress: prepared.ownerWalletAddress,
    walletDefaults: prepared.walletDefaults,
    ownedGroups: prepared.ownedGroups,
    inventoryLimit,
    eligibleCount: unlockedEligible.length,
    selectedCount: selected.length,
    excludedByCeiling: Math.max(0, unlockedEligible.length - selected.length),
    entries: Object.freeze(selected.map(row => Object.freeze(row))),
  });
}

export function selectWalletInventory({ durableLockedLicenseIds, inventoryLimit = 1000, ...input } = {}) {
  return selectPreparedWalletInventory(prepareWalletInventorySelection({ ...input, inventoryLimit }), { durableLockedLicenseIds, inventoryLimit });
}

const INVALID = "LICENSE_PASS_INVENTORY_INVALID";
const MAX_INVENTORY_LIMIT = 10_000;

function assertLicenseId(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 128 || /[\u0000-\u001f\u007f]/.test(value)) throw new Error(INVALID);
  return value;
}

function assertInventoryLimit(value) {
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_INVENTORY_LIMIT) throw new Error(INVALID);
  return value;
}

function defaultLicenseId(row) {
  return row?.licenseId ?? row?.id;
}

/**
 * Select the bounded inventory from a provider-eligible, sortable candidate
 * list. Durable allocation locks are removed after sorting but before applying
 * the ceiling, so locked history cannot consume a slot and suppress refill.
 *
 * `compare` is the same ordering the inventory lane already uses. The helper
 * does not mutate the provider result, and returns the original candidate rows
 * in that order.
 */
export function selectLicensePassInventory({
  providerEligibleLicenses,
  durableLockedLicenseIds,
  inventoryLimit,
  compare,
  licenseIdOf = defaultLicenseId,
} = {}) {
  const limit = assertInventoryLimit(inventoryLimit);
  if (!Array.isArray(providerEligibleLicenses) || typeof compare !== "function" || typeof licenseIdOf !== "function") throw new Error(INVALID);
  if (!Array.isArray(durableLockedLicenseIds) && !(durableLockedLicenseIds instanceof Set)) throw new Error(INVALID);

  const lockedIds = new Set();
  for (const value of durableLockedLicenseIds) lockedIds.add(assertLicenseId(value));

  const ordered = providerEligibleLicenses.map((candidate) => {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) throw new Error(INVALID);
    return { candidate, licenseId: assertLicenseId(licenseIdOf(candidate)) };
  }).sort((left, right) => compare(left.candidate, right.candidate));

  const selected = [];
  for (const { candidate, licenseId } of ordered) {
    if (lockedIds.has(licenseId)) continue;
    selected.push(candidate);
    if (selected.length === limit) break;
  }
  return selected;
}

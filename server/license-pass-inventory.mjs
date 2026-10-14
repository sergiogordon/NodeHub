import { ProviderError } from "./provider-http.mjs";
import { deriveLicenseLeaseState } from "./license-pass-provider.mjs";
import { validatedPassTerms, normalizedWalletAddress } from "./license-pass-policy.mjs";

const fail = code => { throw new ProviderError(code, 503); };

/**
 * Select a bounded, wallet-owned current inventory snapshot for a scalable
 * dispenser. The caller supplies only server-read data; no client license IDs
 * or group membership is accepted by this function.
 */
export function selectWalletInventory({ owner, snapshot, groups, walletSettings, groupOverrides = [], inventoryLimit = 1000, now = Date.now(), maxAgeMs = 30_000 } = {}) {
  const ownerWalletAddress = normalizedWalletAddress(owner?.walletAddress);
  if (!owner || typeof owner.subjectId !== "string" || !owner.subjectId || !ownerWalletAddress) fail("LICENSE_PASS_OWNER_IDENTITY_UNAVAILABLE");
  if (!Number.isSafeInteger(inventoryLimit) || inventoryLimit < 1 || inventoryLimit > 1000) fail("LICENSE_PASS_INVENTORY_LIMIT_INVALID");
  if (!snapshot || snapshot.state !== "ready" || snapshot.coverage?.state !== "complete"
    || snapshot.coverage.indexing || snapshot.coverage.detailsComplete === false
    || !Number.isSafeInteger(snapshot.coverage.indexedCount)
    || !Number.isSafeInteger(snapshot.coverage.providerTotal)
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
    const termsSnapshot = validatedPassTerms({ ...walletDefaults, ...groupTerms });
    eligible.push({
      licenseId: row.id,
      alias: typeof row.alias === "string" && row.alias.length > 0 ? row.alias.slice(0, 128) : null,
      leaseState,
      selectedGroupId,
      termsSnapshot,
    });
  }
  eligible.sort((left, right) => left.licenseId.localeCompare(right.licenseId));
  const selected = eligible.slice(0, inventoryLimit);
  return Object.freeze({
    snapshotId: snapshot.coverage.indexedAt,
    ownerSubjectId: owner.subjectId,
    ownerWalletAddress,
    walletDefaults,
    // These are returned only on the owner configuration surface. Membership
    // itself remains server-read; the browser can choose a group by its opaque
    // owner-scoped ID but cannot submit members or wallet identity.
    ownedGroups: Object.freeze(groups.map(group => Object.freeze({
      groupId: group.id,
      name: typeof group.name === "string" && group.name.trim() ? group.name.trim().slice(0, 128) : group.id,
      licenseCount: group.licenseIds.length,
    })).sort((left, right) => left.name.localeCompare(right.name) || left.groupId.localeCompare(right.groupId))),
    inventoryLimit,
    eligibleCount: eligible.length,
    selectedCount: selected.length,
    excludedByCeiling: Math.max(0, eligible.length - selected.length),
    entries: Object.freeze(selected.map(row => Object.freeze(row))),
  });
}

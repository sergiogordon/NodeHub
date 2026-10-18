/**
 * Revalidate a license pass's configured group override at activation time.
 *
 * The helper intentionally performs no provider or storage reads. Callers pass
 * the current group memberships from a fresh, verified wallet selection and
 * the current wallet defaults and overrides. A successful result contains the
 * terms that may be used for the provider write; every failed result must be
 * handled before that write is attempted.
 */
import { resolveLicensePassTerms } from "./license-pass-provider.mjs";

const TERM_FIELDS = Object.freeze([
  "sharePercentage",
  "durationMonths",
  "minUptimePercentage",
  "marketplaceOn",
]);

export const LICENSE_PASS_GROUP_OVERRIDE_REVALIDATION = Object.freeze({
  INVALID: "LICENSE_PASS_GROUP_OVERRIDE_REVALIDATION_INVALID",
  AMBIGUOUS: "LICENSE_PASS_GROUP_OVERRIDE_AMBIGUOUS",
  GROUP_CHANGED: "LICENSE_PASS_GROUP_CHANGED",
  TERMS_CHANGED: "LICENSE_PASS_TERMS_CHANGED",
  TERMS_INVALID: "LICENSE_PASS_GROUP_OVERRIDE_TERMS_INVALID",
});

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function failure(code) {
  return Object.freeze({ ok: false, code });
}

function validIdentifier(value) {
  return typeof value === "string" && value.length > 0;
}

function normalizeSnapshotTerms(value) {
  if (!isRecord(value) || TERM_FIELDS.some((field) => !Object.hasOwn(value, field))) return null;
  if (!Number.isInteger(value.sharePercentage)
    || !Number.isInteger(value.durationMonths)
    || !Number.isInteger(value.minUptimePercentage)
    || typeof value.marketplaceOn !== "boolean") return null;
  return Object.fromEntries(TERM_FIELDS.map((field) => [field, value[field]]));
}

function termsEqual(left, right) {
  return TERM_FIELDS.every((field) => left[field] === right[field]);
}

function validOverride(override) {
  if (!isRecord(override) || !validIdentifier(override.groupId) || !isRecord(override.terms)) return false;
  const keys = Object.keys(override.terms);
  // An empty override is a valid explicit group binding that inherits all
  // current wallet defaults, matching normalizeWalletGroupOverrides().
  return keys.every((field) => TERM_FIELDS.includes(field));
}

function validVerifiedGroups(groups) {
  if (!Array.isArray(groups)) return false;
  const seen = new Set();
  for (const group of groups) {
    if (!isRecord(group) || !validIdentifier(group.id) || !Array.isArray(group.licenseIds)) return false;
    if (group.licenseIds.some((licenseId) => !validIdentifier(licenseId))
      || new Set(group.licenseIds).size !== group.licenseIds.length
      || seen.has(group.id)) return false;
    seen.add(group.id);
  }
  return true;
}

/**
 * Recompute the effective group selection and terms from fresh verified data.
 *
 * Input contract:
 * - `verifiedGroups` is the `groups` array returned by the fresh wallet
 *   selection validation; each entry has `id` and `licenseIds`.
 * - `groupOverrides` is the current configured list in `{ groupId, terms }`
 *   form. A terms object may be empty (inherit wallet defaults) or specify any
 *   subset of the four effective lease fields.
 * - `reservation` contains the activation snapshot: `selectedGroupId` is a
 *   string or explicit `null`, and `terms` contains all four effective fields.
 * - `passTerms`, when present, is the pass definition. It is the base for the
 *   terms that may be written. A group override may replace individual fields.
 *   Live wallet settings are not a source once the pass has its own terms.
 * - `walletSettings` uses the wallet settings keys accepted by
 *   `resolveLicensePassTerms`. It is the base only when `passTerms` is omitted.
 *
 * More than one matching override is ambiguous, even when two overrides
 * happen to carry equal terms. The group choice is compared before the terms,
 * and `null` is an explicit snapshot value rather than a wildcard.
 */
export function revalidateLicensePassGroupOverride({
  licenseId,
  verifiedGroups,
  groupOverrides = [],
  walletSettings = null,
  passTerms = null,
  reservation,
} = {}) {
  if (!validIdentifier(licenseId)
    || !validVerifiedGroups(verifiedGroups)
    || !Array.isArray(groupOverrides)
    || groupOverrides.some((override) => !validOverride(override))
    || (passTerms !== null && passTerms !== undefined && !isRecord(passTerms))
    || (walletSettings !== null && walletSettings !== undefined && !isRecord(walletSettings))
    || !isRecord(reservation)
    || !(reservation.selectedGroupId === null || validIdentifier(reservation.selectedGroupId))) {
    return failure(LICENSE_PASS_GROUP_OVERRIDE_REVALIDATION.INVALID);
  }

  const reservationTerms = normalizeSnapshotTerms(reservation.terms);
  if (!reservationTerms) return failure(LICENSE_PASS_GROUP_OVERRIDE_REVALIDATION.INVALID);

  const membership = new Set(
    verifiedGroups
      .filter((group) => group.licenseIds.includes(licenseId))
      .map((group) => group.id),
  );
  const availableGroupIds = new Set(verifiedGroups.map((group) => group.id));
  if (groupOverrides.some((override) => !availableGroupIds.has(override.groupId))) {
    return failure(LICENSE_PASS_GROUP_OVERRIDE_REVALIDATION.GROUP_CHANGED);
  }
  const matchingOverrides = groupOverrides.filter((override) => membership.has(override.groupId));
  if (matchingOverrides.length > 1) return failure(LICENSE_PASS_GROUP_OVERRIDE_REVALIDATION.AMBIGUOUS);

  const selectedGroupId = matchingOverrides[0]?.groupId ?? null;
  if (selectedGroupId !== reservation.selectedGroupId) return failure(LICENSE_PASS_GROUP_OVERRIDE_REVALIDATION.GROUP_CHANGED);

  let terms;
  try {
    const overrideTerms = matchingOverrides[0]?.terms;
    terms = passTerms
      ? resolveLicensePassTerms({ requested: { ...passTerms, ...(overrideTerms ?? {}) } })
      : resolveLicensePassTerms({ walletSettings, requested: overrideTerms });
  } catch {
    return failure(LICENSE_PASS_GROUP_OVERRIDE_REVALIDATION.TERMS_INVALID);
  }

  const effectiveTerms = normalizeSnapshotTerms(terms);
  if (!effectiveTerms || !termsEqual(effectiveTerms, reservationTerms)) {
    return failure(LICENSE_PASS_GROUP_OVERRIDE_REVALIDATION.TERMS_CHANGED);
  }

  return Object.freeze({ ok: true, selectedGroupId, terms });
}

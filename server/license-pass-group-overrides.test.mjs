import assert from "node:assert/strict";
import test from "node:test";
import {
  LICENSE_PASS_GROUP_OVERRIDE_REVALIDATION as REVALIDATION,
  revalidateLicensePassGroupOverride,
} from "./license-pass-group-overrides.mjs";
import { resolveLicensePassTerms } from "./license-pass-provider.mjs";

const LICENSE_ID = "license_123";
const WALLET_SETTINGS = Object.freeze({
  licenseLeaseDefaultSharePercentage: 55,
  licenseLeaseDefaultDurationMonths: 4,
  licenseLeaseDefaultMinUptimePercentage: 35,
  licenseMarketplaceOn: false,
});
const OVERRIDE_A = Object.freeze({
  groupId: "group_a",
  terms: Object.freeze({ sharePercentage: 45, durationMonths: 3 }),
});
const OVERRIDE_B = Object.freeze({
  groupId: "group_b",
  terms: Object.freeze({ sharePercentage: 40 }),
});

function snapshot(selectedGroupId, terms = resolveLicensePassTerms({
  walletSettings: WALLET_SETTINGS,
  requested: selectedGroupId === "group_a" ? OVERRIDE_A.terms : undefined,
})) {
  return { selectedGroupId, terms };
}

function check({
  selectedGroupId = null,
  terms,
  verifiedGroups = [],
  groupOverrides = [OVERRIDE_A, OVERRIDE_B],
  walletSettings = WALLET_SETTINGS,
} = {}) {
  return revalidateLicensePassGroupOverride({
    licenseId: LICENSE_ID,
    verifiedGroups,
    groupOverrides,
    walletSettings,
    reservation: snapshot(selectedGroupId, terms),
  });
}

test("rejects a license that joined an overridden group after reservation", () => {
  const result = check({
    selectedGroupId: null,
    terms: resolveLicensePassTerms({ walletSettings: WALLET_SETTINGS }),
    verifiedGroups: [{ id: "group_a", licenseIds: [LICENSE_ID] }],
    groupOverrides: [OVERRIDE_A],
  });

  assert.deepEqual(result, { ok: false, code: REVALIDATION.GROUP_CHANGED });
});

test("rejects when fresh membership matches a second configured override", () => {
  const result = check({
    selectedGroupId: "group_a",
    verifiedGroups: [
      { id: "group_a", licenseIds: [LICENSE_ID] },
      { id: "group_b", licenseIds: [LICENSE_ID] },
    ],
  });

  assert.deepEqual(result, { ok: false, code: REVALIDATION.AMBIGUOUS });
});

test("rejects duplicate members in the fresh group snapshot", () => {
  const result = check({
    verifiedGroups: [{ id: "group_a", licenseIds: [LICENSE_ID, LICENSE_ID] }],
    groupOverrides: [OVERRIDE_A],
  });

  assert.deepEqual(result, { ok: false, code: REVALIDATION.INVALID });
});

test("rejects a configured override whose owner group is absent from the fresh snapshot", () => {
  const result = check({
    selectedGroupId: null,
    verifiedGroups: [{ id: "other_group", licenseIds: [] }],
    groupOverrides: [OVERRIDE_A],
  });

  assert.deepEqual(result, { ok: false, code: REVALIDATION.GROUP_CHANGED });
});

test("rejects removal of the reserved overridden group", () => {
  const result = check({
    selectedGroupId: "group_a",
    verifiedGroups: [{ id: "group_a", licenseIds: [] }],
    groupOverrides: [OVERRIDE_A],
  });

  assert.deepEqual(result, { ok: false, code: REVALIDATION.GROUP_CHANGED });
});

test("rejects a change from the reserved group to a different overridden group", () => {
  const result = check({
    selectedGroupId: "group_a",
    verifiedGroups: [{ id: "group_b", licenseIds: [LICENSE_ID] }],
  });

  assert.deepEqual(result, { ok: false, code: REVALIDATION.GROUP_CHANGED });
});

test("rejects changed effective terms even when the group is unchanged", () => {
  const oldTerms = resolveLicensePassTerms({ walletSettings: WALLET_SETTINGS, requested: OVERRIDE_A.terms });
  const updatedOverride = { ...OVERRIDE_A, terms: { ...OVERRIDE_A.terms, durationMonths: 6 } };
  const result = check({
    selectedGroupId: "group_a",
    terms: oldTerms,
    verifiedGroups: [{ id: "group_a", licenseIds: [LICENSE_ID] }],
    groupOverrides: [updatedOverride],
  });

  assert.deepEqual(result, { ok: false, code: REVALIDATION.TERMS_CHANGED });
});

test("uses the pass terms when they differ from the live wallet defaults", () => {
  const passTerms = { sharePercentage: 45, durationMonths: 12, minUptimePercentage: 55, marketplaceOn: false };
  const result = revalidateLicensePassGroupOverride({
    licenseId: LICENSE_ID,
    verifiedGroups: [],
    groupOverrides: [],
    passTerms,
    walletSettings: { ...WALLET_SETTINGS, licenseLeaseDefaultSharePercentage: 50, licenseMarketplaceOn: true },
    reservation: { selectedGroupId: null, terms: passTerms },
  });
  assert.deepEqual(result, { ok: true, selectedGroupId: null, terms: resolveLicensePassTerms({ requested: passTerms }) });
});

test("rejects wallet-default changes when no group override applies", () => {
  const oldTerms = resolveLicensePassTerms({ walletSettings: WALLET_SETTINGS });
  const updatedWalletSettings = { ...WALLET_SETTINGS, licenseLeaseDefaultSharePercentage: 60 };
  const result = check({
    selectedGroupId: null,
    terms: oldTerms,
    verifiedGroups: [],
    groupOverrides: [],
    walletSettings: updatedWalletSettings,
  });

  assert.deepEqual(result, { ok: false, code: REVALIDATION.TERMS_CHANGED });
});

test("accepts unchanged membership and returns terms recomputed from current wallet defaults and override", () => {
  const expectedTerms = resolveLicensePassTerms({ walletSettings: WALLET_SETTINGS, requested: OVERRIDE_A.terms });
  const result = check({
    selectedGroupId: "group_a",
    terms: expectedTerms,
    verifiedGroups: [{ id: "group_a", licenseIds: [LICENSE_ID] }],
    groupOverrides: [OVERRIDE_A],
  });

  assert.deepEqual(result, { ok: true, selectedGroupId: "group_a", terms: expectedTerms });
});

test("accepts an empty group override at activation using current wallet defaults", () => {
  const expectedTerms = resolveLicensePassTerms({ walletSettings: WALLET_SETTINGS });
  const result = check({
    selectedGroupId: "group_a",
    terms: expectedTerms,
    verifiedGroups: [{ id: "group_a", licenseIds: [LICENSE_ID] }],
    groupOverrides: [{ groupId: "group_a", terms: {} }],
  });

  assert.deepEqual(result, { ok: true, selectedGroupId: "group_a", terms: expectedTerms });
});

test("accepts an unchanged explicit null group when no override currently applies", () => {
  const expectedTerms = resolveLicensePassTerms({ walletSettings: WALLET_SETTINGS });
  const result = check({
    selectedGroupId: null,
    terms: expectedTerms,
    verifiedGroups: [
      { id: "group_a", licenseIds: [] },
      { id: "unconfigured_group", licenseIds: [LICENSE_ID] },
    ],
    groupOverrides: [OVERRIDE_A],
  });

  assert.deepEqual(result, { ok: true, selectedGroupId: null, terms: expectedTerms });
});

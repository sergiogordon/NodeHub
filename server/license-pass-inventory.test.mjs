import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LICENSE_INDEX_MAX_RECORDS } from "./license-directory.mjs";
import { LICENSE_PASS_INVENTORY_CANDIDATE_LIMIT, prepareWalletInventorySelection, selectLicensePassInventory, selectPreparedWalletInventory, selectWalletInventory } from "./license-pass-inventory.mjs";

const WALLET = `0x${"a".repeat(40)}`;
const OWNER = { subjectId: "owner-subject", walletAddress: WALLET };
const DEFAULTS = {
  licenseLeaseDefaultSharePercentage: 45,
  licenseLeaseDefaultDurationMonths: 12,
  licenseLeaseDefaultMinUptimePercentage: 50,
  licenseMarketplaceOn: false,
};

it("durable inventory lock reads accept the full license-directory snapshot bound", () => {
  assert.equal(LICENSE_PASS_INVENTORY_CANDIDATE_LIMIT, LICENSE_INDEX_MAX_RECORDS);
});

function snapshot(rows, indexedAt = "2026-10-14T12:00:00.000Z") {
  return {
    state: "ready",
    licenses: rows,
    coverage: { state: "complete", indexedCount: rows.length, providerTotal: rows.length, indexedAt },
  };
}

function eligible(id) {
  return { id, ownerWalletAddress: WALLET, isLeased: false, isBound: false, flagged: false, inTransit: false, leaseState: "not_leased" };
}

describe("wallet-scoped scalable License Pass inventory", () => {
  it("normalizes provider lease observations and excludes unusable observations per license", () => {
    const rows = [
      { ...eligible('seconds'), leaseTo: '2027-06-01T00:00:00Z' },
      { ...eligible('offset'), leaseTo: '2027-06-01T02:00:00+02:00' },
      { ...eligible('invalid'), leaseTo: 'not-a-provider-instant' },
      eligible('no-observation'),
    ];
    const result = selectWalletInventory({ owner: OWNER, snapshot: snapshot(rows), groups: [], walletSettings: DEFAULTS, durableLockedLicenseIds: [], now: Date.parse('2026-10-14T12:00:01.000Z') });
    assert.deepEqual(result.entries.map(row => [row.licenseId, row.observedLeaseEndAt]), [
      ['no-observation', null], ['offset', '2027-06-01T00:00:00.000Z'], ['seconds', '2027-06-01T00:00:00.000Z'],
    ]);
  });
  it("caps the selected current inventory at exactly 1,000, even when more qualify", () => {
    const rows = Array.from({ length: 1007 }, (_, index) => eligible(`license-${String(index).padStart(4, "0")}`));
    const result = selectWalletInventory({ owner: OWNER, snapshot: snapshot(rows), groups: [], walletSettings: DEFAULTS, durableLockedLicenseIds: [], now: Date.parse("2026-10-14T12:00:01.000Z") });
    assert.equal(result.eligibleCount, 1007);
    assert.equal(result.selectedCount, 1000);
    assert.equal(result.excludedByCeiling, 7);
    assert.equal(result.entries[0].licenseId, "license-0000");
    assert.equal(result.entries.at(-1).licenseId, "license-0999");
  });

  it("removes tenant-wide durable locks before applying the inventory ceiling", () => {
    const rows = Array.from({ length: 5 }, (_, index) => eligible(`license-${index}`));
    const result = selectWalletInventory({
      owner: OWNER,
      snapshot: snapshot(rows),
      groups: [],
      walletSettings: DEFAULTS,
      durableLockedLicenseIds: ["license-0", "license-1"],
      inventoryLimit: 3,
      now: Date.parse("2026-10-14T12:00:01.000Z"),
    });
    assert.equal(result.eligibleCount, 3);
    assert.equal(result.selectedCount, 3);
    assert.equal(result.excludedByCeiling, 0);
    assert.deepEqual(result.entries.map(row => row.licenseId), ["license-2", "license-3", "license-4"]);
  });

  it("checks every eligible candidate before the 1,000-entry ceiling while skipping provider-ineligible IDs", () => {
    const rows = [
      eligible("historically-locked"),
      { ...eligible("currently-leased"), isLeased: true },
      { ...eligible("bound"), isBound: true },
      eligible("refill-candidate"),
    ];
    const prepared = prepareWalletInventorySelection({ owner: OWNER, snapshot: snapshot(rows), groups: [], walletSettings: DEFAULTS, now: Date.parse("2026-10-14T12:00:01.000Z") });
    assert.deepEqual(prepared.eligible.map(row => row.licenseId), ["historically-locked", "refill-candidate"]);
    const result = selectPreparedWalletInventory(prepared, { durableLockedLicenseIds: ["historically-locked"], inventoryLimit: 1 });
    assert.equal(result.eligibleCount, 1);
    assert.deepEqual(result.entries.map(row => row.licenseId), ["refill-candidate"]);
  });

  it("fails closed when a durable lock snapshot is unavailable", () => {
    assert.throws(() => selectWalletInventory({
      owner: OWNER,
      snapshot: snapshot([eligible("license-1")]),
      groups: [],
      walletSettings: DEFAULTS,
      now: Date.parse("2026-10-14T12:00:01.000Z"),
    }), { message: "LICENSE_PASS_INVENTORY_INVALID" });
  });

  it("fails closed for indexing, stale coverage, missing facts, or another wallet", () => {
    const one = snapshot([eligible("license-1")]);
    assert.throws(() => selectWalletInventory({ owner: OWNER, snapshot: { ...one, coverage: { ...one.coverage, indexing: { indexedCount: 0 } } }, groups: [], walletSettings: DEFAULTS, durableLockedLicenseIds: [], now: Date.parse("2026-10-14T12:00:01.000Z") }), /LICENSE_PASS_INVENTORY_SNAPSHOT_UNAVAILABLE/);
    assert.throws(() => selectWalletInventory({ owner: OWNER, snapshot: one, groups: [], walletSettings: DEFAULTS, durableLockedLicenseIds: [], now: Date.parse("2026-10-14T12:01:00.000Z") }), /LICENSE_PASS_INVENTORY_SNAPSHOT_UNAVAILABLE/);
    assert.throws(() => selectWalletInventory({ owner: OWNER, snapshot: snapshot([{ ...eligible("license-1"), ownerWalletAddress: `0x${"b".repeat(40)}` }]), groups: [], walletSettings: DEFAULTS, durableLockedLicenseIds: [], now: Date.parse("2026-10-14T12:00:01.000Z") }), /LICENSE_PASS_INVENTORY_FACTS_UNKNOWN/);
    assert.throws(() => selectWalletInventory({ owner: OWNER, snapshot: snapshot([{ id: "license-1", ownerWalletAddress: WALLET }]), groups: [], walletSettings: DEFAULTS, durableLockedLicenseIds: [], now: Date.parse("2026-10-14T12:00:01.000Z") }), /LICENSE_PASS_INVENTORY_FACTS_UNKNOWN/);
  });

  it("uses wallet defaults and only applies overrides to authenticated group members", () => {
    const groups = [{ id: "group-A", licenseIds: ["license-1"] }];
    const result = selectWalletInventory({ owner: OWNER, snapshot: snapshot([eligible("license-1"), eligible("license-2")]), groups, walletSettings: DEFAULTS, groupOverrides: [{ groupId: "group-A", leaseTerms: { sharePercentage: 50 } }], durableLockedLicenseIds: [], now: Date.parse("2026-10-14T12:00:01.000Z") });
    assert.deepEqual(result.entries.map(row => row.termsSnapshot), [
      { sharePercentage: 50, durationMonths: 12, minUptimePercentage: 50, marketplaceOn: false },
      { sharePercentage: 45, durationMonths: 12, minUptimePercentage: 50, marketplaceOn: false },
    ]);
    assert.throws(() => selectWalletInventory({ owner: OWNER, snapshot: snapshot([eligible("license-1")]), groups, walletSettings: DEFAULTS, groupOverrides: [{ groupId: "foreign-group", leaseTerms: { sharePercentage: 50 } }], durableLockedLicenseIds: [], now: Date.parse("2026-10-14T12:00:01.000Z") }), /LICENSE_PASS_GROUP_OVERRIDE_NOT_OWNED/);
  });

  it("builds issuance snapshots from the pass terms when the wallet defaults differ", () => {
    const result = selectWalletInventory({
      owner: OWNER,
      snapshot: snapshot([eligible("license-1")]),
      groups: [],
      walletSettings: { ...DEFAULTS, licenseLeaseDefaultSharePercentage: 50, licenseMarketplaceOn: true },
      passTerms: { sharePercentage: 45, durationMonths: 12, minUptimePercentage: 55, marketplaceOn: false },
      durableLockedLicenseIds: [],
      now: Date.parse("2026-10-14T12:00:01.000Z"),
    });
    assert.deepEqual(result.entries[0].termsSnapshot, { sharePercentage: 45, durationMonths: 12, minUptimePercentage: 55, marketplaceOn: false });
  });
});

function compareByLeaseEnd(left, right) {
  return left.leaseEndAt.localeCompare(right.leaseEndAt) || left.id.localeCompare(right.id);
}

describe("License Pass inventory selector", () => {
  it("skips an expired issued lock before applying the ceiling and refills from later eligible licenses", () => {
    const providerEligibleLicenses = [
      { id: "issued-expired", leaseEndAt: "2026-09-01T00:00:00.000Z" },
      { id: "eligible-a", leaseEndAt: "2026-09-02T00:00:00.000Z" },
      { id: "eligible-b", leaseEndAt: "2026-09-03T00:00:00.000Z" },
      { id: "eligible-c", leaseEndAt: "2026-09-04T00:00:00.000Z" },
    ];
    const originalOrder = providerEligibleLicenses.map(({ id }) => id);

    const selected = selectLicensePassInventory({
      providerEligibleLicenses,
      durableLockedLicenseIds: ["issued-expired"],
      inventoryLimit: 2,
      compare: compareByLeaseEnd,
    });

    assert.deepEqual(selected.map(({ id }) => id), ["eligible-a", "eligible-b"]);
    assert.deepEqual(providerEligibleLicenses.map(({ id }) => id), originalOrder, "sorting must not mutate the provider result");
  });

  it("uses each durable-lock snapshot to refill up to, but never beyond, the configured ceiling", () => {
    const providerEligibleLicenses = [
      { id: "reserved-a", leaseEndAt: "2026-09-01T00:00:00.000Z" },
      { id: "eligible-b", leaseEndAt: "2026-09-02T00:00:00.000Z" },
      { id: "eligible-c", leaseEndAt: "2026-09-03T00:00:00.000Z" },
    ];
    const select = (durableLockedLicenseIds) => selectLicensePassInventory({
      providerEligibleLicenses,
      durableLockedLicenseIds,
      inventoryLimit: 1,
      compare: compareByLeaseEnd,
    }).map(({ id }) => id);

    assert.deepEqual(select(["reserved-a"]), ["eligible-b"]);
    assert.deepEqual(select([]), ["reserved-a"], "a later revision that releases the lock makes the first row available again");
    assert.deepEqual(select(["reserved-a", "eligible-b", "eligible-c"]), [], "the ceiling cannot be bypassed by an empty refill");
  });

  it("rejects malformed selector bounds and candidate identity", () => {
    assert.throws(() => selectLicensePassInventory({
      providerEligibleLicenses: [], durableLockedLicenseIds: [], inventoryLimit: 0, compare: compareByLeaseEnd,
    }), { message: "LICENSE_PASS_INVENTORY_INVALID" });
    assert.throws(() => selectLicensePassInventory({
      providerEligibleLicenses: [{ alias: "missing identity" }], durableLockedLicenseIds: [], inventoryLimit: 1, compare: compareByLeaseEnd,
    }), { message: "LICENSE_PASS_INVENTORY_INVALID" });
  });
});

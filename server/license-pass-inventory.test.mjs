import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { selectWalletInventory } from "./license-pass-inventory.mjs";

const WALLET = `0x${"a".repeat(40)}`;
const OWNER = { subjectId: "owner-subject", walletAddress: WALLET };
const DEFAULTS = {
  licenseLeaseDefaultSharePercentage: 45,
  licenseLeaseDefaultDurationMonths: 12,
  licenseLeaseDefaultMinUptimePercentage: 50,
  licenseMarketplaceOn: false,
};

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
  it("caps the selected current inventory at exactly 1,000, even when more qualify", () => {
    const rows = Array.from({ length: 1007 }, (_, index) => eligible(`license-${String(index).padStart(4, "0")}`));
    const result = selectWalletInventory({ owner: OWNER, snapshot: snapshot(rows), groups: [], walletSettings: DEFAULTS, now: Date.parse("2026-10-14T12:00:01.000Z") });
    assert.equal(result.eligibleCount, 1007);
    assert.equal(result.selectedCount, 1000);
    assert.equal(result.excludedByCeiling, 7);
    assert.equal(result.entries[0].licenseId, "license-0000");
    assert.equal(result.entries.at(-1).licenseId, "license-0999");
  });

  it("fails closed for indexing, stale coverage, missing facts, or another wallet", () => {
    const one = snapshot([eligible("license-1")]);
    assert.throws(() => selectWalletInventory({ owner: OWNER, snapshot: { ...one, coverage: { ...one.coverage, indexing: { indexedCount: 0 } } }, groups: [], walletSettings: DEFAULTS, now: Date.parse("2026-10-14T12:00:01.000Z") }), /LICENSE_PASS_INVENTORY_SNAPSHOT_UNAVAILABLE/);
    assert.throws(() => selectWalletInventory({ owner: OWNER, snapshot: one, groups: [], walletSettings: DEFAULTS, now: Date.parse("2026-10-14T12:01:00.000Z") }), /LICENSE_PASS_INVENTORY_SNAPSHOT_UNAVAILABLE/);
    assert.throws(() => selectWalletInventory({ owner: OWNER, snapshot: snapshot([{ ...eligible("license-1"), ownerWalletAddress: `0x${"b".repeat(40)}` }]), groups: [], walletSettings: DEFAULTS, now: Date.parse("2026-10-14T12:00:01.000Z") }), /LICENSE_PASS_INVENTORY_FACTS_UNKNOWN/);
    assert.throws(() => selectWalletInventory({ owner: OWNER, snapshot: snapshot([{ id: "license-1", ownerWalletAddress: WALLET }]), groups: [], walletSettings: DEFAULTS, now: Date.parse("2026-10-14T12:00:01.000Z") }), /LICENSE_PASS_INVENTORY_FACTS_UNKNOWN/);
  });

  it("uses wallet defaults and only applies overrides to authenticated group members", () => {
    const groups = [{ id: "group-A", licenseIds: ["license-1"] }];
    const result = selectWalletInventory({ owner: OWNER, snapshot: snapshot([eligible("license-1"), eligible("license-2")]), groups, walletSettings: DEFAULTS, groupOverrides: [{ groupId: "group-A", leaseTerms: { sharePercentage: 50 } }], now: Date.parse("2026-10-14T12:00:01.000Z") });
    assert.deepEqual(result.entries.map(row => row.termsSnapshot), [
      { sharePercentage: 50, durationMonths: 12, minUptimePercentage: 50, marketplaceOn: false },
      { sharePercentage: 45, durationMonths: 12, minUptimePercentage: 50, marketplaceOn: false },
    ]);
    assert.throws(() => selectWalletInventory({ owner: OWNER, snapshot: snapshot([eligible("license-1")]), groups, walletSettings: DEFAULTS, groupOverrides: [{ groupId: "foreign-group", leaseTerms: { sharePercentage: 50 } }], now: Date.parse("2026-10-14T12:00:01.000Z") }), /LICENSE_PASS_GROUP_OVERRIDE_NOT_OWNED/);
  });
});

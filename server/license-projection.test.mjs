import assert from "node:assert/strict";
import { test } from "node:test";
import { createLiveData } from "./live-data.mjs";

const wallet = "0x0000000000000000000000000000000000000001";
const member = { id: "owned-license", alias: null, attested: null, isBound: true, isLeased: false };
const row = { id: member.id, ownerWalletAddress: wallet, alias: null, nodeId: "node-a", deviceName: "Test device", isOnline: false, uptime: 0, chainId: 869, inTransit: false, activationStartAt: null, activationEndAt: null, leaseFrom: null, leaseTo: null, validationLastSuccessAt: "2026-09-12T00:00:00Z", flagged: false, flagReason: null, attested: null, attestationTier: null, leaseUserId: "private-lessee", deviceId: "private-device" };
function adapter({ list = [row], ids = [member], failIds = false, performance = [] } = {}) {
  return createLiveData({ sessions: { requireSession: async () => ({ walletAddress: wallet, subjectId: "user-a", accessToken: "test-token" }) }, request: async path => {
    if (path.endsWith("licenses_get_all_ids")) {
      if (failIds) throw new Error("Unavailable");
      return ids;
    }
    if (path.endsWith("statistics_license_performance")) return performance;
    if (path.endsWith("licenses_get_licenses")) return list;
    if (path.endsWith("licenses_get_activation_credits_balance")) return 0;
    return [];
  } });
}

test("inventory joins exact license identity flags and projects operational fields only", async () => {
  const result = await adapter().load("/api/licenses", {});
  const license = result.data.licenses[0];
  assert.equal(result.state, "ok");
  assert.equal(license.isBound, true);
  assert.equal(license.isLeased, false);
  assert.equal(license.isOnline, false);
  assert.equal(license.uptime, 0);
  assert.equal(license.activationStartAt, null);
  assert.equal(license.attested, null);
  assert.equal(license.deviceName, "Test device");
  assert.doesNotMatch(JSON.stringify(result), /private-lessee|private-device|ownerWalletAddress|test-token/);
});

test("inventory projects active lease distribution without exposing upstream settings", async () => {
  const result = await adapter({ list: [{ ...row, leaseSharePercentage: 45, leaseMinUptimePercentage: 60, settings: { leaseDefaultSharePercentage: 50, leaseDefaultDurationMonths: 12, leaseDefaultMinUptimePercentage: 95, marketplaceOn: false } }] }).load("/api/licenses", {});
  const license = result.data.licenses[0];
  assert.deepEqual(license.distribution, { unoPercentage: 45, uloPercentage: 55, source: "active-lease" });
  assert.equal("settings" in license, false);
  assert.equal("leaseSharePercentage" in license, false);
});

test("unavailable or unrelated identity rows never invent bound and leased flags", async () => {
  for (const options of [{ failIds: true }, { ids: [{ ...member, id: "other-license" }] }]) {
    const result = await adapter(options).load("/api/licenses", {});
    assert.equal(result.data.licenses[0].isBound, null);
    assert.equal(result.data.licenses[0].isLeased, null);
  }
});

test("an explicit foreign owner in a returned inventory fails closed", async () => {
  await assert.rejects(adapter({ list: [{ ...row, ownerWalletAddress: "0x0000000000000000000000000000000000000002" }] }).load("/api/licenses", {}), { code: "UPSTREAM_SUBJECT_MISMATCH", status: 401 });
});

test("a missing owner column in inventory fails closed", async () => {
  const { ownerWalletAddress: _ignored, ...unowned } = row;
  await assert.rejects(adapter({ list: [unowned] }).load("/api/licenses", {}), { code: "UPSTREAM_SUBJECT_MISMATCH", status: 401 });
});

test("statistics performance rows project group membership without leaking nested license data", async () => {
  const base = { alias: null, leased: false, bound: true, flagged: false, uptime7d: 0.9, ups24hMicros: 1, ups7dMicros: 2, ups30dMicros: 3, upsAllMicros: 4, totalCount: 3 };
  const performance = [
    {
      ...base,
      licenseId: member.id,
      nodeId: "node-a",
      groups: [{
        id: "group-1",
        name: "Primary nodes",
        licenseCount: 2,
        licenseIds: ["private-license"],
        licenses: [{ id: "private-license", ownerWalletAddress: wallet }],
        updatedAt: "2026-09-01T00:00:00.000Z",
      }],
    },
    { ...base, licenseId: "owned-license-2", nodeId: "node-b", groups: [] },
    { ...base, licenseId: "owned-license-3", nodeId: "node-c" },
  ];
  delete performance[2].groups;
  const result = await adapter({ performance }).load("/api/statistics", {});
  const rows = result.data.licensePerformance;
  assert.deepEqual(rows[0].groups, [{ id: "group-1", name: "Primary nodes", licenseCount: 2 }]);
  // An empty list stays empty, and a row the provider returned without the
  // column stays unavailable rather than becoming "belongs to no groups".
  assert.deepEqual(rows[1].groups, []);
  assert.equal(rows[2].groups, null);
  assert.doesNotMatch(JSON.stringify(result), /private-license|licenseIds|ownerWalletAddress|updatedAt/);
});

test("malformed optional statistics groups stay unavailable without hiding core metrics", async () => {
  const performance = [{ licenseId: member.id, nodeId: "node-a", groups: ["provider-group"], leased: false, bound: true, flagged: false, uptime7d: null, ups24hMicros: 1, ups7dMicros: 2, ups30dMicros: 3, upsAllMicros: 4, totalCount: 1 }];
  const result = await adapter({ performance }).load("/api/statistics", {});
  assert.equal(result.state, "partial");
  assert.equal(result.data.licensePerformance[0].groups, null);
  assert.equal(result.data.licensePerformance[0].upsAllMicros, 4);
  assert.deepEqual(result.sources.find(source => source.id === "statistics.license-performance"), { id: "statistics.license-performance", state: "ok" });
  assert.equal(result.data.licensePerformanceGroupsError, "PROVIDER_SCHEMA_INVALID");
});

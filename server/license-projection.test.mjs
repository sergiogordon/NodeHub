import assert from "node:assert/strict";
import { test } from "node:test";
import { createLiveData } from "./live-data.mjs";

const wallet = "0x0000000000000000000000000000000000000001";
const member = { id: "owned-license", alias: null, attested: null, isBound: true, isLeased: false };
const row = { id: member.id, ownerWalletAddress: wallet, alias: null, nodeId: "node-a", deviceName: "Test device", isOnline: false, uptime: 0, chainId: 869, inTransit: false, activationStartAt: null, activationEndAt: null, leaseFrom: null, leaseTo: null, validationLastSuccessAt: "2026-09-12T00:00:00Z", flagged: false, flagReason: null, attested: null, attestationTier: null, leaseUserId: "private-lessee", deviceId: "private-device" };
function adapter({ list = [row], ids = [member], failIds = false } = {}) {
  return createLiveData({ sessions: { requireSession: async () => ({ walletAddress: wallet, subjectId: "user-a", accessToken: "test-token" }) }, request: async path => {
    if (path.endsWith("licenses_get_all_ids")) {
      if (failIds) throw new Error("Unavailable");
      return ids;
    }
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

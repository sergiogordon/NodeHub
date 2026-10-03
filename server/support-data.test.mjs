import test from "node:test";
import assert from "node:assert/strict";
import { createLiveData } from "./live-data.mjs";
import { supportContextWindow } from "./support-context-window.mjs";
import { supportDataPacket } from "./support-data.mjs";
import { ProviderError } from "./provider-http.mjs";

const window = supportContextWindow(Date.parse("2026-10-02T12:00:00Z"));
const session = { subjectId: "owner-one", walletAddress: "0x" + "a".repeat(40), accessToken: "synthetic-token" };
const target = { licenseId: "owned-license" };
function adapter({ foreignOwner = false, foreignDaily = false, foreignKyc = false, foreignWithdrawal = false, unavailable = false, sparse = false } = {}) {
  const calls = [];
  const data = createLiveData({ sessions: {}, request: async (path, options) => {
    calls.push({ path, body: options?.body });
    if (path.endsWith("licenses_get_all_ids")) return [{ id: "owned-license", alias: null, isBound: true, isLeased: true, attested: null }];
    if (path.endsWith("licenses_get_licenses")) return [{ id: "owned-license", ownerWalletAddress: foreignOwner ? "0x" + "b".repeat(40) : session.walletAddress }];
    if (unavailable) throw new ProviderError("PROVIDER_HTTP_503", 503);
    if (path.endsWith("statistics_license_daily")) return sparse ? [] : [{ date: "2026-10-01", uptime: null, sumMicros: 1200000, allocationCount: 2, buckets: ["license_owner"], ...(foreignDaily ? { licenseId: "foreign-license" } : {}) }];
    if (path.endsWith("kyc_get_status")) return { status: "verified", isVerified: true, userId: foreignKyc ? "foreign-subject" : session.subjectId, updatedAt: "2026-10-01T12:00:00Z", verifiedName: "PRIVATE NAME", verifiedAddress: "PRIVATE ADDRESS", failureReason: "PRIVATE TEXT", url: "https://private.test" };
    if (path.endsWith("rewards_get_withdrawals")) return [{ id: "private-id", userId: foreignWithdrawal ? "foreign-subject" : session.subjectId, amountMicros: 7000000, bypassedMinimum: false, createdAt: "2026-10-01T12:00:00Z", completedAt: "2026-10-02T10:00:00Z", request: { walletAddress: "PRIVATE WALLET", quote: "PRIVATE QUOTE" } }];
    throw new Error("Unexpected provider path");
  } });
  return { data, calls };
}

test("actual authorized reads populate dated license metrics and owner-only statuses without PII or invented ULO facts", async () => {
  const { data, calls } = adapter();
  const view = await data.readOwnedSupportData(session, target, window);
  assert.equal(view.dailyLicense.value[0].uptime, null); assert.equal(view.dailyLicense.value[0].rewardMicros, "1200000");
  assert.deepEqual(view.dailyLicense.value[0].recordedTaskBuckets, ["license_owner"]);
  assert.equal(view.dailyLicense.measurementWindow.startDate, "2026-09-30"); assert.equal(view.dailyLicense.measurementWindow.currentDayMayBePartial, true);
  assert.equal(view.ownerAccount.kyc.scope, "uno_owner_account"); assert.equal(view.ownerAccount.kyc.value.status, "verified");
  assert.equal(view.ownerAccount.withdrawals.value[0].status, "completed");
  assert.equal(view.ulo.earnings.state, "unknown"); assert.equal(view.ulo.kyc.state, "unknown"); assert.equal(view.ulo.withdrawals.state, "unknown"); assert.equal(view.ulo.taskInventory.state, "unknown");
  assert.doesNotMatch(JSON.stringify(view), /PRIVATE|private-id|private.test|synthetic-token|owner-one/);
  const packet = supportDataPacket(view);
  assert.equal(packet.ownerAccount, undefined); assert.doesNotMatch(JSON.stringify(packet), /7000000|verified|completed/);
  assert.ok(view.dailyLicense.readAt); assert.equal(view.dailyLicense.observedAt, null);
  const request = calls.find(call => call.path.endsWith("statistics_license_daily"));
  assert.equal(request.body.licenseId, "owned-license"); assert.equal(request.body.startDate, "2026-09-30"); assert.equal(request.body.endDate, "2026-10-02");
});

test("sparse and failed reads stay unknown or empty, never zero or no open tasks", async () => {
  const failed = await adapter({ unavailable: true }).data.readOwnedSupportData(session, target, window);
  assert.equal(failed.dailyLicense.state, "unknown"); assert.equal(failed.dailyLicense.value, null);
  assert.equal(failed.ownerAccount.kyc.value, null); assert.equal(failed.ownerAccount.withdrawals.value, null);
  const sparse = await adapter({ sparse: true }).data.readOwnedSupportData(session, target, window);
  assert.deepEqual(sparse.dailyLicense.value, []); assert.equal(sparse.ulo.taskInventory.state, "unknown");
});

test("foreign ownership, selected daily rows, KYC subject and withdrawal recipient fail closed", async () => {
  for (const option of ["foreignOwner", "foreignDaily", "foreignKyc", "foreignWithdrawal"]) {
    const h = adapter({ [option]: true });
    await assert.rejects(h.data.readOwnedSupportData(session, target, window), error => [401, 403].includes(error.status));
    if (option === "foreignOwner") assert.equal(h.calls.length, 2);
  }
});

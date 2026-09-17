import assert from "node:assert/strict";
import { test } from "node:test";
import { createLiveData } from "./live-data.mjs";

const wallet = "0x" + "a".repeat(40);
const session = { walletAddress: wallet, subjectId: "uno-user", accessToken: "test-access" };
const licenseId = "owned-license";
const leaseCode = "lease-code";
const leaseDetails = { endAt: "2027-09-01T12:00:00.000Z", startAt: "2026-09-01T12:00:00.000Z", leaseCode, sharePercentage: 45, minUptimePercentage: 60 };
const membership = { id: licenseId, alias: null, attested: null, isBound: true, isLeased: true };
// The live licenses.list row identifies its lessee, while the lease code is
// resolved separately by get_lease_id_by_license.
const licenseRow = { id: licenseId, alias: "Synthetic license", ownerWalletAddress: wallet, nodeId: "node-1", leaseUserId: "ulo-user", leaseTo: "2027-09-01T12:00:00.000Z" };
const eligibilityRow = { isEligible: true, reason: "OK", activeLeaseId: leaseCode, conversationId: "conversation-1", unoUserId: "uno-user", uloUserId: "ulo-user", unoOptedIn: true, uloOptedIn: true };
const conversation = { id: "conversation-1", leaseId: leaseCode, unoUserId: "uno-user", uloUserId: "ulo-user", createdAt: "2026-09-01T12:00:00.000Z", updatedAt: "2026-09-10T12:00:00.000Z", unoBlockedAt: null, uloBlockedAt: null, unoLastReadAt: null, uloLastReadAt: null };
const emptyConversation = Object.fromEntries(["id", "leaseId", "unoUserId", "uloUserId", "createdAt", "updatedAt", "unoBlockedAt", "uloBlockedAt", "unoLastReadAt", "uloLastReadAt"].map(field => [field, null]));

function adapter({ license = licenseRow, eligibility = [eligibilityRow], conversationForLease = conversation } = {}) {
  return createLiveData({
    sessions: { requireSession: async () => session },
    request: async path => {
      if (path.endsWith("licenses_get_all_ids")) return [membership];
      if (path.endsWith("licenses_get_licenses")) return [license];
      if (path.endsWith("get_lease_id_by_license")) return leaseDetails;
      if (path.endsWith("messaging_conversation_get_for_lease")) return conversationForLease;
      if (path.endsWith("messaging_contact_eligibility_get")) return eligibility;
      throw new Error(`unexpected upstream read ${path}`);
    },
  });
}

const readTarget = options => adapter(options).readOwnedMessagingTarget(session, { licenseId, page: 1 });

test("messaging target binds a real license row to its lease through eligibility", async () => {
  const target = await readTarget();
  assert.equal(target.leaseId, leaseCode);
  assert.equal(target.leaseStartAt, leaseDetails.startAt);
  assert.equal(target.leaseEndAt, leaseDetails.endAt);
  assert.equal(target.conversationId, "conversation-1");
  assert.equal(target.conversation.id, "conversation-1");
  assert.equal(target.eligibility.activeLeaseId, leaseCode);
});

test("a conflicting optional lease or ULO identity fails closed", async () => {
  await assert.rejects(readTarget({ license: { ...licenseRow, leaseId: "other-lease" } }), { code: "MESSAGING_LEASE_MISMATCH", status: 502 });
  await assert.rejects(readTarget({ license: { ...licenseRow, leaseUserId: "other-ulo" } }), { code: "MESSAGING_LEASE_MISMATCH", status: 502 });
});

test("a row that publishes the matching lease code remains accepted", async () => {
  const target = await readTarget({ license: { ...licenseRow, leaseId: leaseCode } });
  assert.equal(target.leaseId, leaseCode);
});

test("eligibility naming a different lease or no lease fails closed", async () => {
  await assert.rejects(readTarget({ eligibility: [{ ...eligibilityRow, activeLeaseId: "other-lease" }] }), { code: "MESSAGING_LEASE_MISMATCH", status: 502 });
  const { activeLeaseId: _omittedActiveLeaseId, ...identityLessEligibility } = eligibilityRow;
  await assert.rejects(readTarget({ eligibility: [identityLessEligibility] }), { code: "MESSAGING_ELIGIBILITY_UNAVAILABLE", status: 502 });
});

test("a lease without a conversation stays absent instead of failing the binding", async () => {
  for (const empty of [null, emptyConversation]) {
    const target = await readTarget({ conversationForLease: empty });
    assert.equal(target.conversation, null);
    assert.equal(target.conversationId, "conversation-1");
  }
  const { conversationId: _omittedConversationId, ...unlinkedEligibility } = eligibilityRow;
  const unlinked = await readTarget({ eligibility: [unlinkedEligibility], conversationForLease: null });
  assert.equal(unlinked.conversation, null);
  assert.equal(unlinked.conversationId, null);
});

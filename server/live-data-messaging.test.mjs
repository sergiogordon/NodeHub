import assert from "node:assert/strict";
import { test } from "node:test";
import { createLiveData } from "./live-data.mjs";
import { createProviderHttp, PROVIDER_RESPONSE_BYTE_CEILING } from "./provider-http.mjs";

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

const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const tick = () => new Promise(resolve => setImmediate(resolve));

test("messaging overlaps fresh eligibility with lease resolution only after membership and owner verification", async () => {
  const ids = deferred(), owner = deferred(), lease = deferred(), eligible = deferred(), summary = deferred(), calls = [];
  const live = createLiveData({ sessions: { requireSession: async () => session }, request: async path => {
    const name = path.split("/").at(-1); calls.push(name);
    if (name === "licenses_get_all_ids") return ids.promise;
    if (name === "licenses_get_licenses") return owner.promise;
    if (name === "get_lease_id_by_license") return lease.promise;
    if (name === "messaging_contact_eligibility_get") return eligible.promise;
    if (name === "messaging_conversation_get_for_lease") return summary.promise;
    throw new Error(`unexpected read ${name}`);
  } });
  let completed = false;
  const pending = live.readOwnedMessagingTarget(session, { licenseId }).then(value => { completed = true; return value; });
  await tick(); assert.deepEqual(calls, ["licenses_get_all_ids"]);
  ids.resolve([membership]); await tick(); assert.deepEqual(calls, ["licenses_get_all_ids", "licenses_get_licenses"]);
  owner.resolve([licenseRow]); await tick();
  assert.ok(calls.includes("get_lease_id_by_license")); assert.ok(calls.includes("messaging_contact_eligibility_get"));
  assert.ok(!calls.includes("messaging_conversation_get_for_lease"));
  lease.resolve(leaseDetails); await tick();
  assert.ok(calls.includes("messaging_conversation_get_for_lease"));
  summary.resolve(conversation); await tick(); assert.equal(completed, false);
  eligible.resolve([eligibilityRow]);
  const target = await pending; assert.equal(target.leaseId, leaseCode); assert.equal(target.conversationId, conversation.id);
});

test("missing membership or mismatched wallet never starts speculative messaging reads", async () => {
  for (const missing of [true, false]) {
    const calls = [];
    const live = createLiveData({ sessions: { requireSession: async () => session }, request: async path => {
      calls.push(path);
      if (path.endsWith("licenses_get_all_ids")) return missing ? [] : [membership];
      if (path.endsWith("licenses_get_licenses")) return [{ ...licenseRow, ownerWalletAddress: "0x" + "b".repeat(40) }];
      throw new Error("Messaging read started without verified ownership");
    } });
    await assert.rejects(live.readOwnedMessagingTarget(session, { licenseId }), { code: missing ? "LICENSE_NOT_AVAILABLE" : "UPSTREAM_SUBJECT_MISMATCH" });
    assert.equal(calls.length, missing ? 1 : 2);
  }
});

test("an early eligibility error is handled during lease resolution and cannot create an eligible target", async () => {
  for (const validLease of [true, false]) {
    const lease = deferred(); let summaryReads = 0;
    const error = Object.assign(new Error("Synthetic eligibility read failure"), { code: "SYNTHETIC_ELIGIBILITY_FAILED" });
    const live = createLiveData({ sessions: { requireSession: async () => session }, request: async path => {
      if (path.endsWith("licenses_get_all_ids")) return [membership];
      if (path.endsWith("licenses_get_licenses")) return [licenseRow];
      if (path.endsWith("get_lease_id_by_license")) return lease.promise;
      if (path.endsWith("messaging_contact_eligibility_get")) throw error;
      if (path.endsWith("messaging_conversation_get_for_lease")) { summaryReads++; return conversation; }
      throw new Error(`unexpected read ${path}`);
    } });
    const rejected = assert.rejects(live.readOwnedMessagingTarget(session, { licenseId }), { code: validLease ? "SYNTHETIC_ELIGIBILITY_FAILED" : "MESSAGING_NO_ACTIVE_LEASE" });
    await tick(); lease.resolve(validLease ? leaseDetails : null); await rejected;
    assert.equal(summaryReads, validLease ? 1 : 0);
  }
});

test("overlapping reads are repeated and a newly conflicting lease fails closed", async () => {
  let eligibilityReads = 0;
  const live = createLiveData({ sessions: { requireSession: async () => session }, request: async path => {
    if (path.endsWith("licenses_get_all_ids")) return [membership];
    if (path.endsWith("licenses_get_licenses")) return [licenseRow];
    if (path.endsWith("get_lease_id_by_license")) return leaseDetails;
    if (path.endsWith("messaging_conversation_get_for_lease")) return conversation;
    if (path.endsWith("messaging_contact_eligibility_get")) return [{ ...eligibilityRow, activeLeaseId: ++eligibilityReads === 1 ? leaseCode : "replacement-lease" }];
    throw new Error(`unexpected read ${path}`);
  } });
  await live.readOwnedMessagingTarget(session, { licenseId });
  await assert.rejects(live.readOwnedMessagingTarget(session, { licenseId }), { code: "MESSAGING_LEASE_MISMATCH" });
  assert.equal(eligibilityReads, 2);
});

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

test("a 3500-row mass-recipients read above 1MB uses the raised cap", async () => {
  const rows = Array.from({ length: 3500 }, (_, index) => ({
    licenseId: `lic-${String(index).padStart(4, "0")}`,
    licenseAlias: "a".repeat(280),
    leaseId: `lease-${index}`,
    conversationId: `conv-${index}`,
    uloUserId: `ulo-${index}`,
  }));
  const payload = JSON.stringify(rows);
  const bytes = Buffer.byteLength(payload);
  assert.ok(bytes > 1024 * 1024, `expected a 3500-row body above 1MB, got ${bytes}`);
  assert.ok(bytes < PROVIDER_RESPONSE_BYTE_CEILING);
  const http = createProviderHttp({
    maxBytes: 1024 * 1024,
    fetchImpl: async () => new Response(payload, { headers: { "content-type": "application/json" } }),
  });
  await assert.rejects(
    () => http("/rest/v1/rpc/messaging_mass_message_recipients_get", { method: "POST", body: {}, accessToken: session.accessToken }),
    { code: "PROVIDER_RESPONSE_TOO_LARGE" },
  );
  const live = createLiveData({ sessions: { requireSession: async () => session }, request: http });
  const accepted = await live.readMassMessageRecipients(session);
  assert.equal(accepted.length, 3500);
  assert.equal(accepted[0].licenseId, "lic-0000");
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

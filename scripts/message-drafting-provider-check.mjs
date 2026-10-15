// Integration through the real live-data reader and draft service. Provider
// responses are synthetic; this does not measure production or model quality.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createLiveData } from "../server/live-data.mjs";
import { createMessageAssist } from "../server/message-assist.mjs";
import { createLicenseMessaging } from "../server/license-messaging.mjs";

const wallet = "0x" + "a".repeat(40);
const session = { walletAddress: wallet, subjectId: "uno-user", accessToken: "synthetic" };
const licenseId = "owned-license";
const conversationId = "thread-1";
const report = { evidence: "synthetic provider contract integration", passed: [], failed: [] };
async function run(name, options, expected) {
  const calls = [];
  const leaseId = "lease-1";
  const conversation = { id: conversationId, licenseId, leaseId, unoUserId: "uno-user", uloUserId: "ulo-user", createdAt: "2026-09-01T12:00:00Z", updatedAt: "2026-10-01T12:00:00Z", unoBlockedAt: null, uloBlockedAt: null, ...options.conversation };
  const eligibility = { isEligible: true, reason: "OK", activeLeaseId: leaseId, conversationId, unoUserId: "uno-user", uloUserId: "ulo-user", unoOptedIn: true, uloOptedIn: true, ...options.eligibility };
  const record = { conversation, messages: [{ id: "message-1", body: "Can you check the node uptime?", senderUserId: "ulo-user", sentAt: "2026-10-01T12:00:00Z", readAt: null }], myOptIn: true, theirOptIn: true, userRole: "uno", isArchived: false, hasMore: false };
  const sessions = { requireSession: async () => session };
  const live = createLiveData({ sessions, request: async (path, init) => {
    assert.equal(init.method, "POST");
    calls.push(path);
    if (path.endsWith("licenses_get_all_ids")) return [{ id: licenseId, alias: null, attested: null, isBound: true, isLeased: true }];
    if (path.endsWith("licenses_get_licenses")) return [{ id: licenseId, alias: "Synthetic operator", ownerWalletAddress: wallet, nodeId: "node-1", leaseUserId: "ulo-user", leaseTo: "2027-09-01T12:00:00Z", flagged: true, isOnline: true, uptime: 0.97 }];
    if (path.endsWith("get_lease_id_by_license")) return { leaseCode: leaseId, startAt: "2026-09-01T12:00:00Z", endAt: "2027-09-01T12:00:00Z", sharePercentage: 45, minUptimePercentage: 60 };
    if (path.endsWith("messaging_conversation_get_for_lease")) return { ...conversation, ...options.current };
    if (path.endsWith("messaging_contact_eligibility_get")) return [eligibility];
    if (path.endsWith("messaging_conversation_get")) return record;
    throw new Error(`Unexpected provider read: ${path}`);
  } });
  const assist = createMessageAssist({ sessions, readOwnedMessagingTarget: live.readOwnedMessagingTarget, readOwnedMessagingPage: live.readOwnedMessagingPage, readMessagingConversation: live.readMessagingConversation });
  try {
    const request = assist.one({}, new URLSearchParams({ licenseId, page: "1", conversationId }));
    if (expected.error) await assert.rejects(request, { code: expected.error });
    else {
      const result = (await request).data;
      assert.equal(result.state, expected.state);
      assert.equal(result.reasonCode, expected.reason);
      if (expected.draft) {
        assert.match(result.draft, /97% uptime this past week/);
        assert.match(result.draft, /2027-09-01/);
        for (const liveAccepted of [false, true]) for (const idempotencyAccepted of [false, true]) {
          const messaging = createLicenseMessaging({ sessions, readOwnedMessagingTarget: live.readOwnedMessagingTarget, readMessagingConversation: live.readMessagingConversation, liveAccepted, idempotencyAccepted });
          const read = await messaging.read({}, new URLSearchParams({ licenseId, page: "1", conversationId }));
          assert.equal(read.data.sendingEnabled, liveAccepted && idempotencyAccepted);
          report.passed.push(`send capability requires both contracts: live=${liveAccepted}, idempotency=${idempotencyAccepted}`);
        }
      } else assert.equal(result.draft, null);
      if (expected.historical) assert.equal(calls.some(path => path.endsWith("licenses_get_licenses")), false);
    }
    report.passed.push(name);
  } catch (error) { report.failed.push({ name, error: String(error), calls }); }
}
await run("selected active thread retains verified flag, uptime, and lease", {}, { state: "hold", reason: "LICENSE_FLAGGED", draft: true });
await run("historical thread cannot draft for a replacement lease", { conversation: { leaseId: "old-lease" } }, { state: "unavailable", reason: "HISTORICAL_CONVERSATION", historical: true });
await run("foreign subject rejected", { conversation: { unoUserId: "other-uno" } }, { error: "UPSTREAM_SUBJECT_MISMATCH" });
await run("foreign license rejected", { conversation: { licenseId: "other-license" } }, { error: "MESSAGING_LICENSE_MISMATCH" });
await run("lease change during selected-thread lookup rejected", { current: { id: "replacement-thread" } }, { error: "MESSAGING_CONVERSATION_MISMATCH" });
await run("changed ULO rejected", { conversation: { uloUserId: "other-ulo" } }, { error: "MESSAGING_CONVERSATION_MISMATCH" });
await run("blocked thread cannot draft even with inconsistent eligibility", { conversation: { uloBlockedAt: "2026-10-01T11:00:00Z" } }, { state: "unavailable", reason: "BLOCKED_BY_THEM" });
await run("opted-out thread cannot draft even with inconsistent eligibility", { eligibility: { unoOptedIn: false } }, { state: "unavailable", reason: "MY_OPT_IN_REQUIRED" });
await mkdir("artifacts/message-drafting", { recursive: true });
await writeFile("artifacts/message-drafting/provider-report.json", JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
assert.equal(report.failed.length, 0);

import test from "node:test";
import assert from "node:assert/strict";
import { createInMemorySupportBrainStore } from "./support-brain.mjs";
import { createSupportRuns } from "./support-runs.mjs";

const session = { tenantId: "ccv", subjectId: "uno-1" };
const messages = [
  { id: "m1", senderUserId: "ulo-1", sentAt: "2026-09-29T10:00:00.000Z", body: "My uptime is good." },
  { id: "m2", senderUserId: "ulo-1", sentAt: "2026-09-29T10:01:00.000Z", body: "Why are my rewards low?" },
];

function harness({ rows = messages, conversationId = "conversation-1", leaseId = "lease-1", uloUserId = "ulo-1", eligible = true } = {}) {
  const store = createInMemorySupportBrainStore();
  const calls = [];
  const target = { licenseId: "license-1", conversationId, leaseId, eligibility: { isEligible: eligible, uloUserId: "ulo-1" } };
  const conversation = { conversation: { id: conversationId, licenseId: "license-1", leaseId, unoUserId: "uno-1", uloUserId }, messages: rows };
  const brain = { async prepare(input) {
    calls.push(input);
    return { state: "hold", draft: "I can help with that.\n\nRegards, Serg", summary: "Low rewards", decision: { route: "review", reason: "Jev unavailable" }, provenance: { draftId: "draft-1", provider: "openai-responses", modelVersion: "gpt-6-luna", policyVersionIds: ["low-rewards:ccv-2026-09-29"], evidenceIds: [] } };
  } };
  const service = createSupportRuns({ store, brain, loadTarget: async () => target, loadConversation: async () => conversation, now: () => Date.parse("2026-09-29T11:00:00.000Z") });
  return { service, calls, store, target, conversation };
}

test("binds the exact conversation and combines the latest unanswered ULO cluster", async () => {
  const { service, calls } = harness();
  const run = await service.create({ session, licenseId: "license-1", conversationId: "conversation-1", idempotencyKey: "request-1", expectedLatestMessageId: "m2" });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].messages.map(item => [item.id, item.isMine]), [["m1", false], ["m2", false]]);
  assert.deepEqual(calls[0].unansweredMessageIds, ["m1", "m2"]);
  assert.equal(run.availability, "generated");
  assert.equal(run.customerDraft, "I can help with that.\n\nRegards, Serg");
  assert.equal(run.deliveryPermission, "copy_only");
  assert.equal(run.latestMessageId, "m2");
});

test("rejects a mismatched participant, lease, or selected conversation before drafting", async () => {
  for (const changed of [
    { uloUserId: "ulo-2" },
    { leaseId: "lease-2" },
    { id: "conversation-2" },
  ]) {
    const { service, calls, conversation } = harness();
    Object.assign(conversation.conversation, changed);
    await assert.rejects(service.create({ session, licenseId: "license-1", conversationId: "conversation-1", idempotencyKey: "request-1" }), /SUPPORT_RUN_BINDING_INVALID/);
    assert.equal(calls.length, 0);
  }
});

test("operator's newest message produces no reply and unknown sender fails closed", async () => {
  const operator = { id: "m3", senderUserId: "uno-1", sentAt: "2026-09-29T10:02:00.000Z", body: "I have replied." };
  const first = harness({ rows: [...messages, operator] });
  const result = await first.service.create({ session, licenseId: "license-1", conversationId: "conversation-1", idempotencyKey: "request-1" });
  assert.equal(result.availability, "no_reply");
  assert.equal(first.calls.length, 0);
  const second = harness({ rows: [...messages, { ...operator, senderUserId: "someone-else" }] });
  await assert.rejects(second.service.create({ session, licenseId: "license-1", conversationId: "conversation-1", idempotencyKey: "request-1" }), /SUPPORT_RUN_SENDER_INVALID/);
});

test("idempotency reuses a run and approval, copy, and delivery remain separate", async () => {
  const { service, calls } = harness();
  const input = { session, licenseId: "license-1", conversationId: "conversation-1", idempotencyKey: "request-1" };
  const first = await service.create(input);
  const again = await service.create(input);
  assert.equal(again.runId, first.runId);
  assert.equal(calls.length, 1);
  const approved = await service.feedback({ session, runId: first.runId, decision: "approved_edited", finalReply: "Edited reply" });
  assert.ok(approved.approvedAt);
  assert.equal(approved.verifiedSentAt, null);
  const copied = await service.copied({ session, runId: first.runId });
  assert.ok(copied.copiedAt);
  assert.equal(copied.verifiedSentAt, null);
});

test("rejects stale expected message identity", async () => {
  const { service, calls } = harness();
  await assert.rejects(service.create({ session, licenseId: "license-1", conversationId: "conversation-1", idempotencyKey: "request-1", expectedLatestMessageId: "m1" }), /SUPPORT_RUN_STALE_INPUT/);
  assert.equal(calls.length, 0);
});

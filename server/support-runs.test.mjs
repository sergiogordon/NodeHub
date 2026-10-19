import test from "node:test";
import assert from "node:assert/strict";
import { createInMemorySupportBrainStore } from "./support-brain.mjs";
import { createSupportRuns, SUPPORT_RUN_LEASE_MS } from "./support-runs.mjs";

const session = { tenantId: "ccv", subjectId: "uno-1" };
const messages = [
  { id: "m1", senderUserId: "ulo-1", sentAt: "2026-09-29T10:00:00.000Z", body: "My uptime is good." },
  { id: "m2", senderUserId: "ulo-1", sentAt: "2026-09-29T10:01:00.000Z", body: "Why are my rewards low?" },
];

function harness({ rows = messages, conversationId = "conversation-1", leaseId = "lease-1", uloUserId = "ulo-1", eligible = true, manualSendEnabled = false, onPrepare = () => {}, clock = () => Date.parse("2026-09-29T11:00:00.000Z"), onTarget = () => {}, maxDailyRunsForSession = null, maxTenantRunsForSession = null } = {}) {
  const store = createInMemorySupportBrainStore();
  const calls = [];
  const target = { licenseId: "license-1", conversationId, leaseId, eligibility: { isEligible: eligible, uloUserId: "ulo-1" } };
  const conversation = { conversation: { id: conversationId, licenseId: "license-1", leaseId, unoUserId: "uno-1", uloUserId }, messages: structuredClone(rows), hasMore: false };
  const brain = { async prepare(input) {
    calls.push(input);
    await onPrepare({ target, conversation });
    return { state: "hold", draft: "I can help with that.\n\nRegards", summary: "Low rewards", decision: { route: "review", reason: "Jev unavailable" }, provenance: { draftId: "draft-1", provider: "openai-responses", modelVersion: "gpt-6-luna", policyVersionIds: ["low-rewards:ccv-2026-09-29"], evidenceIds: [] } };
  } };
  const service = createSupportRuns({ store, brain, loadTarget: async () => { onTarget({ target, conversation }); return target; }, loadConversation: async () => conversation, manualSendEnabled, now: clock, maxDailyRunsForSession, maxTenantRunsForSession });
  return { service, calls, store, target, conversation };
}

test("verified delivery replay is durably idempotent and does not reread provider targets", async () => {
  let replay = false, now = Date.parse("2026-09-29T11:00:00Z"), reads = 0;
  const h = harness({ manualSendEnabled: true, clock: () => now, onTarget: () => { reads++; if (replay) throw new Error("Provider unavailable during replay"); } });
  const run = await h.service.create({ session, licenseId: "license-1", conversationId: "conversation-1", idempotencyKey: "verified-replay" });
  await h.service.feedback({ session, runId: run.runId, decision: "approved_unchanged", finalReply: run.customerDraft });
  const input = { session, runId: run.runId, body: run.customerDraft, sentAt: new Date(now).toISOString() };
  const first = await h.service.verifiedSent(input), beforeReads = reads;
  replay = true; now += 60000;
  assert.deepEqual(await h.service.verifiedSent(input), first);
  assert.equal(reads, beforeReads);
  assert.equal(h.store.getRun("ccv", run.runId).updatedAt, first.updatedAt);
  await assert.rejects(h.service.verifiedSent({ ...input, session: { ...session, subjectId: "foreign" } }), { code: "SUPPORT_RUN_NOT_FOUND" });
  await assert.rejects(h.service.verifiedSent({ ...input, body: "Other text" }), { code: "SUPPORT_RUN_DELIVERY_INVALID" });
  await assert.rejects(h.service.verifiedSent({ ...input, sentAt: new Date(now).toISOString() }), { code: "SUPPORT_RUN_DELIVERY_INVALID" });
});

test("binds the exact conversation and combines the latest unanswered ULO cluster", async () => {
  const { service, calls } = harness();
  const run = await service.create({ session, licenseId: "license-1", conversationId: "conversation-1", idempotencyKey: "request-1", expectedLatestMessageId: "m2" });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].messages.map(item => [item.id, item.isMine]), [["m1", false], ["m2", false]]);
  assert.deepEqual(calls[0].unansweredMessageIds, ["m1", "m2"]);
  assert.equal(run.availability, "generated");
  assert.equal(run.customerDraft, "I can help with that.\n\nRegards");
  assert.equal(run.deliveryPermission, "copy_only");
  assert.equal(run.latestMessageId, "m2");
});

test("approval and copy revalidate every current restriction without a new message", async () => {
  for (const restrict of [h => h.target.eligibility.isEligible = false, h => h.conversation.myOptIn = false, h => h.conversation.theirOptIn = false, h => h.conversation.isArchived = true, h => h.conversation.conversation.unoBlockedAt = messages[0].sentAt, h => h.conversation.conversation.uloBlockedAt = messages[0].sentAt]) {
    const h = harness(); h.target.status = { flagged: true };
    const run = await h.service.create({ session, licenseId: "license-1", conversationId: "conversation-1", idempotencyKey: "restricted-copy" });
    await h.service.feedback({ session, runId: run.runId, decision: "approved_unchanged", finalReply: run.customerDraft });
    restrict(h);
    await assert.rejects(h.service.feedback({ session, runId: run.runId, decision: "approved_edited", finalReply: "Edited" }), { code: "SUPPORT_RUN_CONVERSATION_RESTRICTED" });
    await assert.rejects(h.service.copied({ session, runId: run.runId }), { code: "SUPPORT_RUN_CONVERSATION_RESTRICTED" });
    assert.equal(h.store.getRun("ccv", run.runId).copiedAt, null);
    assert.equal((await h.service.feedback({ session, runId: run.runId, decision: "rejected" })).approvedAt, null, "operator can still reject restricted content");
  }
  let revoke = false, reads = 0;
  const h = harness({ onTarget: ({ conversation }) => { if (revoke && ++reads === 2) conversation.theirOptIn = false; } });
  const run = await h.service.create({ session, licenseId: "license-1", conversationId: "conversation-1", idempotencyKey: "double-check" });
  revoke = true;
  await assert.rejects(h.service.feedback({ session, runId: run.runId, decision: "approved_unchanged", finalReply: run.customerDraft }), { code: "SUPPORT_RUN_CONVERSATION_RESTRICTED" });
  assert.equal(h.store.getRun("ccv", run.runId).approvedAt, null);
});

test("post-claim ownership or session failures terminate the reservation without regeneration", async () => {
  for (const kind of ["ownership", "session"]) {
    let changed = false;
    const h = harness({ onPrepare: ({ target }) => { changed = true; if (kind === "ownership") target.leaseId = "lease-2"; } });
    const input = { session, licenseId: "license-1", conversationId: "conversation-1", idempotencyKey: `failed-${kind}` };
    await assert.rejects(h.service.create(input, { assertSession: () => { if (kind === "session" && changed) throw new Error("SESSION_CHANGED"); } }));
    h.target.leaseId = "lease-1";
    const retry = await h.service.create(input);
    assert.equal(retry.reason, "SUPPORT_RUN_INTERRUPTED"); assert.equal(retry.customerDraft, null); assert.equal(retry.deliveryPermission, "prohibited"); assert.equal(h.calls.length, 1);
  }
});

test("expired leases terminate atomically and a late original request cannot resurrect a draft", async () => {
  let stamp = Date.parse("2026-09-29T11:00:00Z"), entered, release;
  const started = new Promise(resolve => { entered = resolve; }), gate = new Promise(resolve => { release = resolve; });
  const h = harness({ clock: () => stamp, onPrepare: async () => { entered(); await gate; } });
  const input = { session, licenseId: "license-1", conversationId: "conversation-1", idempotencyKey: "abandoned" };
  const first = h.service.create(input); await started;
  const pending = await h.service.create(input); assert.equal(pending.reason, "RUN_IN_PROGRESS");
  stamp += SUPPORT_RUN_LEASE_MS;
  const expired = await h.service.create(input); assert.equal(expired.reason, "SUPPORT_RUN_INTERRUPTED"); assert.equal(expired.runId, pending.runId);
  release(); const late = await first; assert.equal(late.reason, "SUPPORT_RUN_INTERRUPTED"); assert.equal(late.customerDraft, null);
  assert.equal((await h.service.get({ session, runId: late.runId })).reason, "SUPPORT_RUN_INTERRUPTED"); assert.equal(h.calls.length, 1);
});

test("flagged readable runs stay editable, while actual restrictions prevent drafting", async () => {
  const flagged = harness(); flagged.target.status = { flagged: true };
  const run = await flagged.service.create({ session, licenseId: "license-1", conversationId: "conversation-1", idempotencyKey: "flagged" });
  assert.equal(run.availability, "generated"); assert.equal(run.deliveryPermission, "copy_only");
  assert.ok(run.reviewReasons.includes("provider_flag"));
  for (const restrict of [h => h.conversation.isArchived = true, h => h.conversation.theirOptIn = false, h => h.conversation.conversation.uloBlockedAt = messages[0].sentAt, h => h.target.eligibility.isEligible = false]) {
    const h = harness(); restrict(h);
    const value = await h.service.create({ session, licenseId: "license-1", conversationId: "conversation-1", idempotencyKey: "restricted" });
    assert.equal(value.availability, "unavailable"); assert.equal(value.customerDraft, null); assert.equal(h.calls.length, 0);
  }
});

test("precise chronology, partial unanswered history and credentials fail safely", async () => {
  const owner = { id: "owner", senderUserId: "uno-1", sentAt: "2026-09-29T10:00:00.000000002Z", body: "Answered" };
  const h = harness({ rows: [owner, { ...messages[0], sentAt: "2026-09-29T10:00:00.000000001Z" }] });
  assert.equal((await h.service.create({ session, licenseId: "license-1", conversationId: "conversation-1", idempotencyKey: "precise" })).availability, "no_reply");
  const tied = harness({ rows: [owner, { ...messages[0], sentAt: owner.sentAt }] });
  await assert.rejects(tied.service.create({ session, licenseId: "license-1", conversationId: "conversation-1", idempotencyKey: "tie" }), /MESSAGE_ORDER_AMBIGUOUS/);
  const partial = harness(); partial.conversation.hasMore = true;
  await assert.rejects(partial.service.create({ session, licenseId: "license-1", conversationId: "conversation-1", idempotencyKey: "partial" }), /SUPPORT_WINDOW_INCOMPLETE/);
  const credential = harness({ rows: [{ ...messages[0], body: "Please send your private key" }, { ...messages[1], body: "How do I set up the app?" }] });
  assert.equal((await credential.service.create({ session, licenseId: "license-1", conversationId: "conversation-1", idempotencyKey: "secret" })).customerDraft, null);
  assert.equal(credential.calls.length, 0);
});

test("refresh, expiry and a reply during generation cannot yield a usable result", async () => {
  const h = harness();
  await assert.rejects(h.service.create({ session, licenseId: "license-1", conversationId: "conversation-1", idempotencyKey: "expired" }, { assertSession: () => { throw new Error("SESSION_CHANGED"); } }), /SESSION_CHANGED/);
  assert.equal(h.calls.length, 0);
  const changed = harness({ onPrepare: ({ conversation }) => conversation.messages.push({ id: "new-owner-reply", senderUserId: "uno-1", body: "Already answered", sentAt: "2026-09-29T12:00:00Z" }) });
  const result = await changed.service.create({ session, licenseId: "license-1", conversationId: "conversation-1", idempotencyKey: "stale" });
  assert.equal(result.customerDraft, null); assert.equal(result.reason, "SUPPORT_RUN_STALE_INPUT");
});

test("daily reservation limit is tenant-scoped and idempotent", async () => {
  const store = createInMemorySupportBrainStore();
  const value = { tenantId: "one", scopeId: "scope", idempotencyKey: "key", runId: "run-one", createdAt: "2026-10-02T10:00:00Z" };
  assert.equal(store.claimRun(value, { maxDailyRuns: 1 }).runId, "run-one");
  assert.equal(store.claimRun(value, { maxDailyRuns: 1 }).runId, "run-one");
  assert.throws(() => store.claimRun({ ...value, runId: "two", idempotencyKey: "second" }, { maxDailyRuns: 1 }), /SUPPORT_RUN_DAILY_LIMIT/);
  assert.equal(store.claimRun({ ...value, tenantId: "other", runId: "other" }, { maxDailyRuns: 1 }).runId, "other");
});

test("session daily limit can match a canonical plan allowance above the pilot daily cap", async () => {
  const h = harness({ maxDailyRunsForSession: () => 50, maxTenantRunsForSession: () => 100_000 });
  for (let index = 0; index < 50; index++) {
    const run = await h.service.create({ session, licenseId: "license-1", conversationId: "conversation-1", idempotencyKey: `starter-${index}` });
    assert.equal(run.availability, "generated");
  }
  assert.equal(h.calls.length, 50);
  await assert.rejects(h.service.create({ session, licenseId: "license-1", conversationId: "conversation-1", idempotencyKey: "starter-over-daily-cap" }), { code: "SUPPORT_RUN_DAILY_LIMIT" });
  assert.equal(h.calls.length, 50);
});

test("AI monthly cap is returned as a terminal run reason and a fresh key starts a new attempt", async () => {
  let preparations = 0;
  const store = createInMemorySupportBrainStore();
  const target = { licenseId: "license-1", conversationId: "conversation-1", leaseId: "lease-1", eligibility: { isEligible: true, uloUserId: "ulo-1" } };
  const service = createSupportRuns({
    store,
    brain: { async prepare() { preparations += 1; throw Object.assign(new Error("cap"), { code: "AI_RUN_MONTHLY_LIMIT_REACHED", status: 429 }); } },
    loadTarget: async () => target,
    loadConversation: async () => ({ conversation: { id: "conversation-1", licenseId: "license-1", leaseId: "lease-1", unoUserId: "uno-1", uloUserId: "ulo-1" }, messages, hasMore: false }),
    now: () => Date.parse("2026-09-29T11:00:00.000Z"),
    maxDailyRunsForSession: async () => 50,
    maxTenantRunsForSession: async () => 100_000,
  });
  const input = { session, licenseId: "license-1", conversationId: "conversation-1", idempotencyKey: "monthly-cap" };
  const denied = await service.create(input);
  assert.equal(denied.reason, "AI_RUN_MONTHLY_LIMIT_REACHED");
  assert.equal(denied.availability, "unavailable");
  assert.equal(denied.customerDraft, null);
  assert.equal((await service.create(input)).runId, denied.runId);
  const fresh = await service.create({ ...input, idempotencyKey: "monthly-cap-new-attempt" });
  assert.notEqual(fresh.runId, denied.runId);
  assert.equal(preparations, 2);
});

test("in-memory cumulative envelope cannot reset by changing day or raising a daily option", () => {
  const store = createInMemorySupportBrainStore();
  const run = index => ({ tenantId: "pilot", scopeId: "scope", idempotencyKey: `key-${index}`, runId: `run-${index}`, createdAt: `2026-10-${String(index + 1).padStart(2, "0")}T00:00:00Z` });
  for (let index = 0; index < 10; index++) store.claimRun(run(index));
  assert.equal(store.claimRun(run(0)).runId, "run-0");
  assert.throws(() => store.claimRun(run(10), { maxDailyRuns: 1000 }), { code: "SUPPORT_RUN_PILOT_LIMIT" });
});

test("the eleventh run is rejected before brain invocation, including model errors", async () => {
  const h = harness({ onPrepare() { throw new Error("Synthetic generation failure"); } });
  for (let index = 0; index < 10; index++) {
    const result = await h.service.create({ session, licenseId: "license-1", conversationId: "conversation-1", idempotencyKey: `run-${index}` });
    assert.equal(result.pilotBudget.reservationMicroUsd, 100000);
  }
  assert.equal(h.calls.length, 10);
  await assert.rejects(h.service.create({ session, licenseId: "license-1", conversationId: "conversation-1", idempotencyKey: "eleventh" }), { code: "SUPPORT_RUN_PILOT_LIMIT" });
  assert.equal(h.calls.length, 10);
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

test("eligibility withdrawal during generation discards the draft", async () => {
  const h = harness({ manualSendEnabled: true, onPrepare: ({ target }) => { target.eligibility.isEligible = false; target.eligibility.reason = "LEASE_RESTRICTED"; } });
  const result = await h.service.create({ session, licenseId: "license-1", conversationId: "conversation-1", idempotencyKey: "eligibility-changed" });
  assert.equal(result.customerDraft, null); assert.equal(result.deliveryPermission, "prohibited"); assert.equal(result.reason, "SUPPORT_RUN_STALE_INPUT");
});

test("reviewed delivery rechecks eligibility, opt-in, archive and blocks", async () => {
  for (const restrict of [h => h.target.eligibility.isEligible = false, h => h.conversation.myOptIn = false, h => h.conversation.theirOptIn = false, h => h.conversation.isArchived = true, h => h.conversation.conversation.uloBlockedAt = messages[0].sentAt]) {
    const h = harness({ manualSendEnabled: true });
    const run = await h.service.create({ session, licenseId: "license-1", conversationId: "conversation-1", idempotencyKey: "reviewed" });
    await h.service.feedback({ session, runId: run.runId, decision: "approved_unchanged", finalReply: run.customerDraft });
    assert.equal((await h.service.authorizeDelivery({ session, runId: run.runId, licenseId: "license-1", body: run.customerDraft })).runId, run.runId);
    restrict(h);
    await assert.rejects(h.service.authorizeDelivery({ session, runId: run.runId, licenseId: "license-1", body: run.customerDraft }), /SUPPORT_RUN_DELIVERY_INVALID/);
    assert.equal((await h.store.getRun("ccv", run.runId)).verifiedSentAt, null);
  }
});

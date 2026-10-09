import test from "node:test";
import assert from "node:assert/strict";
import { supportContextWindow, selectSupportWindow } from "./support-context-window.mjs";
import { createSupportBrain, createInMemorySupportBrainStore, buildSupportThreadContext } from "./support-brain.mjs";
import { createSupportRuns } from "./support-runs.mjs";

const now = Date.parse("2026-10-02T12:00:00Z");
const row = (id, time, body = "My app is on Wi-Fi.", isMine = false) => ({ id, body, sentAt: new Date(time).toISOString(), isMine });

test("flagged acknowledgment-only replies to owner guidance need no model or customer draft", async () => {
  let calls = 0, reads = 0;
  const session = { tenantId: "tenant-one", subjectId: "uno-one" };
  const target = { licenseId: "license-one", conversationId: "conversation-one", leaseId: "lease-one", status: { flagged: true }, eligibility: { isEligible: true, uloUserId: "ulo-one" } };
  const messages = [{ ...row("guide", now - 180000, "Follow the current app setup guide.", true), senderUserId: "uno-one" }, { ...row("ack-one", now - 120000, "Okay Sir, noted"), senderUserId: "ulo-one" }, { ...row("ack-two", now - 60000, "Okay Noted Sir"), senderUserId: "ulo-one" }];
  const service = createSupportRuns({ store: createInMemorySupportBrainStore(), now: () => now, contextHours:72, brain: { prepare: async () => { calls++; } }, loadTarget: async () => target, loadConversation: async () => { reads++; return { conversation: { id: "conversation-one", licenseId: "license-one", leaseId: "lease-one", unoUserId: "uno-one", uloUserId: "ulo-one" }, messages, hasMore: false }; } });
  const input = { session, licenseId: "license-one", conversationId: "conversation-one", idempotencyKey: "ack-only" };
  const run = await service.create(input);
  assert.equal(run.availability, "no_reply"); assert.equal(run.reason, "NO_REPLY_NEEDED"); assert.equal(run.customerDraft, null); assert.equal(run.deliveryPermission, "prohibited");
  assert.deepEqual(run.reviewReasons, ["provider_flag"]); assert.equal(calls, 0); assert.ok(reads >= 2);
  assert.equal((await service.create(input)).runId, run.runId); assert.equal(calls, 0);
});

test("acknowledgments cannot consume a new question, diagnostic facts, typo or restricted thread", async () => {
  const session = { tenantId: "tenant-one", subjectId: "uno-one" };
  for (const [body, owner, restricted] of [["Okay, why is my node offline?", true, false], ["Okay. Tecno Pop 20, Android 15", true, false], ["Okay Sir, notdf", true, false], ["Okay noted sir", false, false], ["Okay noted sir", true, true]]) {
    let calls = 0;
    const target = { licenseId: "license-one", conversationId: "conversation-one", leaseId: "lease-one", eligibility: { isEligible: true, uloUserId: "ulo-one" } };
    const messages = [...owner ? [{ ...row("guide", now - 180000, "Follow the app setup guide.", true), senderUserId: "uno-one" }] : [], { ...row("latest", now - 60000, body), senderUserId: "ulo-one" }];
    const service = createSupportRuns({ store: createInMemorySupportBrainStore(), now: () => now, contextHours:72, brain: { prepare: async () => { calls++; return { draft: null, errorCode: "MODEL_UNGROUNDED_CLAIM" }; } }, loadTarget: async () => target, loadConversation: async () => ({ conversation: { id: "conversation-one", licenseId: "license-one", leaseId: "lease-one", unoUserId: "uno-one", uloUserId: "ulo-one" }, messages, hasMore: false, theirOptIn: !restricted }) });
    const run = await service.create({ session, licenseId: "license-one", conversationId: "conversation-one", idempotencyKey: "ack-mixed" });
    assert.equal(run.availability, "unavailable", body); assert.equal(run.deliveryPermission, "prohibited");
    assert.equal(run.reason, restricted ? "CONVERSATION_RESTRICTED" : "MODEL_UNGROUNDED_CLAIM"); assert.equal(calls, restricted ? 0 : 1);
  }
});

test("acknowledgment short-circuit retains current-message, restriction, ownership and session rechecks", async () => {
  const session = { tenantId: "tenant-one", subjectId: "uno-one" };
  for (const change of ["new-message", "restricted", "foreign-owner", "expired-session", "mixed-cluster"]) {
    let calls = 0, reads = 0;
    const target = { licenseId: "license-one", conversationId: "conversation-one", leaseId: "lease-one", eligibility: { isEligible: true, uloUserId: "ulo-one" } };
    const record = { conversation: { id: "conversation-one", licenseId: "license-one", leaseId: "lease-one", unoUserId: "uno-one", uloUserId: "ulo-one" }, messages: [{ ...row("guide", now - 180000, "Follow the app guide.", true), senderUserId: "uno-one" }, ...change === "mixed-cluster" ? [{ ...row("question", now - 120000, "Why is the app offline?"), senderUserId: "ulo-one" }] : [], { ...row("ack", now - 60000, "Got it, will do. Thanks! 👍"), senderUserId: "ulo-one" }], hasMore: false };
    const service = createSupportRuns({ store: createInMemorySupportBrainStore(), now: () => now, contextHours:72, brain: { prepare: async () => { calls++; return { draft: "Please describe the app status.", replyNeeded: true }; } }, loadTarget: async () => target, loadConversation: async () => {
      reads++;
      if (reads === 2) {
        if (change === "new-message") record.messages.push({ ...row("new", now, "It is still offline."), senderUserId: "ulo-one" });
        if (change === "restricted") record.theirOptIn = false;
        if (change === "foreign-owner") record.conversation.unoUserId = "foreign-uno";
      }
      return record;
    } });
    const runInput = { session, licenseId: "license-one", conversationId: "conversation-one", idempotencyKey: `ack-${change}` };
    const creating = service.create(runInput, { assertSession: () => { if (change === "expired-session" && reads >= 2) throw Object.assign(new Error("SESSION_EXPIRED"), { code: "SESSION_EXPIRED", status: 401 }); } });
    if (["foreign-owner", "expired-session"].includes(change)) {
      await assert.rejects(creating, { code: change === "foreign-owner" ? "SUPPORT_RUN_BINDING_INVALID" : "SESSION_EXPIRED" });
    } else {
      const run = await creating;
      if (change === "mixed-cluster") assert.equal(run.availability, "generated");
      else { assert.equal(run.availability, "unavailable"); assert.equal(run.reason, "SUPPORT_RUN_STALE_INPUT"); assert.equal(run.customerDraft, null); assert.equal(run.deliveryPermission, "prohibited"); }
    }
    assert.equal(calls, change === "mixed-cluster" ? 1 : 0, change);
  }
});

test("72h window includes the cutoff and all messages after it, excludes older and future context", () => {
  const window = supportContextWindow(now,72);
  const start = Date.parse(window.startAt);
  assert.deepEqual(selectSupportWindow([row("before", start - 1), row("cutoff", start), row("latest", now)], { window }).messages.map(item => item.id), ["cutoff", "latest"]);
  assert.throws(() => selectSupportWindow([row("future", now + 1)], { window }), /SUPPORT_MESSAGE_FUTURE/);
  assert.throws(() => selectSupportWindow([], { window: { ...window, hours: 16 } }), /SUPPORT_WINDOW_INVALID/);
});

test("30 messages within 72h reach the model, including device facts beyond the former 16-message tail", async () => {
  let packet;
  const store = createInMemorySupportBrainStore();
  store.upsertContext(buildSupportThreadContext({ tenantId: "tenant-one", threadId: "thread-one", conversationId: "conversation-one", licenseId: "license-one", participantIdentity: "participant-one", now, messages: [row("older", now - 73 * 3600000, "I promise an old unsupported reward action.", true)] }));
  const messages = Array.from({ length: 30 }, (_, index) => row(`provider-${index}`, now - (30 - index) * 60000, index === 0 ? "Tecno Pop 20, Android 15; one device." : "The app is still open on Wi-Fi."));
  messages.unshift(row("outside-window", now - 73 * 3600000, "Older account commitment that must stay out.", true));
  const brain = createSupportBrain({ now: () => now, store, groundedModelContext: true, exampleRetrievalEnabled: false, draftProvider: { provider: "synthetic", generate: async input => { packet = input; return { draft: "Thanks for the details." }; } } });
  await brain.prepare({ historyWindow:supportContextWindow(now,72), tenantId: "tenant-one", threadId: "thread-one", licenseId: "license-one", conversationId: "conversation-one", participantIdentity: "participant-one", messages });
  assert.equal(packet.transcript.length, 30);
  assert.match(packet.transcript[0].body, /Tecno Pop 20, Android 15/);
  assert.equal(packet.historyWindow.hours, 72);
  assert.doesNotMatch(JSON.stringify(packet), /old unsupported|Older account commitment/);
});

test("a provider-bounded read ending inside 72h holds even if it includes an operator response", () => {
  const window = supportContextWindow(now,72);
  const messages = [row("owner", now - 3600000, "Which model?", true), row("ulo", now - 60000)];
  assert.throws(() => selectSupportWindow(messages, { window, hasMore: true }), /SUPPORT_WINDOW_INCOMPLETE/);
  assert.throws(() => selectSupportWindow(messages, { window, hasMore: null }), /SUPPORT_WINDOW_INCOMPLETE/);
  assert.equal(selectSupportWindow([row("older", now - 73 * 3600000), ...messages], { window, hasMore: true }).messages.length, 2);
});

test("unknown provider completeness cannot silently become a complete 72h run", async () => {
  let called = false;
  const session = { tenantId: "tenant-one", subjectId: "uno-one" };
  const target = { licenseId: "license-one", conversationId: "conversation-one", leaseId: "lease-one", eligibility: { isEligible: true, uloUserId: "ulo-one" } };
  const service = createSupportRuns({ store: createInMemorySupportBrainStore(), now: () => now, contextHours:72, brain: { prepare: async () => { called = true; } }, loadTarget: async () => target, loadConversation: async () => ({ conversation: { id: "conversation-one", licenseId: "license-one", leaseId: "lease-one", unoUserId: "uno-one", uloUserId: "ulo-one" }, messages: [{ ...row("latest", now), senderUserId: "ulo-one" }] }) });
  await assert.rejects(service.create({ session, licenseId: "license-one", conversationId: "conversation-one", idempotencyKey: "window-unknown" }), { code: "SUPPORT_WINDOW_INCOMPLETE" });
  assert.equal(called, false);
});

test("an older unanswered message is truthfully outside the reply window and never invokes a provider", async () => {
  let called = false;
  const session = { tenantId: "tenant-one", subjectId: "uno-one" };
  const target = { licenseId: "license-one", conversationId: "conversation-one", leaseId: "lease-one", eligibility: { isEligible: true, uloUserId: "ulo-one" } };
  const service = createSupportRuns({ store: createInMemorySupportBrainStore(), now: () => now, contextHours:72, brain: { prepare: async () => { called = true; } }, loadTarget: async () => target, loadConversation: async () => ({ conversation: { id: "conversation-one", licenseId: "license-one", leaseId: "lease-one", unoUserId: "uno-one", uloUserId: "ulo-one" }, messages: [{ ...row("older", now - 73 * 3600000), senderUserId: "ulo-one" }] }) });
  const run = await service.create({ session, licenseId: "license-one", conversationId: "conversation-one", idempotencyKey: "window-old" });
  assert.equal(run.availability, "no_reply"); assert.equal(run.reason, "NO_UNANSWERED_MESSAGE_IN_WINDOW"); assert.equal(called, false);
  assert.equal(run.latestMessageId, "older"); assert.equal(run.deliveryPermission, "prohibited");
});

test("oversized 72h context fails before persistence or model transmission, rather than taking a silent tail", async () => {
  let transmitted = false;
  const store = createInMemorySupportBrainStore();
  const brain = createSupportBrain({ now: () => now, store, groundedModelContext: true, draftProvider: { provider: "synthetic", generate: async () => { transmitted = true; } } });
  await assert.rejects(brain.prepare({ tenantId: "tenant-one", threadId: "thread-one", messages: Array.from({ length: 14 }, (_, index) => row(`long-${index}`, now - (14 - index) * 60000, "x".repeat(5000))) }), { code: "SUPPORT_CONTEXT_TOO_LARGE" });
  assert.equal(transmitted, false); assert.equal(store.contexts.size, 0);
  await assert.rejects(brain.prepare({ tenantId: "tenant-one", threadId: "thread-one", messages: [row("single-long", now, "x".repeat(5001))] }), { code: "SUPPORT_CONTEXT_TOO_LARGE" });
  assert.equal(transmitted, false); assert.equal(store.contexts.size, 0);
});

test('72h rejects missing or invalid timestamps instead of silently excluding rows',()=>{
 const window=supportContextWindow(now,72);
 for(const sentAt of [undefined,null,'invalid'])assert.throws(()=>selectSupportWindow([{id:'bad',sentAt}],{window}),/MESSAGING_MESSAGE_TIME_INVALID/);
});

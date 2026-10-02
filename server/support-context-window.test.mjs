import test from "node:test";
import assert from "node:assert/strict";
import { supportContextWindow, selectSupportWindow } from "./support-context-window.mjs";
import { createSupportBrain, createInMemorySupportBrainStore, buildSupportThreadContext } from "./support-brain.mjs";
import { createSupportRuns } from "./support-runs.mjs";

const now = Date.parse("2026-10-02T12:00:00Z");
const row = (id, time, body = "My app is on Wi-Fi.", isMine = false) => ({ id, body, sentAt: new Date(time).toISOString(), isMine });

test("48h window includes the cutoff and all messages after it, excludes older and future context", () => {
  const window = supportContextWindow(now);
  const start = Date.parse(window.startAt);
  assert.deepEqual(selectSupportWindow([row("before", start - 1), row("cutoff", start), row("latest", now)], { window }).messages.map(item => item.id), ["cutoff", "latest"]);
  assert.throws(() => selectSupportWindow([row("future", now + 1)], { window }), /SUPPORT_MESSAGE_FUTURE/);
  assert.throws(() => selectSupportWindow([], { window: { ...window, hours: 16 } }), /SUPPORT_WINDOW_INVALID/);
});

test("30 messages within 48h reach the model, including device facts beyond the former 16-message tail", async () => {
  let packet;
  const store = createInMemorySupportBrainStore();
  store.upsertContext(buildSupportThreadContext({ tenantId: "tenant-one", threadId: "thread-one", conversationId: "conversation-one", licenseId: "license-one", participantIdentity: "participant-one", now, messages: [row("older", now - 72 * 3600000, "I promise an old unsupported reward action.", true)] }));
  const messages = Array.from({ length: 30 }, (_, index) => row(`provider-${index}`, now - (30 - index) * 60000, index === 0 ? "Tecno Pop 20, Android 15; one device." : "The app is still open on Wi-Fi."));
  messages.unshift(row("outside-window", now - 72 * 3600000, "Older account commitment that must stay out.", true));
  const brain = createSupportBrain({ now: () => now, store, groundedModelContext: true, exampleRetrievalEnabled: false, draftProvider: { provider: "synthetic", generate: async input => { packet = input; return { draft: "Thanks for the details." }; } } });
  await brain.prepare({ tenantId: "tenant-one", threadId: "thread-one", licenseId: "license-one", conversationId: "conversation-one", participantIdentity: "participant-one", messages });
  assert.equal(packet.transcript.length, 30);
  assert.match(packet.transcript[0].body, /Tecno Pop 20, Android 15/);
  assert.equal(packet.historyWindow.hours, 48);
  assert.doesNotMatch(JSON.stringify(packet), /old unsupported|Older account commitment/);
});

test("a provider-bounded read ending inside 48h holds even if it includes an operator response", () => {
  const window = supportContextWindow(now);
  const messages = [row("owner", now - 3600000, "Which model?", true), row("ulo", now - 60000)];
  assert.throws(() => selectSupportWindow(messages, { window, hasMore: true }), /SUPPORT_WINDOW_INCOMPLETE/);
  assert.throws(() => selectSupportWindow(messages, { window, hasMore: null }), /SUPPORT_WINDOW_INCOMPLETE/);
  assert.equal(selectSupportWindow([row("older", now - 49 * 3600000), ...messages], { window, hasMore: true }).messages.length, 2);
});

test("unknown provider completeness cannot silently become a complete 48h run", async () => {
  let called = false;
  const session = { tenantId: "tenant-one", subjectId: "uno-one" };
  const target = { licenseId: "license-one", conversationId: "conversation-one", leaseId: "lease-one", eligibility: { isEligible: true, uloUserId: "ulo-one" } };
  const service = createSupportRuns({ store: createInMemorySupportBrainStore(), now: () => now, brain: { prepare: async () => { called = true; } }, loadTarget: async () => target, loadConversation: async () => ({ conversation: { id: "conversation-one", licenseId: "license-one", leaseId: "lease-one", unoUserId: "uno-one", uloUserId: "ulo-one" }, messages: [{ ...row("latest", now), senderUserId: "ulo-one" }] }) });
  await assert.rejects(service.create({ session, licenseId: "license-one", conversationId: "conversation-one", idempotencyKey: "window-unknown" }), { code: "SUPPORT_WINDOW_INCOMPLETE" });
  assert.equal(called, false);
});

test("an older unanswered message is truthfully outside the reply window and never invokes a provider", async () => {
  let called = false;
  const session = { tenantId: "tenant-one", subjectId: "uno-one" };
  const target = { licenseId: "license-one", conversationId: "conversation-one", leaseId: "lease-one", eligibility: { isEligible: true, uloUserId: "ulo-one" } };
  const service = createSupportRuns({ store: createInMemorySupportBrainStore(), now: () => now, brain: { prepare: async () => { called = true; } }, loadTarget: async () => target, loadConversation: async () => ({ conversation: { id: "conversation-one", licenseId: "license-one", leaseId: "lease-one", unoUserId: "uno-one", uloUserId: "ulo-one" }, messages: [{ ...row("older", now - 49 * 3600000), senderUserId: "ulo-one" }] }) });
  const run = await service.create({ session, licenseId: "license-one", conversationId: "conversation-one", idempotencyKey: "window-old" });
  assert.equal(run.availability, "no_reply"); assert.equal(run.reason, "NO_UNANSWERED_MESSAGE_IN_WINDOW"); assert.equal(called, false);
  assert.equal(run.latestMessageId, "older"); assert.equal(run.deliveryPermission, "prohibited");
});

test("oversized 48h context fails before persistence or model transmission, rather than taking a silent tail", async () => {
  let transmitted = false;
  const store = createInMemorySupportBrainStore();
  const brain = createSupportBrain({ now: () => now, store, groundedModelContext: true, draftProvider: { provider: "synthetic", generate: async () => { transmitted = true; } } });
  await assert.rejects(brain.prepare({ tenantId: "tenant-one", threadId: "thread-one", messages: Array.from({ length: 14 }, (_, index) => row(`long-${index}`, now - (14 - index) * 60000, "x".repeat(5000))) }), { code: "SUPPORT_CONTEXT_TOO_LARGE" });
  assert.equal(transmitted, false); assert.equal(store.contexts.size, 0);
  await assert.rejects(brain.prepare({ tenantId: "tenant-one", threadId: "thread-one", messages: [row("single-long", now, "x".repeat(5001))] }), { code: "SUPPORT_CONTEXT_TOO_LARGE" });
  assert.equal(transmitted, false); assert.equal(store.contexts.size, 0);
});

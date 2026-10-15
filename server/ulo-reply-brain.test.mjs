import assert from "node:assert/strict";
import test from "node:test";
import { createUloReplyDraftPreparer, extractUloReplyDraftBody } from "./ulo-reply-brain.mjs";
import { createInMemorySupportBrainStore } from "./support-brain.mjs";
import { uloReplySupportPolicyPack, uloReplySupportSkillChunkCount } from "./ulo-reply-policy.mjs";
import { polishUloReplyDraft } from "./ulo-reply-style.mjs";

const TENANT = "acct_" + "b".repeat(32);
const SESSION = { tenantId: TENANT, subjectId: "op-1" };
const NOW = Date.parse("2026-10-15T14:00:00.000Z");

function supportBrainThreadInput(_session, _target, conversation) {
  const messages = Array.isArray(conversation?.messages) ? conversation.messages : [];
  return {
    tenantId: TENANT,
    threadId: "conv-fixture",
    conversationId: "conv-fixture",
    licenseId: "lic-1",
    messages: messages.map((message, index) => ({
      id: message.id ?? `m${index + 1}`,
      body: message.body,
      sentAt: message.sentAt ?? new Date(NOW).toISOString(),
      senderUserId: message.senderUserId ?? "ulo-1",
      isMine: false,
    })),
    evidence: { accountState: "messaging_eligible" },
  };
}

function mockModelProvider(draftText) {
  return {
    provider: "openai-responses",
    modelVersion: "gpt-6-luna-mock",
    async generate() {
      return {
        draft: draftText,
        summary: "fixture summary",
        confidence: "high",
        replyNeeded: true,
      };
    },
  };
}

const FIXTURE_CONVERSATION = (body) => ({
  messages: [{ id: "m1", body, senderUserId: "ulo-1" }],
});

test("policy pack loads CCV policies and chunked runtime skill", () => {
  assert.ok(uloReplySupportSkillChunkCount() >= 2);
  const pack = uloReplySupportPolicyPack();
  assert.ok(pack.some(p => p.policyId === "ulo-reply-style-guide"));
  assert.ok(pack.some(p => p.policyId === "ccv-runtime-skill-1"));
  assert.ok(pack.some(p => p.policyId === "ccv-roles"));
});

test("fixture draft: uptime shows 0%", async () => {
  const store = createInMemorySupportBrainStore();
  const prepare = createUloReplyDraftPreparer({
    store,
    supportBrainThreadInput,
    now: () => NOW + 60_000,
    draftProviderOverride: mockModelProvider(
      "Hey, I hear you — that 0% uptime line is frustrating when you have been keeping the app open. Keep it running in the background, check battery settings, and confirm the license is still bound. I cannot promise a fix timeline.",
    ),
  });
  const result = await prepare({
    session: SESSION,
    target: { licenseId: "lic-1", leaseId: "lease-1", conversationId: "conv-fixture" },
    conversation: FIXTURE_CONVERSATION("My uptime still shows 0% but the app is open all day."),
    threadId: "conv-fixture",
  });
  const body = extractUloReplyDraftBody(result);
  assert.ok(body);
  assert.ok(!body.includes("\u2014"));
  assert.match(body, /uptime|background|battery/i);
});

test("fixture draft: slow earnings", async () => {
  const store = createInMemorySupportBrainStore();
  const prepare = createUloReplyDraftPreparer({
    store,
    supportBrainThreadInput,
    now: () => NOW + 60_000,
    draftProviderOverride: mockModelProvider(
      "Thanks for checking in — slow weeks happen when demand is light. Rewards vary with uptime, tasks, and location, so there is no fixed daily amount. Keep stable internet, leave the app running, and tell me which day looked off if you want to narrow it down.",
    ),
  });
  const result = await prepare({
    session: SESSION,
    target: { licenseId: "lic-1", leaseId: "lease-1" },
    conversation: FIXTURE_CONVERSATION("Earnings feel really slow this week. Is something wrong?"),
    threadId: "conv-fixture",
  });
  const body = extractUloReplyDraftBody(result);
  assert.ok(body);
  assert.match(body, /reward|demand|uptime/i);
  assert.ok(!body.includes("\u2014"));
});

test("fixture draft: greeting", async () => {
  const store = createInMemorySupportBrainStore();
  const prepare = createUloReplyDraftPreparer({
    store,
    supportBrainThreadInput,
    now: () => NOW + 60_000,
    draftProviderOverride: mockModelProvider("Hi! Good to hear from you — what can I help you with today?"),
  });
  const result = await prepare({
    session: SESSION,
    target: { licenseId: "lic-1", leaseId: "lease-1" },
    conversation: FIXTURE_CONVERSATION("Hi there, can you help me with a quick question?"),
    threadId: "conv-fixture",
  });
  const body = extractUloReplyDraftBody(result);
  assert.ok(body);
  assert.match(body, /help/i);
  assert.ok(!body.includes("\u2014"));
});

test("polish strips dashes from raw model output", () => {
  const raw = "Sure thing — we will take a look.";
  assert.equal(polishUloReplyDraft(raw).includes("\u2014"), false);
});

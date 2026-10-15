import assert from "node:assert/strict";
import test from "node:test";
import { createUloReplyDraftPreparer, extractUloReplyDraftBody } from "./ulo-reply-brain.mjs";
import { createInMemorySupportBrainStore } from "./support-brain.mjs";
import { uloReplySupportPolicyPack, uloReplySupportSkillChunkCount } from "./ulo-reply-policy.mjs";
import { lintUloReplyDraft, polishUloReplyDraft } from "./ulo-reply-style.mjs";
import { uloReplyMetricsOperatorGuidance } from "./ulo-reply-license-metrics.mjs";

const TENANT = "acct_" + "b".repeat(32);
const SESSION = { tenantId: TENANT, subjectId: "op-1" };
const NOW = Date.parse("2026-10-15T14:00:00.000Z");

function supportBrainThreadInput(_session, _target, conversation, { evidence = null } = {}) {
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
    evidence: evidence ?? { accountState: "messaging_eligible" },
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
      "Hey, that's frustrating when the app looks open but uptime still shows 0%. Keep it running in the background, turn off battery optimization, and double-check the license is bound on this phone. I can walk you through those steps if you want!",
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
  assert.equal(lintUloReplyDraft(body).ok, true);
});

test("fixture draft: slow earnings", async () => {
  const store = createInMemorySupportBrainStore();
  const prepare = createUloReplyDraftPreparer({
    store,
    supportBrainThreadInput,
    now: () => NOW + 60_000,
    loadLicenseMetrics: async () => ({
      licenseId: "lic-1",
      readAt: new Date(NOW).toISOString(),
      uptime7d: 0.35,
      ups7dMicros: 900_000,
    }),
    draftProviderOverride: mockModelProvider(
      "Hey! I noticed you've been averaging about 35% uptime this past week, and uptime's one of the biggest drivers of rewards. Try keeping the app open in the background on stable Wi-Fi. Want me to help with battery saver settings?",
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
  assert.match(body, /35%|uptime|rewards/i);
  assert.ok(!body.includes("\u2014"));
  assert.equal(lintUloReplyDraft(body).ok, true);
  assert.match(uloReplyMetricsOperatorGuidance({ licenseId: "lic-1", readAt: "t", uptime7d: 0.35 }), /Never quote 30-day/);
});

test("fixture draft: greeting", async () => {
  const store = createInMemorySupportBrainStore();
  const prepare = createUloReplyDraftPreparer({
    store,
    supportBrainThreadInput,
    now: () => NOW + 60_000,
    draftProviderOverride: mockModelProvider("Hi! Good to hear from you. What can I help you with today?"),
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

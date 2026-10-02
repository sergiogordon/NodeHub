import test from "node:test";
import assert from "node:assert/strict";
import { createOpenAIResponsesProvider } from "./openai-responses.mjs";
import { CCV_SUPPORT_RUNTIME_SKILL } from "../support-knowledge.mjs";

const request = {
  latestMessage: { body: "Why are rewards low?", sentAt: "2026-09-29T10:00:00.000Z" },
  transcript: [{ role: "ulo", body: "Why are rewards low?" }],
  policies: [{ policyId: "low-rewards", version: "ccv-2026-09-29", content: "No guaranteed rewards." }],
  evidence: [], examples: [], context: {}, classification: { intent: "rewards" },
};

test("Luna request is stateless, strict, bounded, and does not grant tools", async () => {
  let sent;
  const provider = createOpenAIResponsesProvider({ apiKey: "test-key", fetchImpl: async (_url, options) => {
    assert.equal(options.redirect, "error");
    sent = JSON.parse(options.body);
    return { ok: true, json: async () => ({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify({
      replyNeeded: true, intent: "low_rewards", issueSummary: "Low rewards", customerDraft: "I hear you.\n\nRegards, Serg",
      escalationRecommended: false, escalationReason: null, missingFacts: [], usedPolicyIds: ["low-rewards"], claimSupport: [],
      toneCheck: { enthusiastic: true, sympathetic: true, naturalSpokenEnglish: true, personableCare: true, revised: false },
    }) }] }] }) };
  } });
  const result = await provider.generate(request);
  assert.equal(sent.model, "gpt-6-luna");
  assert.equal(sent.store, false);
  assert.equal(sent.text.format.strict, true);
  assert.equal(sent.tools, undefined);
  assert.equal(result.draft, "I hear you.\n\nRegards, Serg");
  assert.deepEqual(result.citedPolicyIds, ["low-rewards"]);
});

test("refusals and invented source IDs remain unavailable", async () => {
  const refusal = createOpenAIResponsesProvider({ apiKey: "test-key", fetchImpl: async () => ({ ok: true, json: async () => ({ status: "completed", output: [{ type: "message", content: [{ type: "refusal", refusal: "No" }] }] }) }) });
  assert.equal((await refusal.generate(request)).draft, null);
  const invented = createOpenAIResponsesProvider({ apiKey: "test-key", fetchImpl: async () => ({ ok: true, json: async () => ({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify({ replyNeeded: true, intent: "low_rewards", issueSummary: "Low rewards", customerDraft: "A response", escalationRecommended: false, escalationReason: null, missingFacts: [], usedPolicyIds: ["made-up"], claimSupport: [] }) }] }] }) }) });
  assert.equal((await invented.generate(request)).draft, null);
});

const tone = { enthusiastic: true, sympathetic: true, naturalSpokenEnglish: true, personableCare: true, revised: false };
const output = { replyNeeded: true, intent: "uptime", issueSummary: "Reporting problem", customerDraft: "I understand why this is frustrating. Thanks for the update.\n\nRegards, Serg", escalationRecommended: false, escalationReason: null, missingFacts: [], usedPolicyIds: [], claimSupport: [], toneCheck: tone };
const response = value => ({ ok: true, json: async () => ({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(value) }] }] }) });

test("hardware model acknowledgments are safe while internal AI details remain blocked", async () => {
  for (const [draft, allowed] of [["Thanks for sharing the model and Android version. One license is used per device.", true], ["Your phone model is Tecno Pop 20.", true], ["Our AI model generated this.", false], ["Our model version is gpt-6-luna.", false], ["The system prompt requires this.", false]]) {
    const provider = createOpenAIResponsesProvider({ apiKey: "test-key", fetchImpl: async () => response({ ...output, customerDraft: draft }) });
    assert.equal(Boolean((await provider.generate(request)).draft), allowed, draft);
  }
});

test("a separate tone revision checks care without forced cheerfulness or promises", async () => {
  const calls = [];
  const provider = createOpenAIResponsesProvider({ apiKey: "test-key", fetchImpl: async (_url, options) => {
    calls.push(JSON.parse(options.body));
    return response(calls.length === 1 ? { ...output, customerDraft: "Check the app.", toneCheck: { ...tone, sympathetic: false } } : { ...output, toneCheck: { ...tone, revised: true } });
  } });
  const result = await provider.generate({ ...request, latestMessage: { body: "I'm frustrated; I already restarted the router." } });
  assert.equal(calls.length, 2);
  assert.equal(JSON.parse(calls[0].input).phase, "draft"); assert.equal(JSON.parse(calls[1].input).phase, "tone_review");
  assert.equal(JSON.parse(calls[1].input).initialDraft.customerDraft, "Check the app.");
  assert.match(calls[1].instructions, /Do not force cheerful language/); assert.match(calls[1].instructions, /## ScoutQuest/);
  assert.equal(result.toneCheck.revised, true); assert.doesNotMatch(result.draft, /Congrats|guarantee|will be fixed/);
});

test("failed tone, malformed drafts, guarantees, timeout and missing key fail honestly", async () => {
  for (const value of [{ ...output, toneCheck: { ...tone, sympathetic: false } }, { ...output, customerDraft: "x".repeat(5001) }, { ...output, customerDraft: "We guarantee your rewards." }, { ...output, missingFacts: [4] }, { ...output, claimSupport: [{ claim: "checked", sourceIds: ["invented"] }] }]) {
    const provider = createOpenAIResponsesProvider({ apiKey: "test-key", fetchImpl: async () => response(value) });
    assert.equal((await provider.generate(request)).draft, null);
  }
  let calls = 0;
  const timeout = createOpenAIResponsesProvider({ apiKey: "test-key", timeoutMs: 5, fetchImpl: async (_url, options) => { calls++; await new Promise((_, reject) => options.signal.addEventListener("abort", () => reject(Object.assign(new Error("timeout"), { name: "AbortError" })))); } });
  assert.equal((await timeout.generate(request)).errorCode, "MODEL_TIMEOUT"); assert.equal(calls, 1);
  assert.throws(() => createOpenAIResponsesProvider(), /SUPPORT_MODEL_KEY_REQUIRED/);
  assert.throws(() => createOpenAIResponsesProvider({ apiKey: "test-key", model: "Luna" }), /SUPPORT_MODEL_CONFIG_INVALID/);
});

test("tone review input stays bounded when the first draft approaches the context limit", async () => {
  let calls = 0;
  const provider = createOpenAIResponsesProvider({ apiKey: "test-key", fetchImpl: async () => { calls++; return response({ ...output, customerDraft: "Thanks for the update. ".repeat(180) }); } });
  const base = { ...request, extra: "" };
  base.extra = "x".repeat(64000 - CCV_SUPPORT_RUNTIME_SKILL.length - JSON.stringify({ ...base, phase: "draft", initialDraft: null }).length - 100);
  const result = await provider.generate(base);
  assert.equal(calls, 1); assert.equal(result.draft, null); assert.equal(result.errorCode, "MODEL_INPUT_TOO_LARGE");
});

import test from "node:test";
import assert from "node:assert/strict";
import { createOpenAIResponsesProvider } from "./openai-responses.mjs";

const request = {
  latestMessage: { body: "Why are rewards low?", sentAt: "2026-09-29T10:00:00.000Z" },
  transcript: [{ role: "ulo", body: "Why are rewards low?" }],
  policies: [{ policyId: "low-rewards", version: "ccv-2026-09-29", content: "No guaranteed rewards." }],
  evidence: [], examples: [], context: {}, classification: { intent: "rewards" },
};

test("Luna request is stateless, strict, bounded, and does not grant tools", async () => {
  let sent;
  const provider = createOpenAIResponsesProvider({ apiKey: "test-key", fetchImpl: async (_url, options) => {
    sent = JSON.parse(options.body);
    return { ok: true, json: async () => ({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify({
      replyNeeded: true, intent: "low_rewards", issueSummary: "Low rewards", customerDraft: "I hear you.\n\nRegards, Serg",
      escalationRecommended: false, escalationReason: null, missingFacts: [], usedPolicyIds: ["low-rewards"], claimSupport: [],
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

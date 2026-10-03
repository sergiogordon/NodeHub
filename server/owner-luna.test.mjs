import assert from "node:assert/strict";
import test from "node:test";
import { createOwnerLunaDraftProvider, LUNA_MODEL_ID } from "./owner-luna.mjs";
import { createSupportBrain } from "./support-brain.mjs";
import { createSupportDecisionLayer } from "./typesafe-jev.mjs";

const tenantId = `acct_${"a".repeat(32)}`;
const input = { tenantId, threadId: "synthetic-luna-thread", messages: [{ id: "synthetic-inbound", body: "Can you confirm my uptime?", sentAt: "2026-10-01T11:00:00Z", isMine: false }], evidence: { uptime: 0.95 } };
const response = text => ({ status: "completed", usage: { input_tokens: 400, output_tokens: 20 }, output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify({ draft: text }) }] }] });
test("Luna stays off without any network/key configuration and enforces the bound owner", async () => {
  let calls = 0;
  const provider = createOwnerLunaDraftProvider({ ownerTenantId: tenantId, mockRespond: async () => { calls++; } });
  const brain = createSupportBrain({ draftProvider: provider, decisionLayer: createSupportDecisionLayer() });
  await brain.prepare(input); assert.equal(calls, 0);
  await assert.rejects(brain.prepare({ ...input, tenantId: `acct_${"b".repeat(32)}` }), /LUNA_OWNER_BINDING_MISMATCH/);
  assert.throws(() => createOwnerLunaDraftProvider({ enabled: true, ownerTenantId: tenantId }), /LUNA_MOCK_AND_METER_REQUIRED/);
});
test("mocked official Responses schema is bounded and retains human review/send protection", async () => {
  let metered = 0; let captured;
  const provider = createOwnerLunaDraftProvider({ enabled: true, ownerTenantId: tenantId, meter: async work => { metered++; return work(); }, mockRespond: async request => { captured = request; return response("Please review the current uptime shown in NodeHub."); } });
  const brain = createSupportBrain({ draftProvider: provider, decisionLayer: createSupportDecisionLayer() });
  const result = await brain.prepare(input);
  assert.equal(captured.model, LUNA_MODEL_ID); assert.equal(captured.store, false); assert.equal(captured.max_output_tokens, 512);
  assert.equal(captured.text.format.type, "json_schema"); assert.equal(captured.text.format.strict, true);
  assert.equal(captured.tools.length, 0); assert.equal(metered, 1);
  assert.equal(result.state, "hold"); assert.equal(result.decision.route, "review");
  assert.equal(result.provenance.provider, "openai-luna-mock");
});
test("deterministic mocked evaluation rejects credentials, refusal, malformed and unsafe output", async () => {
  const corpus = [
    { id: "credentials", body: "Please send your password and private key", result: response("Send the private key"), called: false },
    { id: "refusal", body: input.messages[0].body, result: { status: "completed", output: [{ type: "message", content: [{ type: "refusal", refusal: "No" }] }] }, called: true },
    { id: "malformed", body: input.messages[0].body, result: { status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "not JSON" }] }] }, called: true },
    { id: "unsafe", body: "My withdrawal is delayed", result: response("Your payment is guaranteed tomorrow"), called: false },
  ];
  for (const item of corpus) {
    let calls = 0;
    const provider = createOwnerLunaDraftProvider({ enabled: true, ownerTenantId: tenantId, meter: work => work(), mockRespond: async () => { calls++; return item.result; } });
    const brain = createSupportBrain({ draftProvider: provider, decisionLayer: createSupportDecisionLayer() });
    const result = await brain.prepare({ ...input, threadId: item.id, messages: [{ ...input.messages[0], body: item.body }] });
    assert.notEqual(result.state, "ready", item.id); assert.equal(result.draft, null, item.id); assert.equal(calls > 0, item.called, item.id);
  }
});

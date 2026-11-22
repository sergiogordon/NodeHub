import assert from "node:assert/strict";
import test from "node:test";
import { createMeteredAiRun } from "./ai-run-meter.mjs";
import { GATEWAY_DRAFT_MODELS, GATEWAY_ORIGIN, GATEWAY_RESPONSES_URL, createDraftSettings, gatewayDraftConfigFromEnv, gatewayDraftRevision } from "./support-gateway.mjs";
import { createOpenAIResponsesProvider } from "./support-providers/openai-responses.mjs";
import { createUloReplyDraftPreparer } from "./ulo-reply-brain.mjs";
import { createInMemorySupportBrainStore } from "./support-brain.mjs";

const TENANT = `acct_${"b".repeat(32)}`;
const ON = { NODEHUB_DRAFTS_GATEWAY_ENABLED: "1", NODEHUB_DRAFTS_GATEWAY_TENANT_IDS: ` ${TENANT}, not-an-account ` };
const HAIKU = "anthropic/claude-haiku-5.5", LUNA = "openai/gpt-6-luna";
const packet = { latestMessage: { id: "m1", body: "Why are rewards low?" }, transcript: [{ id: "m1", role: "ulo", body: "Why are rewards low?" }], policies: [{ policyId: "low-rewards", version: "1", content: "No guaranteed rewards." }], evidence: [], examples: [], context: {}, classification: { intent: "rewards" } };
const answer = { replyNeeded: true, intent: "low_rewards", issueSummary: "Low rewards", customerDraft: "Thanks for the update.", escalationRecommended: false, escalationReason: null, missingFacts: [], usedPolicyIds: [], claimSupport: [], toneCheck: { enthusiastic: true, sympathetic: true, naturalSpokenEnglish: true, personableCare: true, revised: false } };
const completed = value => Response.json({ status: "completed", usage: { input_tokens: 900, output_tokens: 100 }, output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(value) }] }] });
const gateway = (model = HAIKU, token = async () => "oidc") => ({ model, token });

test("configuration is off by default and accepts only listed accounts and known models", () => {
  assert.equal(gatewayDraftConfigFromEnv({}).enabled, false);
  const config = gatewayDraftConfigFromEnv(ON);
  assert.equal(config.enabled, true); assert.equal(config.model, LUNA); assert.deepEqual([...config.tenants], [TENANT]);
  assert.equal(gatewayDraftConfigFromEnv({ ...ON, NODEHUB_DRAFTS_GATEWAY_MODEL: "constructor" }).enabled, false);
});

test("listed accounts use the gateway and everyone else keeps their own settings", async () => {
  const calls = [];
  const lunaSettings = { runtime: async (...args) => { calls.push(args); return { revision: "own", apiKey: "own-key" }; }, enabled: async () => false };
  const build = token => createDraftSettings({ config: gatewayDraftConfigFromEnv(ON), token, lunaSettings, assertOwner: session => { if (session.subjectId !== "owner") throw Object.assign(new Error("LUNA_OWNER_REQUIRED"), { code: "LUNA_OWNER_REQUIRED" }); } });
  const settings = build(async () => "oidc"), owner = { tenantId: TENANT, subjectId: "owner" };
  const runtime = await settings.runtime(owner);
  assert.equal(runtime.revision, gatewayDraftRevision(LUNA)); assert.equal(runtime.apiKey, null); assert.equal(runtime.gateway.model, LUNA);
  assert.equal(await settings.enabled(owner), true); assert.equal(calls.length, 0);
  await assert.rejects(settings.runtime(owner, "another-revision"), { code: "LUNA_SETTINGS_CHANGED" });
  const member = { tenantId: TENANT, subjectId: "member" };
  assert.equal(await settings.enabled(member), false); await assert.rejects(settings.runtime(member), { code: "LUNA_OWNER_REQUIRED" });
  assert.equal((await settings.runtime({ tenantId: "acct_other", subjectId: "owner" }, "r")).apiKey, "own-key");
  assert.deepEqual(calls.at(-1)[1], "r");
  assert.equal(build(null).usesGateway(owner), false, "no Vercel token, no gateway");
});

test("a gateway request asks for zero retention, reads a fresh token and never counts tokens or calls OpenAI", async () => {
  for (const [model, { strictSchema, reasoning }] of Object.entries(GATEWAY_DRAFT_MODELS)) {
    const sent = []; let tokens = 0;
    const result = await createOpenAIResponsesProvider({ gateway: gateway(model, async () => `oidc-${++tokens}`), fetchImpl: async (url, options) => { sent.push({ url, options, body: JSON.parse(options.body) }); return completed(answer); } }).generate(packet);
    assert.equal(result.draft, "Thanks for the update.", result.errorCode); assert.equal(sent.length, 2);
    for (const [index, { url, options, body }] of sent.entries()) {
      assert.equal(url, GATEWAY_RESPONSES_URL); assert.equal(options.redirect, "manual"); assert.equal(options.headers.authorization, `Bearer oidc-${index + 1}`);
      assert.equal(body.model, model); assert.equal(body.store, false); assert.equal(body.service_tier, undefined); assert.equal(body.tools, undefined);
      assert.deepEqual(body.providerOptions, { gateway: { zeroDataRetention: true, tags: ["nodehub-drafts"] } });
      assert.deepEqual(body.reasoning, { effort: reasoning });
      assert.equal(body.text.format.schema.properties.claimSupport.items.properties.sourceIds.minItems, 1);
      assert.equal(/"(pattern|maxItems)"/.test(JSON.stringify(body.text.format.schema)), strictSchema);
      assert.deepEqual(body.text.format.schema.properties.usedPolicyIds.items.enum, ["low-rewards"]);
    }
    assert.equal(result.usage.calls[0].inputTokens, 900);
  }
});

test("the server enforces every limit when the decoder does not", async () => {
  for (const bad of [{ usedPolicyIds: ["invented"] }, { issueSummary: "x".repeat(1201) }, { missingFacts: Array(13).fill("x") }, { claimSupport: [{ claim: "Thanks", sourceIds: ["invented"] }] }, { customerDraft: "Your rewards are guaranteed to be $500 tomorrow." }]) {
    let calls = 0;
    const result = await createOpenAIResponsesProvider({ gateway: gateway(), fetchImpl: async () => { calls += 1; return completed({ ...answer, ...bad }); } }).generate(packet);
    assert.equal(result.draft, null, JSON.stringify(bad)); assert.equal(calls, 1);
  }
});

test("gateway refusals are fixed codes and make no second call", async () => {
  for (const [status, code] of [[402, "MODEL_BUDGET_REACHED"], [429, "MODEL_RATE_LIMITED"], [403, "MODEL_REQUEST_FAILED"], [307, "MODEL_REQUEST_FAILED"]]) {
    let calls = 0;
    const result = await createOpenAIResponsesProvider({ gateway: gateway(), fetchImpl: async () => { calls += 1; return new Response("private detail", { status }); } }).generate(packet);
    assert.equal(result.errorCode, code); assert.equal(calls, 1); assert.doesNotMatch(JSON.stringify(result), /private detail/);
  }
  const noToken = await createOpenAIResponsesProvider({ gateway: gateway(HAIKU, async () => ""), fetchImpl: async () => assert.fail("no request without a token") }).generate(packet);
  assert.equal(noToken.errorCode, "MODEL_CREDENTIALS_MISSING");
  assert.throws(() => createOpenAIResponsesProvider({ gateway: gateway("someone/else") }), /SUPPORT_MODEL_CONFIG_INVALID/);
  assert.throws(() => createOpenAIResponsesProvider({ gateway: gateway(), apiKey: "both" }), /SUPPORT_MODEL_KEY_REQUIRED/);
});

test("a metered run reaches only the origin it was created for", async () => {
  const ledger = { reserve: async input => ({ reservationId: "r", ...input }), dispatch: async () => ({}), settle: async () => ({}), markUncertain: async () => ({}) };
  const run = options => createMeteredAiRun({ ledger, tenantId: TENANT, maxRuns: 1, idempotencyKey: "k", purpose: "support_run", fetchImpl: async () => new Response("ok"), ...options });
  assert.equal((await run({ providerOrigin: GATEWAY_ORIGIN }).fetchImpl(GATEWAY_RESPONSES_URL, {})).status, 200);
  await assert.rejects(run({ providerOrigin: GATEWAY_ORIGIN }).fetchImpl("https://api.openai.com/v1/responses", {}), { code: "AI_RUN_PROVIDER_ORIGIN_INVALID" });
  await assert.rejects(run({}).fetchImpl(GATEWAY_RESPONSES_URL, {}), { code: "AI_RUN_PROVIDER_ORIGIN_INVALID" });
  assert.throws(() => run({ providerOrigin: "https://example.com" }), { code: "AI_RUN_LEDGER_UNAVAILABLE" });
});

test("queued drafts use the gateway and stop when its settings change mid-run", async () => {
  for (const change of [false, true]) {
    let revision = "gateway-v1:x", requests = 0, meterOptions;
    const prepare = createUloReplyDraftPreparer({
      store: createInMemorySupportBrainStore(),
      supportBrainThreadInput: () => ({ tenantId: TENANT, threadId: "c", conversationId: "c", licenseId: "lic-1", messages: [{ id: "m1", body: "Thanks for your help.", sentAt: new Date().toISOString(), senderUserId: "ulo-1", isMine: false }], evidence: { accountState: "messaging_eligible" } }),
      selfServiceLuna: () => true,
      openAiApiKey: "must-not-be-used", supportConsent: true, supportBudgetApproved: true, platformTenantId: TENANT,
      lunaSettings: { async runtime(_session, expected = null) { if (expected && expected !== revision) throw new Error("changed"); return { revision, apiKey: null, gateway: gateway() }; } },
      lunaKnowledge: { snapshot: async () => ({ id: 1 }), assertSnapshot: async () => ({}) },
      retrieveKnowledge: () => [],
      createAiMeter: async options => { meterOptions = options; return { phase: "dispatched", fetchImpl: async url => { requests += 1; assert.equal(url, GATEWAY_RESPONSES_URL); if (change) revision = "gateway-v1:y"; return completed({ ...answer, customerDraft: "Thanks for reaching out." }); }, settle: async () => {}, fail: async () => {} }; },
    });
    const result = await prepare({ session: { tenantId: TENANT, subjectId: "op-1" }, target: { licenseId: "lic-1", leaseId: "lease-1", conversationId: "c" }, conversation: { messages: [] }, threadId: "c" });
    assert.equal(meterOptions.fundingMode, "platform"); assert.equal(meterOptions.providerOrigin, GATEWAY_ORIGIN);
    assert.equal(requests, change ? 1 : 2);
    assert.equal(result.errorCode ?? null, change ? "MODEL_SETTINGS_CHANGED" : null, JSON.stringify(result));
    assert.equal(result.provenance.provider, "ai-gateway");
  }
});

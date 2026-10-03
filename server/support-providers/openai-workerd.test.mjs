import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";

// Exercise real workerd Request/fetch semantics. All egress is intercepted;
// no live credentials, customer data, token counts or generations are sent.
test("Luna verification and both model phases work in the deployed Workers runtime without following redirects", { timeout: 60_000 }, async t => {
  const config = await readFile(new URL("../../wrangler.jsonc", import.meta.url), "utf8");
  const compatibilityDate = config.match(/"compatibility_date"\s*:\s*"([0-9-]+)"/)[1];
  const compatibilityFlags = JSON.parse(config.match(/"compatibility_flags"\s*:\s*(\[[^\]]*\])/)[1]);
  const source = `
    import { verifyLunaModelAccess } from "./server/support-ai-settings.mjs";
    import { createOpenAIResponsesProvider } from "./server/support-providers/openai-responses.mjs";
    const apiKey = "sk-synthetic-workerd-regression-key";
    export default { async fetch(request) {
      if (new URL(request.url).pathname === "/verify") {
        try { await verifyLunaModelAccess(apiKey); return Response.json({ verified: true }); }
        catch (error) { return Response.json({ verified: false, code: error.code, status: error.status }); }
      }
      const result = await createOpenAIResponsesProvider({ apiKey }).generate({
        latestMessage: { body: "Thanks for the update." }, transcript: [],
        policies: [], evidence: [], examples: [], context: {}, classification: { intent: "uptime" }
      });
      return Response.json(result);
    } };`;
  const bundled = await build({ stdin: { contents: source, resolveDir: fileURLToPath(new URL("../../", import.meta.url)) }, bundle: true, write: false, format: "esm", platform: "node", external: ["node:*"] });
  let scenario = "success", generation = 0, count = 0;
  const requests = [];
  const output = { replyNeeded: true, intent: "uptime", issueSummary: "Synthetic acknowledgement",
    customerDraft: "Thanks for the update.\n\nRegards, Serg", escalationRecommended: false, escalationReason: null,
    missingFacts: [], usedPolicyIds: [], claimSupport: [],
    toneCheck: { enthusiastic: true, sympathetic: true, naturalSpokenEnglish: true, personableCare: true, revised: false } };
  const mf = new Miniflare(convertV4MiniflareOptions({ name: "luna-runtime-regression", script: bundled.outputFiles[0].text, modules: true, compatibilityDate, compatibilityFlags,
    outboundService: async request => {
      const url = new URL(request.url);
      // A redirect following the bearer key or any customer input fails here.
      assert.equal(url.origin, "https://api.openai.com");
      assert.equal(request.headers.get("authorization"), "Bearer sk-synthetic-workerd-regression-key");
      requests.push({ method: request.method, path: url.pathname });
      const redirect = () => new Response("untrusted redirect body", { status: 302, headers: { location: "https://redirect.invalid/leak" } });
      if (url.pathname === "/v1/models/gpt-6-luna") {
        assert.equal(request.method, "GET"); assert.equal(await request.text(), "");
        if (scenario === "model-redirect") return redirect();
        if (scenario === "model-denied") return new Response("untrusted provider error", { status: 401 });
        if (scenario === "model-wrong") return Response.json({ object: "model", id: "wrong-model" });
        if (scenario === "model-large") return new Response("x".repeat(20_000));
        return Response.json({ object: "model", id: "gpt-6-luna" });
      }
      assert.equal(request.method, "POST");
      const body = await request.json(); assert.equal(body.model, "gpt-6-luna");
      if (url.pathname === "/v1/responses/input_tokens") {
        count++;
        if (scenario === `count-redirect-${count}`) return redirect();
        return Response.json({ input_tokens: 16_000 });
      }
      assert.equal(url.pathname, "/v1/responses");
      assert.equal(body.store, false); assert.equal(body.service_tier, "default"); assert.equal(body.tools, undefined);
      generation++;
      if (scenario === `generation-redirect-${generation}`) return redirect();
      return Response.json({ status: "completed", usage: { input_tokens: 16_000, output_tokens: 100 },
        output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(output) }] }] });
    } }));
  t.after(() => mf.dispose());
  async function run(mode, path) {
    scenario = mode; count = 0; generation = 0; requests.length = 0;
    return (await mf.dispatchFetch(`http://local.invalid/${path}`)).json();
  }
  await t.test("valid model metadata is verified with one provider request", async () => {
    assert.deepEqual(await run("success", "verify"), { verified: true });
    assert.deepEqual(requests, [{ method: "GET", path: "/v1/models/gpt-6-luna" }]);
  });
  await t.test("model redirects, denied access, wrong models and oversized responses remain restricted", async () => {
    for (const [mode, code] of [["model-redirect", "LUNA_ACCESS_CHECK_FAILED"], ["model-denied", "LUNA_KEY_ACCESS_DENIED"], ["model-wrong", "LUNA_MODEL_UNAVAILABLE"], ["model-large", "LUNA_ACCESS_CHECK_FAILED"]]) {
      const result = await run(mode, "verify"); assert.equal(result.verified, false); assert.equal(result.code, code); assert.equal(requests.length, 1);
      assert.doesNotMatch(JSON.stringify(result), /sk-synthetic|untrusted/);
    }
  });
  await t.test("draft and separate tone review each count first and preserve bounded stateless requests", async () => {
    const result = await run("success", "generate"); assert.equal(result.draft, output.customerDraft); assert.equal(result.usage.calls.length, 2);
    assert.deepEqual(requests.map(request => request.path), ["/v1/responses/input_tokens", "/v1/responses", "/v1/responses/input_tokens", "/v1/responses"]);
  });
  await t.test("redirects at either token count or generation stop without another destination or model phase", async () => {
    for (const [mode, expectedRequests, code] of [["count-redirect-1", 1, "MODEL_TOKEN_COUNT_UNAVAILABLE"], ["generation-redirect-1", 2, "MODEL_REQUEST_FAILED"], ["count-redirect-2", 3, "MODEL_TOKEN_COUNT_UNAVAILABLE"], ["generation-redirect-2", 4, "MODEL_REQUEST_FAILED"]]) {
      const result = await run(mode, "generate"); assert.equal(result.draft, null); assert.equal(result.errorCode, code); assert.equal(requests.length, expectedRequests);
      assert.doesNotMatch(JSON.stringify(result), /sk-synthetic|untrusted/);
    }
  });
});

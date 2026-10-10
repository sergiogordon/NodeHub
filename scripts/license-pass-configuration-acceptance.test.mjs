import assert from "node:assert/strict";
import { test } from "node:test";
import { eligiblePassConfigurationTarget, runPassConfigurationAcceptance } from "./license-pass-configuration-acceptance.mjs";
import { createBffRequestHandler } from "../server/bff.mjs";
import { runNodeHandler } from "../server/runtime/http-bridge.mjs";
const origin = "http://localhost:5173";
test("configuration staging gate refuses production, reused wallets and target lookalikes", async () => {
  for (const [baseUrl, freshWallet] of [["https://manage.unetworknodes.io", true], ["https://staging.unetworknodes.io", false], ["https://staging.unetworknodes.io.evil.example", true]]) {
    assert.equal(eligiblePassConfigurationTarget(baseUrl, freshWallet), false);
    await assert.rejects(runPassConfigurationAcceptance({ baseUrl, freshWallet, call: async () => { throw new Error("must not call"); } }), /FRESH_STAGING/);
  }
});
test("real BFF fixture proves independent interrupted/repeated create-edit-pause staging flow with zero provider calls", async () => {
  let providerCalls = 0;
  const app = createBffRequestHandler({ env: { NODE_ENV: "development", BFF_MODE: "fixture", BFF_DEMO_SESSION: "1", UNETWORK_ALLOWED_ORIGINS: origin }, upstreamFetch: async () => { providerCalls++; throw new Error("provider must not be reached"); } });
  const results = [];
  await runPassConfigurationAcceptance({ baseUrl: "https://staging.unetworknodes.io", freshWallet: true, record: (name, ok) => results.push({ name, ok }), call: async (path, { method = "GET", body } = {}) => {
    const response = await runNodeHandler(app, new Request(origin + path, { method, headers: { host: "localhost:5173", origin, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
    return { status: response.status, json: await response.json() };
  } });
  assert.equal(providerCalls, 0); assert.ok(results.length >= 20); assert.ok(results.every(result => result.ok));
});

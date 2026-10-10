import assert from "node:assert/strict";
import { test } from "node:test";
import worker from "./cloudflare-worker.mjs";
import { BETA_ORIGIN, assertBetaSafety, betaReadOnlyFetch, betaRequestGate, normalizeExactIp } from "./beta-policy.mjs";
import { readConfig } from "../scripts/release-artifact.mjs";

const safe = { ...readConfig().env.beta.vars, NODEHUB_BETA_ALLOWED_IPS: '["198.51.100.7","2001:db8::7"]' };
const request = (path = "/", ip = "198.51.100.7", headers = {}) => new Request(BETA_ORIGIN + path, { headers: { ...(ip ? { "cf-connecting-ip": ip } : {}), ...headers } });

test("beta gates every path before assets, DB, auth and health are initialized", async () => {
  const env = { ...safe, ASSETS: { fetch() { throw new Error("asset accessed"); } }, DB: { prepare() { throw new Error("DB accessed"); } } };
  for (const path of ["/", "/assets/app.js", "/api/health", "/api/auth/challenge", "/widget.js", "/api/billing/webhook"]) {
    const response = await worker.fetch(request(path, "198.51.100.8"), env);
    assert.equal(response.status, 403);
    assert.equal(await response.text(), "");
    assert.equal(response.headers.get("cache-control"), "no-store");
  }
});

test("exact IPv4/IPv6 gate rejects spoofing, missing policy and alternate hosts", () => {
  assert.equal(betaRequestGate(request(), safe), null);
  assert.equal(betaRequestGate(request("/", "198.51.100.7", { "cf-worker": "unetworknodes.io" }), safe).status, 403);
  assert.equal(betaRequestGate(request("/", "2001:0DB8:0:0:0:0:0:7"), safe), null);
  for (const ip of [null, "198.51.100.7,198.51.100.8", "198.051.100.7", "::ffff:198.51.100.7", "2001:db8::8"]) {
    assert.equal(betaRequestGate(request("/", ip, { "x-forwarded-for": "198.51.100.7", "x-real-ip": "198.51.100.7" }), safe).status, 403);
  }
  for (const policy of [undefined, "[]", "bad", '["198.51.100.0/24"]', '{}']) {
    assert.equal(betaRequestGate(request(), { ...safe, NODEHUB_BETA_ALLOWED_IPS: policy }).status, 503);
  }
  for (const origin of ["https://nodehub-beta.example.workers.dev", "https://preview.example.workers.dev", "https://staging.unetworknodes.io", "http://beta.unetworknodes.io"]) {
    assert.equal(betaRequestGate(new Request(origin, { headers: { "cf-connecting-ip": "198.51.100.7" } }), safe).status, 403);
  }
  assert.equal(betaRequestGate(request(), { ...safe, NODEHUB_RELEASE_CHANNEL: undefined }).status, 403);
  assert.equal(betaRequestGate(new Request("https://staging.unetworknodes.io"), { UNETWORK_ALLOWED_ORIGINS: "https://staging.unetworknodes.io" }).status, 403);
  assert.equal(normalizeExactIp("255.255.255.256"), null);
});

test("beta refuses unsafe flags and cannot run background work", async () => {
  assert.doesNotThrow(() => assertBetaSafety(safe));
  for (const key of ["UNETWORK_LIVE_MUTATIONS", "NODEHUB_REVIEWED_MESSAGING", "SUPPORT_ASSIST_SELF_SERVICE", "NODEHUB_ACCOUNT_SETTINGS_ENABLED", "NODEHUB_PUBLIC_DEMO", "NODEHUB_COMMUNITY_BACKGROUND", "NODEHUB_LICENSE_PASS_ISSUING"]) {
    assert.throws(() => assertBetaSafety({ ...safe, [key]: "1" }), /BETA_UNSAFE/);
  }
  await worker.scheduled({}, safe, {});
  let retry;
  await worker.queue({ retryAll(value) { retry = value; } }, safe, {});
  assert.deepEqual(retry, { delaySeconds: 3600 });
});

test("beta preserves reviewed POST reads and wallet auth but sends nothing for writes/spend/unknown URLs", async () => {
  const calls = [];
  const fetchImpl = betaReadOnlyFetch(async (input, init) => { calls.push({ input, init }); return Response.json({}); });
  for (const [url, method] of [
    ["https://api.unityedge.io/rest/v1/rpc/licenses_get_all_ids", "POST"],
    ["https://api.unityedge.io/rest/v1/rpc/messaging_conversations_list", "POST"],
    ["https://api.unityedge.io/auth/v1/token?grant_type=web3", "POST"],
    ["https://api.unityedge.io/auth/v1/token?grant_type=refresh_token", "POST"],
    ["https://api.unityedge.io/auth/v1/logout?scope=local", "POST"],
    ["https://api.unityedge.io/auth/v1/user", "GET"],
    ["https://unityedge.io/api/v1/bridge/config", "GET"],
  ]) assert.equal((await fetchImpl(url, { method })).status, 200);
  const before = calls.length;
  for (const url of [
    "https://api.unityedge.io/rest/v1/rpc/messaging_message_send",
    "https://api.unityedge.io/rest/v1/rpc/licenses_save_settings",
    "https://api.unityedge.io/functions/v1/rewards_request_withdrawal",
    "https://api.unityedge.io/auth/v1/logout?scope=global",
    "https://api.openai.com/v1/responses", "https://vision.googleapis.com/v1/images:annotate", "https://api.stripe.com/v1/payouts",
    "https://api.unityedge.io.evil.test/rest/v1/rpc/licenses_get_all_ids",
    "http://api.unityedge.io/rest/v1/rpc/licenses_get_all_ids",
    "https://credential@api.unityedge.io/rest/v1/rpc/licenses_get_all_ids",
  ]) await assert.rejects(fetchImpl(url, { method: "POST" }), /BETA_UPSTREAM_WRITE_FORBIDDEN/);
  await assert.rejects(fetchImpl("https://api.unityedge.io/rest/v1/rpc/licenses_get_all_ids", { method: "DELETE" }), /BETA_UPSTREAM_WRITE_FORBIDDEN/);
  assert.equal(calls.length, before);
  assert.ok(calls.every(call => call.init.redirect === "manual"));
  await assert.rejects(betaReadOnlyFetch(async () => new Response(null, { status: 302 }))("https://api.unityedge.io/auth/v1/user"), /PROVIDER_REDIRECT_BLOCKED/);
});


test("public beta network policy preserves host, Worker and configuration boundaries", async () => {
  const publicEnv = { ...safe, NODEHUB_BETA_NETWORK_ACCESS: "public", NODEHUB_BETA_ALLOWED_IPS: undefined };
  for (const ip of [null, "198.51.100.8", "2001:db8::8"]) {
    for (const path of ["/", "/api/session", "/api/account/status", "/api/licenses/messaging/broadcast/audience"]) {
      assert.equal(betaRequestGate(request(path, ip), publicEnv), null);
    }
  }
  assert.equal(betaRequestGate(request("/", null, { "cf-worker": "unetworknodes.io" }), publicEnv).status, 403);
  for (const origin of ["http://beta.unetworknodes.io", "https://staging.unetworknodes.io", "https://preview.example.workers.dev"]) {
    assert.equal(betaRequestGate(new Request(origin), publicEnv).status, 403);
  }
  assert.equal(betaRequestGate(request(), { ...publicEnv, NODEHUB_RELEASE_CHANNEL: undefined }).status, 403);
  for (const mode of ["", "PUBLIC", " public", "1", true]) {
    assert.equal(betaRequestGate(request(), { ...safe, NODEHUB_BETA_NETWORK_ACCESS: mode }).status, 503);
  }
  for (const key of ["BFF_LOCAL_AUTH", "BFF_DEMO_SESSION", "UNETWORK_LIVE_MUTATIONS", "UNETWORK_LIVE_MESSAGING", "NODEHUB_PUBLIC_DEMO", "NODEHUB_COMMUNITY_BACKGROUND", "SUPPORT_ASSIST_SELF_SERVICE"]) {
    assert.throws(() => assertBetaSafety({ ...publicEnv, [key]: "1" }), /BETA_UNSAFE/);
  }
  await worker.scheduled({}, publicEnv, {});
  let retry;
  await worker.queue({ retryAll(value) { retry = value; } }, publicEnv, {});
  assert.deepEqual(retry, { delaySeconds: 3600 });
});

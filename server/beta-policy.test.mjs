import assert from "node:assert/strict";
import { test } from "node:test";
import worker from "./cloudflare-worker.mjs";
import { BETA_ORIGIN, assertBetaSafety, betaReadOnlyFetch, betaRequestGate, normalizeExactIp } from "./beta-policy.mjs";
import { readConfig } from "../scripts/release-artifact.mjs";

const safe = {
  ...readConfig().env.beta.vars,
  NODEHUB_BETA_NETWORK_ACCESS: "exact-ip",
  NODEHUB_BETA_ALLOWED_IPS: '["198.51.100.7","2001:db8::7"]',
  OWNER_BETA_API: Object.fromEntries(["status", "setTesting", "create", "get", "feedback", "copied", "scheduleStatus", "setSchedule"].map(method => [method, () => {}])),
  OWNER_BETA_OCR: { profile() {}, authorize() {}, extract() {} },
  OWNER_COMMUNITY_API: { generate() {} },
};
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

test("beta requires the real owner RPCs and keeps sends, delivery, License Pass and scheduling gated", async () => {
  assert.doesNotThrow(() => assertBetaSafety(safe));
  assert.doesNotThrow(() => assertBetaSafety({ ...safe, UNETWORK_LIVE_MUTATIONS: "1", NODEHUB_ACCOUNT_SETTINGS_ENABLED: "1", SUPPORT_ASSIST_SELF_SERVICE: "1" }));
  for (const [key, value] of [
    ["UNETWORK_LIVE_MESSAGING", "1"], ["NODEHUB_REVIEWED_MESSAGING", "1"],
    ["NODEHUB_PUBLIC_DEMO", "1"], ["NODEHUB_COMMUNITY_BACKGROUND", "1"],
    ["NODEHUB_COMMUNITY_DELIVERY", "1"], ["NODEHUB_COMMUNITY_EXECUTOR_APPROVED", "1"],
    ["NODEHUB_LICENSE_PASS_ISSUING", "1"], ["NODEHUB_LICENSE_PASS_WRITES_FROZEN", "0"],
    ["BFF_LOCAL_AUTH", "1"], ["BFF_DEMO_SESSION", "1"], ["NODEHUB_BETA_SCHEDULER_ENABLED", "1"],
    ["NODEHUB_COMMUNITY_DEFAULT_TENANT_ID", "acct_0a61587b405e4210b9fce96dbf3b498b"],
    ["NODEHUB_COMMUNITY_REVIEW_TENANT_ID", "acct_0a61587b405e4210b9fce96dbf3b498b"],
  ]) assert.throws(() => assertBetaSafety({ ...safe, [key]: value }), /BETA_UNSAFE/);
  assert.throws(() => assertBetaSafety({ ...safe, OWNER_BETA_API: undefined }), /BETA_UNSAFE/);
  assert.throws(() => assertBetaSafety({ ...safe, OWNER_BETA_OCR: undefined }), /BETA_UNSAFE/);
  assert.throws(() => assertBetaSafety({ ...safe, OWNER_COMMUNITY_API: undefined }), /BETA_UNSAFE/);
  assert.throws(() => assertBetaSafety({ ...safe, SUPPORT_KNOWLEDGE_TEXT_ONLY: "1" }), /BETA_UNSAFE/);
  assert.throws(() => assertBetaSafety({ ...safe, OWNER_BETA_CONTEXT_72H_ENABLED: "0" }), /BETA_UNSAFE/);
  assert.throws(() => assertBetaSafety({ ...safe, GOOGLE_VISION_SERVICE_ACCOUNT_JSON: "must-not-be-in-beta" }), /BETA_UNSAFE/);
  assert.throws(() => assertBetaSafety({ ...safe, OWNER_BETA_API: { status() {} } }), /BETA_UNSAFE/);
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

test("exact-IP owner profile permits only the three reviewed settings RPCs", async () => {
  const calls = [], env = { ...safe };
  const fetchImpl = betaReadOnlyFetch(async (input, init) => { calls.push({ path: new URL(input).pathname, method: init.method }); return Response.json({}); }, env);
  for (const path of ["wallet_settings_save", "licenses_update_license_alias", "licenses_save_license_settings"]) {
    assert.equal((await fetchImpl(`https://api.unityedge.io/rest/v1/rpc/${path}`, { method: "POST" })).status, 200);
  }
  const before = calls.length;
  for (const path of ["messaging_message_send", "licenses_update_license", "licenses_create_license_pass", "licenses_save_settings"]) {
    await assert.rejects(fetchImpl(`https://api.unityedge.io/rest/v1/rpc/${path}`, { method: "POST" }), /BETA_UPSTREAM_WRITE_FORBIDDEN/);
  }
  assert.equal(calls.length, before);
  for (const changed of [
    { NODEHUB_RELEASE_CHANNEL: "production" },
    { UNETWORK_LIVE_MESSAGING: "1" },
    { NODEHUB_LICENSE_PASS_ISSUING: "1" },
    { OWNER_BETA_API: undefined },
    { OWNER_BETA_OCR: undefined },
    { OWNER_COMMUNITY_API: undefined },
  ]) {
    await assert.rejects(betaReadOnlyFetch(async () => Response.json({}), { ...env, ...changed })("https://api.unityedge.io/rest/v1/rpc/wallet_settings_save", { method: "POST" }), /BETA_UPSTREAM_WRITE_FORBIDDEN/);
  }
});


test("beta rejects public ingress and retains exact-IP, host and Worker boundaries", async () => {
  const betaEnv = { ...safe };
  assert.equal(betaRequestGate(request(), betaEnv), null);
  assert.equal(betaRequestGate(request("/", "198.51.100.8"), betaEnv).status, 403);
  assert.equal(betaRequestGate(request("/", null), betaEnv).status, 403);
  assert.equal(betaRequestGate(request("/", null, { "cf-worker": "unetworknodes.io" }), betaEnv).status, 403);
  for (const origin of ["http://beta.unetworknodes.io", "https://staging.unetworknodes.io", "https://preview.example.workers.dev"]) {
    assert.equal(betaRequestGate(new Request(origin), betaEnv).status, 403);
  }
  assert.equal(betaRequestGate(request(), { ...betaEnv, NODEHUB_RELEASE_CHANNEL: undefined }).status, 403);
  for (const mode of ["public", "", "PUBLIC", " public", "1", true]) {
    assert.equal(betaRequestGate(request(), { ...safe, NODEHUB_BETA_NETWORK_ACCESS: mode }).status, 503);
  }
  for (const [key, value] of [
    ["BFF_LOCAL_AUTH", "1"], ["BFF_DEMO_SESSION", "1"], ["UNETWORK_LIVE_MESSAGING", "1"],
    ["NODEHUB_PUBLIC_DEMO", "1"], ["NODEHUB_COMMUNITY_BACKGROUND", "1"],
    ["NODEHUB_COMMUNITY_DELIVERY", "1"], ["NODEHUB_COMMUNITY_EXECUTOR_APPROVED", "1"],
    ["SUPPORT_ASSIST_SELF_SERVICE", "2"],
  ]) assert.throws(() => assertBetaSafety({ ...betaEnv, [key]: value }), /BETA_UNSAFE/);
  await worker.scheduled({}, betaEnv, {});
  let retry;
  await worker.queue({ retryAll(value) { retry = value; } }, betaEnv, {});
  assert.deepEqual(retry, { delaySeconds: 3600 });
});

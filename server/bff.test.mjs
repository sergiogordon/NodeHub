import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { privateKeyToAccount } from "viem/accounts";
import { configFromEnv, createBffRequestHandler, createBffServer, normalizeAllowedOrigins, safeTypesafeJevEndpoint } from "./bff.mjs";
import { runNodeHandler } from "./runtime/http-bridge.mjs";
import {
  AUTH_CONTRACT_REQUIREMENTS,
  assertAuthContractReady,
  assertSessionSubject,
  assertSubjectMatches,
  authContractStatus,
  deriveOwnerFromSession,
} from "./auth-contract.mjs";
import { APP_READ_ROUTES, buildUpstreamUrl, getObservedRoute, listVerifiedRoutes } from "./route-registry.mjs";
import { AUTHENTICATED_READ_CONTRACTS, getAuthenticatedReadContract } from "./read-contracts.mjs";
import { SOURCE_ONLY_UPSTREAM_ROUTES } from "./source-routes.mjs";
import {
  assertBridgeConfig,
  assertKycCountries,
  assertLeaseDetails,
  assertLicenseAnalyticsByLicense,
  assertLicenseSettings,
  assertMessagingConversationForLease,
  assertMessagingEligibility,
  assertObservedRouteShape,
  normalizeLeaseDetails,
  normalizeLicenseAnalyticsByLicense,
  normalizeLicenseSettings,
  normalizeMessagingConversationForLease,
  normalizeMessagingEligibility,
  normalizeBridgeRequests,
  normalizeKycStatus,
  normalizeMessagingConversations,
  normalizeRewardsWithdrawals,
  normalizeWalletSettings,
  OBSERVED_ROUTE_VALIDATORS,
  assertAppEnvelope,
} from "./schemas.mjs";
import { createVerifiedReadClient, resolveReadOwner } from "./upstream-client.mjs";
import {
  SESSION_COOKIE_MAX_AGE_SECONDS,
  SESSION_COOKIE_NAME,
  clearSessionCookie,
  parseSessionCookie,
  serializeSessionCookie,
} from "./session-cookie.mjs";

const bridgeFixture = JSON.parse(readFileSync(fileURLToPath(new URL("./fixtures/bridge-config.redacted.json", import.meta.url)), "utf8"));
const kycFixture = JSON.parse(readFileSync(fileURLToPath(new URL("./fixtures/kyc-countries.redacted.json", import.meta.url)), "utf8"));
const authenticatedFixture = JSON.parse(readFileSync(fileURLToPath(new URL("./fixtures/authenticated-reads.redacted.json", import.meta.url)), "utf8"));

async function start(server) {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return `http://127.0.0.1:${address.port}`;
}

describe("read-only BFF", () => {
  let server;
  let baseUrl;

  before(async () => {
    server = createBffServer({ config: { mode: "disabled", allowedOrigins: ["http://localhost:5173"] } });
    baseUrl = await start(server);
  });

  after(async () => {
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  });

  it("reports a healthy but unconfigured service without exposing secrets", async () => {
    const response = await fetch(`${baseUrl}/api/health`);
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.status, "ok");
    assert.equal(body.mode, "disabled");
    assert.equal(body.upstream, "disabled-until-contract-verification");
    assert.match(body.requestId, /^[0-9a-f-]{36}$/);
    assert.equal(response.headers.get("x-frame-options"), "DENY");
    assert.match(response.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  });

  it("does not call unverified upstream routes", async () => {
    const response = await fetch(`${baseUrl}/api/dashboard/summary`);
    const body = await response.json();
    assert.equal(response.status, 503);
    assert.equal(body.state, "unavailable");
    assert.equal(body.reason, "upstream_contract_unverified");
    assert.equal(body.data, null);
    assert.ok(body.sources.every((source) => source.state === "unverified"));
  });

  it("keeps every application read unavailable until its upstream contract is enabled", async () => {
    for (const pathname of Object.keys(APP_READ_ROUTES)) {
      const response = await fetch(`${baseUrl}${pathname}`);
      const body = await response.json();
      assert.equal(response.status, 503, pathname);
      assert.equal(body.state, "unavailable", pathname);
      assert.equal(body.reason, "upstream_contract_unverified", pathname);
      assert.ok(body.sources.every((source) => source.state === "unverified"), pathname);
    }
  });

  it("rejects client-controlled subject selectors", async () => {
    const response = await fetch(`${baseUrl}/api/bridge?owner=0x0000000000000000000000000000000000000000`);
    const body = await response.json();
    assert.equal(response.status, 400);
    assert.equal(body.error.code, "CLIENT_SUBJECT_SELECTOR_NOT_ALLOWED");
  });

  it("keeps the newly observed Statistics aggregate route unavailable", async () => {
    const response = await fetch(`${baseUrl}/api/statistics`);
    const body = await response.json();
    assert.equal(response.status, 503);
    assert.equal(body.state, "unavailable");
    assert.deepEqual(body.sources.map((source) => source.id), [
      "statistics.incentives-by-hour",
      "statistics.withdrawals-summary",
      "statistics.fleet-summary",
      "statistics.license-performance",
      "rewards.daily-statistics",
    ]);
  });

  it("rejects every client-controlled subject selector spelling", async () => {
    for (const pathname of Object.keys(APP_READ_ROUTES)) {
      for (const selector of ["owner", "wallet", "walletAddress", "user_id", "userId"]) {
        const response = await fetch(`${baseUrl}${pathname}?${selector}=fixture`);
        const body = await response.json();
        assert.equal(response.status, 400, `${pathname}?${selector}`);
        assert.equal(body.error.code, "CLIENT_SUBJECT_SELECTOR_NOT_ALLOWED", `${pathname}?${selector}`);
      }
    }
  });

  it("does not expose mutation routes", async () => {
    const response = await fetch(`${baseUrl}/api/rewards/withdrawals`, { method: "POST" });
    const body = await response.json();
    assert.equal(response.status, 405);
    assert.equal(body.error.code, "READ_ONLY_ROUTE");
  });

  it("keeps server-bound lease previews unavailable outside loopback live mode", async () => {
    const response = await fetch(`${baseUrl}/api/licenses/management/preview`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "end", licenseId: "owned-license", page: 1 }),
    });
    const body = await response.json();
    assert.equal(response.status, 503);
    assert.equal(body.error.code, "LIVE_MODE_REQUIRED");
  });

  it("keeps the message-assist reads unavailable when the BFF is not in live mode", async () => {
    const response = await fetch(`${baseUrl}/api/licenses/messaging/assist/batch?page=1&limit=12`);
    const body = await response.json();
    assert.equal(response.status, 503);
    assert.equal(body.error.code, "LIVE_MODE_REQUIRED");
  });

  it("enforces the explicit CORS allowlist", async () => {
    const response = await fetch(`${baseUrl}/api/health`, { headers: { origin: "https://evil.example" } });
    const body = await response.json();
    assert.equal(response.status, 403);
    assert.equal(body.error.code, "CORS_ORIGIN_NOT_ALLOWED");
  });
});

describe("live message-assist metering validation", () => {
  const account = privateKeyToAccount(`0x${randomBytes(32).toString("hex")}`);
  const subject = "metering-validation-subject";
  const origin = "http://localhost:5173";
  const identity = () => ({ id: subject, identities: [{ id: `web3:ethereum:${account.address.toLowerCase()}`, provider: "web3", user_id: subject, identity_data: { sub: `web3:ethereum:${account.address.toLowerCase()}` } }], user: { id: subject } });
  const tokens = () => ({ access_token: "metering-test-access", refresh_token: "metering-test-refresh", expires_in: 3600, token_type: "bearer", user: { id: subject } });
  let server;
  let baseUrl;

  // Use the HTTP client to preserve the reverse proxy's Host header. Node's
  // fetch may replace a caller-supplied Host with the target URL's authority.
  const fetch = (url, init = {}) => new Promise((resolve, reject) => {
    const req = httpRequest(url, { method: init.method ?? "GET", headers: init.headers }, res => {
      const chunks = [];
      res.on("data", chunk => chunks.push(chunk));
      res.on("error", reject);
      res.on("end", () => {
        const headers = new Headers();
        for (const [key, value] of Object.entries(res.headers)) for (const item of Array.isArray(value) ? value : [value]) if (item !== undefined) headers.append(key, item);
        resolve(new Response(Buffer.concat(chunks), { status: res.statusCode, headers }));
      });
    });
    req.on("error", reject); req.end(init.body);
  });

  before(async () => {
    server = createBffServer({
      config: { mode: "live", allowedOrigins: [origin] },
      upstreamFetch: async (url) => {
        const parsed = new URL(url);
        if (parsed.searchParams.get("grant_type")) return Response.json(tokens());
        if (parsed.pathname.endsWith("/user")) return Response.json(identity());
        throw new Error(`unexpected upstream call: ${url}`);
      },
    });
    baseUrl = await start(server);
  });

  after(async () => {
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  });

  it("rejects malformed batch limits through the adapter contract, not billing", async () => {
    const sessionHeaders = { host: "localhost:5173", origin, "content-type": "application/json" };
    const challengeResponse = await fetch(`${baseUrl}/api/auth/challenge`, { method: "POST", headers: sessionHeaders, body: JSON.stringify({ address: account.address, chainId: 1 }) });
    assert.equal(challengeResponse.status, 200);
    const challenge = await challengeResponse.json();
    const verifiedResponse = await fetch(`${baseUrl}/api/auth/verify`, {
      method: "POST",
      headers: { ...sessionHeaders, cookie: challengeResponse.headers.get("set-cookie").split(";")[0] },
      body: JSON.stringify({ message: challenge.message, signature: await account.signMessage({ message: challenge.message }) }),
    });
    assert.equal(verifiedResponse.status, 200);
    const authenticatedHeaders = { host: "localhost:5173", origin, cookie: verifiedResponse.headers.getSetCookie()[0].split(";")[0] };

    for (const [limit, expected] of [
      ["abc", "MESSAGE_ASSIST_QUERY_INVALID"],
      ["0", "MESSAGE_ASSIST_QUERY_INVALID"],
      ["-1", "MESSAGE_ASSIST_QUERY_INVALID"],
      ["13", "MESSAGE_ASSIST_LIMIT_INVALID"],
    ]) {
      const response = await fetch(`${baseUrl}/api/licenses/messaging/assist/batch?page=1&limit=${limit}`, { headers: authenticatedHeaders });
      const body = await response.json();
      assert.equal(response.status, 400, `limit=${limit} (status ${response.status} code ${body.error?.code})`);
      assert.equal(body.error.code, expected, `limit=${limit}`);
    }
  });
});

describe("live sign-out reply", () => {
  const account = privateKeyToAccount(`0x${randomBytes(32).toString("hex")}`);
  const origin = "http://localhost:5173";
  const subject = "sign-out-subject";
  const identity = () => ({ id: subject, identities: [{ id: `web3:ethereum:${account.address.toLowerCase()}`, provider: "web3", user_id: subject, identity_data: { sub: `web3:ethereum:${account.address.toLowerCase()}` } }], user: { id: subject } });
  const tokens = () => ({ access_token: "sign-out-access", refresh_token: "sign-out-refresh", expires_in: 3600, token_type: "bearer", user: { id: subject } });
  const handler = createBffRequestHandler({
    env: { NODE_ENV: "development", BFF_MODE: "live", UNETWORK_ALLOWED_ORIGINS: origin },
    upstreamFetch: async (url) => {
      const parsed = new URL(url);
      if (parsed.searchParams.get("grant_type")) return Response.json(tokens());
      if (parsed.pathname.endsWith("/user")) return Response.json(identity());
      if (parsed.pathname.endsWith("/logout")) return new Response(null, { status: 204 });
      throw new Error(`unexpected upstream call: ${url}`);
    },
  });
  const call = (pathname, init) => runNodeHandler(handler, new Request(`${origin}${pathname}`, init));

  it("answers a sign-out with the anonymous view it answered before the account id existed", async () => {
    const challengeResponse = await call("/api/auth/challenge", { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ address: account.address, chainId: 1 }) });
    assert.equal(challengeResponse.status, 200);
    const challenge = await challengeResponse.json();
    const verifiedResponse = await call("/api/auth/verify", {
      method: "POST",
      headers: { origin, "content-type": "application/json", cookie: challengeResponse.headers.getSetCookie()[0].split(";")[0] },
      body: JSON.stringify({ message: challenge.message, signature: await account.signMessage({ message: challenge.message }) }),
    });
    assert.equal(verifiedResponse.status, 200, await verifiedResponse.clone().text());
    const sessionCookie = verifiedResponse.headers.getSetCookie()[0].split(";")[0];

    const signedOut = await call("/api/auth/logout", {
      method: "POST",
      headers: { origin, "content-type": "application/json", cookie: sessionCookie },
      body: JSON.stringify({}),
    });
    assert.equal(signedOut.status, 200, await signedOut.clone().text());
    const { requestId, ...reply } = await signedOut.json();
    assert.equal(typeof requestId, "string");
    // The sign-out reply, field for field as it was before the broker result grew
    // an `accountId`: the id scopes the audit row and is destructured back out
    // before the body is written.
    assert.deepEqual(reply, {
      version: 1,
      ok: true,
      authenticated: false,
      source: "unetwork",
      walletAddress: null,
      chainId: null,
      expiresAt: null,
      providerSession: null,
      upstreamRevoked: true,
    });
  });
});

describe("BFF origin policy", () => {
  it("allows both explicit loopback hostnames by default for local Vite use", () => {
    assert.deepEqual(configFromEnv({}).allowedOrigins, ["http://localhost:5173", "http://127.0.0.1:5173"]);
  });

  it("treats the environment flag as deployment intent, not as write approval", () => {
    // The flag alone only expresses intent. The source-controlled per-command
    // approval in the command registries is what decides whether a specific
    // write may reach the provider, so a stray environment value cannot enable
    // a command that was never approved in code.
    assert.equal(configFromEnv({}).providerWritesOptedIn, false);
    assert.equal(configFromEnv({ UNETWORK_LIVE_MUTATIONS: "1" }).providerWritesOptedIn, true);
  });

  it("normalizes exact origin entries and removes duplicates", () => {
    assert.deepEqual(
      normalizeAllowedOrigins(["http://localhost:5173", "http://localhost:5173"]),
      ["http://localhost:5173"],
    );
  });

  it("rejects wildcard, path-bearing, credential-bearing, and insecure public origins", () => {
    assert.throws(() => normalizeAllowedOrigins(["*"]), /BFF_ORIGIN_ALLOWLIST_INVALID/);
    assert.throws(() => normalizeAllowedOrigins(["http://localhost:5173/app"]), /BFF_ORIGIN_ALLOWLIST_INVALID/);
    assert.throws(() => normalizeAllowedOrigins(["https://user:pass@example.com"]), /BFF_ORIGIN_ALLOWLIST_INVALID/);
    assert.throws(() => normalizeAllowedOrigins(["http://dashboard.example"]), /BFF_ORIGIN_MUST_USE_HTTPS/);
  });

  it("fails closed before sending a JEV bearer to private or non-HTTPS endpoints", () => {
    assert.equal(safeTypesafeJevEndpoint("http://169.254.169.254/latest/meta-data"), undefined);
    assert.equal(safeTypesafeJevEndpoint("https://127.0.0.1/judge"), undefined);
    assert.equal(safeTypesafeJevEndpoint("https://[::ffff:127.0.0.1]/judge"), undefined);
    assert.equal(safeTypesafeJevEndpoint("https://127.0.0.1.nip.io/judge"), undefined);
    assert.equal(safeTypesafeJevEndpoint("https://jev.example.com/judge"), undefined);
  });

  it("bounds deployment timeout and response-size configuration", () => {
    const config = configFromEnv({
      BFF_MODE: "public",
      UNETWORK_ALLOWED_ORIGINS: "http://localhost:5173",
      UNETWORK_UPSTREAM_TIMEOUT_MS: "1500",
      UNETWORK_UPSTREAM_MAX_RESPONSE_BYTES: "2048",
    });
    assert.equal(config.upstreamTimeoutMs, 1500);
    assert.equal(config.maxResponseBytes, 2048);
    assert.throws(() => configFromEnv({ UNETWORK_ALLOWED_ORIGINS: "http://localhost:5173", UNETWORK_UPSTREAM_TIMEOUT_MS: "99" }), /BFF_UPSTREAM_TIMEOUT_INVALID/);
    assert.throws(() => configFromEnv({ UNETWORK_ALLOWED_ORIGINS: "http://localhost:5173", UNETWORK_UPSTREAM_MAX_RESPONSE_BYTES: "900" }), /BFF_UPSTREAM_MAX_RESPONSE_BYTES_INVALID/);
    assert.throws(() => createBffServer({ config: { mode: "disabled", allowedOrigins: ["http://localhost:5173"], upstreamTimeoutMs: 60001 } }), /BFF_UPSTREAM_TIMEOUT_INVALID/);
  });

  it("requires both parts of the encrypted session-store configuration", () => {
    assert.throws(() => createBffServer({
      env: { NODEHUB_SESSION_STORE_KEY: "a".repeat(64) },
      config: { mode: "disabled", allowedOrigins: ["http://localhost:5173"] },
    }), /WALLET_SESSION_STORAGE_CONFIG_INVALID/);
  });

  it("only enables demo sessions for loopback origins outside production", () => {
    assert.equal(configFromEnv({ NODE_ENV: "development", BFF_MODE: "fixture", BFF_DEMO_SESSION: "1", UNETWORK_ALLOWED_ORIGINS: "http://localhost:5173" }).demoSessionEnabled, true);
    assert.equal(configFromEnv({ BFF_MODE: "fixture", BFF_DEMO_SESSION: "1", UNETWORK_ALLOWED_ORIGINS: "http://localhost:5173" }).demoSessionEnabled, true);
    assert.equal(configFromEnv({ NODE_ENV: "staging", BFF_MODE: "fixture", BFF_DEMO_SESSION: "1", UNETWORK_ALLOWED_ORIGINS: "https://preview.example.com" }).demoSessionEnabled, false);
    assert.equal(configFromEnv({ NODE_ENV: "production", BFF_MODE: "fixture", BFF_DEMO_SESSION: "1", UNETWORK_ALLOWED_ORIGINS: "http://localhost:5173" }).demoSessionEnabled, false);
  });

  it("only enables the public demo for an explicit HTTPS live origin", () => {
    assert.equal(configFromEnv({ NODE_ENV: "production", BFF_MODE: "live", NODEHUB_PUBLIC_DEMO: "1", UNETWORK_ALLOWED_ORIGINS: "https://manage.unetworknodes.io" }).publicDemoEnabled, true);
    assert.equal(configFromEnv({ NODE_ENV: "production", BFF_MODE: "live", NODEHUB_PUBLIC_DEMO: "1", UNETWORK_ALLOWED_ORIGINS: "http://localhost:5173" }).publicDemoEnabled, false);
    assert.equal(configFromEnv({ NODE_ENV: "production", BFF_MODE: "fixture", NODEHUB_PUBLIC_DEMO: "1", UNETWORK_ALLOWED_ORIGINS: "https://manage.unetworknodes.io" }).publicDemoEnabled, false);
  });
});

describe("application envelope integrity", () => {
  it("binds the route and source IDs to the declared app route", () => {
    const valid = {
      version: 1,
      route: "/api/reference/bridge-config",
      state: "ok",
      data: bridgeFixture,
      sources: [{ id: "bridge.config", state: "ok" }],
    };
    assert.doesNotThrow(() => assertAppEnvelope(valid.route, valid));
    assert.throws(() => assertAppEnvelope(valid.route, { ...valid, route: "/api/reference/kyc-countries" }), /INVALID_SCHEMA_ROUTE_MISMATCH/);
    assert.throws(() => assertAppEnvelope(valid.route, { ...valid, sources: [{ id: "kyc.countries", state: "ok" }] }), /INVALID_SCHEMA_SOURCE_MAPPING/);
    assert.throws(() => assertAppEnvelope(valid.route, { ...valid, state: "unknown" }), /INVALID_SCHEMA_STATE/);
  });

  it("does not allow unavailable envelopes to carry data", () => {
    assert.throws(() => assertAppEnvelope("/api/reference/bridge-config", {
      version: 1,
      route: "/api/reference/bridge-config",
      state: "unavailable",
      data: bridgeFixture,
      sources: [{ id: "bridge.config", state: "unverified" }],
    }), /INVALID_SCHEMA_UNAVAILABLE_DATA/);
  });

  it("requires partial envelopes to carry data and forbids data on error envelopes", () => {
    assert.throws(() => assertAppEnvelope("/api/reference/bridge-config", {
      version: 1,
      route: "/api/reference/bridge-config",
      state: "partial",
      data: null,
      sources: [{ id: "bridge.config", state: "error" }],
    }), /INVALID_SCHEMA_PARTIAL_DATA/);
    assert.throws(() => assertAppEnvelope("/api/reference/bridge-config", {
      version: 1,
      route: "/api/reference/bridge-config",
      state: "error",
      data: bridgeFixture,
      sources: [{ id: "bridge.config", state: "error" }],
    }), /INVALID_SCHEMA_ERROR_DATA/);
  });
});

describe("upstream route safety", () => {
  it("only enables the two public routes whose live shape was captured", () => {
    assert.deepEqual(listVerifiedRoutes(), ["kyc.countries", "bridge.config"]);
    assert.equal(buildUpstreamUrl("bridge.config").toString(), "https://unityedge.io/api/v1/bridge/config");
    assert.throws(() => buildUpstreamUrl("rewards.balance"), /UPSTREAM_ROUTE_NOT_VERIFIED/);
    assert.throws(() => buildUpstreamUrl("auth.refresh"), /UPSTREAM_ROUTE_NOT_VERIFIED/);
    assert.throws(() => buildUpstreamUrl("auth.logout", { query: { scope: "global" } }), /UPSTREAM_ROUTE_NOT_VERIFIED/);
  });

  it("keeps every source-only RPC/function discovery disabled", () => {
    assert.ok(Object.keys(SOURCE_ONLY_UPSTREAM_ROUTES).length >= 50);
    for (const [routeId, route] of Object.entries(SOURCE_ONLY_UPSTREAM_ROUTES)) {
      assert.equal(getObservedRoute(routeId), route);
      assert.equal(route.enabled, false, routeId);
      assert.equal(route.method, "POST", routeId);
      assert.equal(route.origin, "api", routeId);
      assert.equal(listVerifiedRoutes().includes(routeId), false, routeId);
    }
  });

  it("records the discovered batch analytics request without enabling its unknown result", () => {
    const route = SOURCE_ONLY_UPSTREAM_ROUTES["license.analytics-by-licenses"];
    assert.match(route.requestShape, /p_license_ids: string\[\]/);
    assert.match(route.requestShape, /p_since: ISO date/);
    assert.match(route.responseShape, /Unknown RPC result/);
    assert.match(route.responseShape, /reward\/uptime semantics remain unknown/);
    assert.equal(route.enabled, false);
  });

  it("requires an owner derived from the session for owner-scoped routes", () => {
    assert.throws(() => buildUpstreamUrl("bridge.requests"), /UPSTREAM_ROUTE_NOT_VERIFIED/);
  });

  it("derives bridge owners from the session and rejects an injected owner", () => {
    const session = { subjectId: "subject-a", walletAddress: `0x${"A".repeat(40)}` };
    assert.equal(getObservedRoute("bridge.requests").ownerSource, "session");
    assert.equal(getObservedRoute("bridge.transit-assets").ownerSource, "session");
    assert.equal(resolveReadOwner("bridge.requests", { session }), `0x${"a".repeat(40)}`);
    assert.equal(resolveReadOwner("bridge.transit-assets", { session }), `0x${"a".repeat(40)}`);
    assert.throws(
      () => resolveReadOwner("bridge.requests", { owner: `0x${"b".repeat(40)}`, session }),
      { code: "CLIENT_SUBJECT_SELECTOR_NOT_ALLOWED" },
    );
    assert.throws(() => resolveReadOwner("bridge.requests", { session: { subjectId: "subject-a" } }), { code: "SESSION_OWNER_UNAVAILABLE" });
  });

  it("does not accept unresolved query placeholders", () => {
    assert.throws(() => buildUpstreamUrl("bridge.quote"), /UPSTREAM_ROUTE_NOT_VERIFIED/);
  });

  it("never calls fetch without an explicit verified contract", async () => {
    let called = false;
    const client = createVerifiedReadClient({ fetchImpl: async () => { called = true; } });
    await assert.rejects(() => client.read({ routeId: "rewards.balance" }), { code: "UPSTREAM_ROUTE_NOT_VERIFIED" });
    assert.equal(called, false);
  });

  it("rejects unsafe upstream timeout configuration", () => {
    assert.throws(() => createVerifiedReadClient({ timeoutMs: 0 }), /UPSTREAM_TIMEOUT_INVALID/);
    assert.throws(() => createVerifiedReadClient({ timeoutMs: 60_001 }), /UPSTREAM_TIMEOUT_INVALID/);
  });

  it("validates and forwards only an explicitly enabled read contract", async () => {
    const fetchCalls = [];
    const client = createVerifiedReadClient({
      fetchImpl: async (url, options) => {
        fetchCalls.push({ url: String(url), options });
        return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
      },
      routeContracts: {
        "bridge.config": { method: "GET", readOnly: true, validate: (body) => { if (body.ok !== true) throw new Error("invalid"); } },
      },
    });

    // This test uses a local explicit contract override without changing the
    // default registry. It documents the exact gate required before enabling a
    // real capture-backed route.
    const result = await client.read({ routeId: "bridge.config", accessToken: "redacted-test-token" });
    assert.deepEqual(result.body, { ok: true });
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0].url, "https://unityedge.io/api/v1/bridge/config");
    assert.equal(fetchCalls[0].options.headers.authorization, "Bearer redacted-test-token");
  });

  it("requires a response validator before any route can be enabled", async () => {
    const client = createVerifiedReadClient({
      fetchImpl: async () => new Response(JSON.stringify(bridgeFixture), { status: 200 }),
      routeContracts: { "bridge.config": { method: "GET", readOnly: true } },
    });
    await assert.rejects(() => client.read({ routeId: "bridge.config" }), { code: "UPSTREAM_RESPONSE_SCHEMA_REQUIRED" });
  });

  it("rejects a contract whose method differs from the observed route", async () => {
    const client = createVerifiedReadClient({
      fetchImpl: async () => new Response(JSON.stringify(bridgeFixture), { status: 200 }),
      routeContracts: { "bridge.config": { method: "POST", readOnly: true, validate: assertBridgeConfig, buildRequest: () => ({ body: "{}" }) } },
    });
    await assert.rejects(() => client.read({ routeId: "bridge.config" }), { code: "UPSTREAM_METHOD_CONTRACT_MISMATCH" });
  });

  it("rejects an upstream response that fails the verified schema", async () => {
    const client = createVerifiedReadClient({
      fetchImpl: async () => new Response(JSON.stringify({ unexpected: true }), { status: 200 }),
      routeContracts: { "bridge.config": { method: "GET", readOnly: true, validate: assertBridgeConfig } },
    });
    await assert.rejects(() => client.read({ routeId: "bridge.config" }), { code: "UPSTREAM_SCHEMA_INVALID" });
  });

  it("bounds upstream response size before accepting JSON", async () => {
    const client = createVerifiedReadClient({
      maxResponseBytes: 1024,
      fetchImpl: async () => new Response(JSON.stringify({ chains: [], padding: "x".repeat(2048) }), { status: 200 }),
      routeContracts: { "bridge.config": { method: "GET", readOnly: true, validate: assertBridgeConfig } },
    });
    await assert.rejects(() => client.read({ routeId: "bridge.config" }), { code: "UPSTREAM_RESPONSE_TOO_LARGE" });
  });

  it("rejects an oversized declared response before reading its body", async () => {
    const client = createVerifiedReadClient({
      fetchImpl: async () => new Response("{}", { status: 200, headers: { "content-length": "2048" } }),
      maxResponseBytes: 1024,
      routeContracts: { "bridge.config": { method: "GET", readOnly: true, validate: assertBridgeConfig } },
    });
    await assert.rejects(() => client.read({ routeId: "bridge.config" }), { code: "UPSTREAM_RESPONSE_TOO_LARGE" });
  });

  it("preserves redacted upstream error categories", async () => {
    const unauthorized = createVerifiedReadClient({
      fetchImpl: async () => new Response("{}", { status: 401 }),
      routeContracts: { "bridge.config": { method: "GET", readOnly: true, validate: assertBridgeConfig } },
    });
    await assert.rejects(() => unauthorized.read({ routeId: "bridge.config" }), { code: "UPSTREAM_HTTP_401", status: 401 });

    const malformed = createVerifiedReadClient({
      fetchImpl: async () => new Response("not-json", { status: 200 }),
      routeContracts: { "bridge.config": { method: "GET", readOnly: true, validate: assertBridgeConfig } },
    });
    await assert.rejects(() => malformed.read({ routeId: "bridge.config" }), { code: "UPSTREAM_INVALID_JSON", status: 502 });
  });

  it("preserves the complete upstream HTTP error matrix without retrying", async () => {
    for (const status of [401, 403, 404, 409, 429, 500, 502, 503]) {
      let calls = 0;
      const client = createVerifiedReadClient({
        fetchImpl: async () => {
          calls += 1;
          return new Response("{}", { status });
        },
        routeContracts: { "bridge.config": { method: "GET", readOnly: true, validate: assertBridgeConfig } },
      });

      await assert.rejects(
        () => client.read({ routeId: "bridge.config" }),
        (error) => error.code === `UPSTREAM_HTTP_${status}` && error.status === (status >= 500 ? 502 : status),
      );
      assert.equal(calls, 1, `unexpected retry for ${status}`);
    }
  });

  it("maps timeout and network failures to stable redacted categories", async () => {
    const timeout = createVerifiedReadClient({
      fetchImpl: async () => { throw new DOMException("aborted", "AbortError"); },
      routeContracts: { "bridge.config": { method: "GET", readOnly: true, validate: assertBridgeConfig } },
    });
    await assert.rejects(() => timeout.read({ routeId: "bridge.config" }), { code: "UPSTREAM_TIMEOUT", status: 504 });

    const network = createVerifiedReadClient({
      fetchImpl: async () => { throw new Error("socket details must not cross the boundary"); },
      routeContracts: { "bridge.config": { method: "GET", readOnly: true, validate: assertBridgeConfig } },
    });
    await assert.rejects(() => network.read({ routeId: "bridge.config" }), { code: "UPSTREAM_NETWORK_ERROR", status: 502 });
  });

  it("accepts only an internal-format correlation id", async () => {
    const client = createVerifiedReadClient({
      fetchImpl: async () => new Response(JSON.stringify(bridgeFixture), { status: 200, headers: { "content-type": "application/json" } }),
      routeContracts: { "bridge.config": { method: "GET", readOnly: true, validate: assertBridgeConfig } },
    });
    await assert.rejects(() => client.read({ routeId: "bridge.config", requestId: "external-selector" }), { code: "UPSTREAM_REQUEST_ID_INVALID", status: 400 });
    const result = await client.read({ routeId: "bridge.config", requestId: "00000000-0000-4000-8000-000000000000" });
    assert.equal(result.status, 200);
  });
});

describe("captured authenticated read contracts", () => {
  it("keeps every non-empty captured read disabled until its route is explicitly enabled", () => {
    for (const [routeId, validator] of Object.entries(OBSERVED_ROUTE_VALIDATORS)) {
      const contract = getAuthenticatedReadContract(routeId);
      const observed = getObservedRoute(routeId);
      assert.ok(contract, routeId);
      assert.ok(observed, routeId);
      assert.equal(observed.enabled, false, routeId);
      assert.equal(contract.method, observed.method, routeId);
      assert.equal(contract.readOnly, true, routeId);
      assert.equal(contract.validate, validator, routeId);
      if (observed.method === "POST") assert.equal(typeof contract.buildRequest, "function", routeId);
    }

    for (const routeId of ["licenses.activation-credit-transactions", "licenses.ban-list"]) {
      assert.equal(getObservedRoute(routeId).enabled, false, routeId);
      assert.equal(AUTHENTICATED_READ_CONTRACTS[routeId].readOnly, true, routeId);
    }
  });

  it("reproduces the captured bootstrap request bodies without credentials", () => {
    assert.deepEqual(
      getAuthenticatedReadContract("rewards.allocations").buildRequest({}).body,
      JSON.stringify({ skip: 0, take: 20 }),
    );
    assert.deepEqual(
      getAuthenticatedReadContract("licenses.list").buildRequest({}).body,
      JSON.stringify({ role: "uno", page: 1, pageSize: 20, enabled: true, skip: 0, take: 20 }),
    );
    assert.deepEqual(
      getAuthenticatedReadContract("rewards.daily-statistics").buildRequest({}).body,
      JSON.stringify({ scope: "all" }),
    );
    assert.deepEqual(
      getAuthenticatedReadContract("statistics.incentives-by-hour").buildRequest({ query: { endDate: "2026-09-12" } }).body,
      JSON.stringify({ endDate: "2026-09-12", scope: "all" }),
    );
    assert.deepEqual(
      getAuthenticatedReadContract("statistics.incentives-by-hour").buildRequest({ query: { startDate: "2026-09-12", endDate: "2026-09-12" } }).body,
      JSON.stringify({ endDate: "2026-09-12", startDate: "2026-09-12", scope: "all" }),
    );
    assert.deepEqual(
      JSON.parse(getAuthenticatedReadContract("statistics.license-performance").buildRequest({}).body),
      { sort: "ups_all", dir: "desc", ungrouped: false, pageLimit: 25, pageOffset: 0 },
    );

    const licenseId = "fixture-license-1";
    assert.deepEqual(
      JSON.parse(getAuthenticatedReadContract("license.analytics-by-license").buildRequest({ licenseId, query: { startDate: "2026-01-01", endDate: "2026-09-12" } }).body),
      { licenseId, startDate: "2026-01-01", endDate: "2026-09-12" },
    );
    assert.deepEqual(
      JSON.parse(getAuthenticatedReadContract("statistics.license-daily").buildRequest({ licenseId, query: { startDate: "2020-01-01", endDate: "2026-09-12" } }).body),
      { licenseId, startDate: "2020-01-01", endDate: "2026-09-12" },
    );
    assert.deepEqual(
      JSON.parse(getAuthenticatedReadContract("statistics.license-events").buildRequest({ licenseId, day: "2026-09-12" }).body),
      { licenseId, day: "2026-09-12" },
    );
    assert.deepEqual(
      JSON.parse(getAuthenticatedReadContract("licenses.settings").buildRequest({ licenseId }).body),
      { licenseId },
    );
    assert.deepEqual(
      JSON.parse(getAuthenticatedReadContract("licenses.activation-credit-transactions").buildRequest({}).body),
      { skip: 0, take: 20 },
    );
    assert.deepEqual(
      JSON.parse(getAuthenticatedReadContract("licenses.ban-list").buildRequest({}).body),
      { p_page: 1, p_page_size: 20, p_sort_order: "desc" },
    );
    assert.deepEqual(
      JSON.parse(getAuthenticatedReadContract("lease.id-by-license").buildRequest({ licenseId }).body),
      { licenseid: licenseId },
    );
    assert.deepEqual(
      JSON.parse(getAuthenticatedReadContract("messaging.eligibility").buildRequest({ licenseId, role: "uno" }).body),
      { p_license_id: licenseId, p_role: "uno" },
    );
    assert.deepEqual(
      JSON.parse(getAuthenticatedReadContract("messaging.conversation-for-lease").buildRequest({ leaseId: "fixture-lease-1" }).body),
      { p_lease_id: "fixture-lease-1" },
    );
    assert.deepEqual(
      JSON.parse(getAuthenticatedReadContract("messaging.conversations").buildRequest({}).body),
      {},
    );
    assert.deepEqual(
      JSON.parse(getAuthenticatedReadContract("licenses.active-leases-by-ulo").buildRequest({ uloUserId: "fixture-ulo-user-1" }).body),
      { uloUserId: "fixture-ulo-user-1" },
    );

    const owner = `0x${"a".repeat(40)}`;
    assert.deepEqual(
      JSON.parse(getAuthenticatedReadContract("bridge.transit-assets").buildRequest({ owner }).body),
      { p_wallet_address: owner, p_chain_id: 1 },
    );
    assert.throws(() => getAuthenticatedReadContract("bridge.transit-assets").buildRequest({}), /UPSTREAM_OWNER_MUST_BE_DERIVED_FROM_SESSION/);
  });
});

describe("authentication contract gate and subject boundary", () => {
  it("keeps wallet authentication unverified until every required evidence item is explicit", () => {
    const status = authContractStatus({
      web3_exchange_capture: true,
      refresh_rotation_verified: true,
      logout_revocation_verified: true,
    });

    assert.equal(status.verified, false);
    assert.deepEqual(status.missing, AUTH_CONTRACT_REQUIREMENTS.filter((key) => ![
      "web3_exchange_capture",
      "refresh_rotation_verified",
      "logout_revocation_verified",
    ].includes(key)));
    assert.throws(() => assertAuthContractReady({}), (error) => {
      assert.equal(error.code, "AUTH_CONTRACT_UNVERIFIED");
      assert.deepEqual(error.missing, AUTH_CONTRACT_REQUIREMENTS);
      return true;
    });
  });

  it("accepts a complete synthetic evidence register without enabling a route", () => {
    const evidence = Object.fromEntries(AUTH_CONTRACT_REQUIREMENTS.map((key) => [key, true]));
    assert.deepEqual(authContractStatus(evidence), { verified: true, missing: [] });
    assert.deepEqual(assertAuthContractReady(evidence), { verified: true, missing: [] });
    assert.equal(listVerifiedRoutes().includes("auth.web3"), false);
  });

  it("keeps the observed provider-audience gaps explicit", () => {
    const status = authContractStatus({
      challenge_issuance_verified: true,
      web3_exchange_capture: true,
      domain_uri_binding_verified: true,
      chain_policy_verified: true,
      access_token_scheme_verified: true,
      token_expiry_verified: true,
      refresh_rotation_verified: true,
      logout_revocation_verified: true,
      session_subject_binding_verified: true,
      bridge_access_policy_verified: true,
    });

    assert.equal(status.verified, false);
    assert.deepEqual(status.missing, [
      "siwe_nonce_and_replay_verified",
      "signature_wallet_types_verified",
      "captcha_policy_verified",
      "auth_transport_policy_verified",
      "session_cookie_design_approved",
    ]);
  });

  it("derives a normalized owner only from a valid internal session subject", () => {
    const session = { subjectId: "subject-a", walletAddress: `0x${"A".repeat(40)}` };
    assert.deepEqual(assertSessionSubject(session), {
      subjectId: "subject-a",
      walletAddress: `0x${"a".repeat(40)}`,
    });
    assert.equal(deriveOwnerFromSession(session), `0x${"a".repeat(40)}`);
    assert.throws(() => deriveOwnerFromSession({ subjectId: "subject-a" }), { code: "SESSION_OWNER_UNAVAILABLE" });
    assert.throws(() => assertSessionSubject({ subjectId: "subject-a", walletAddress: "REDACTED" }), { code: "SESSION_WALLET_INVALID" });
  });

  it("rejects a resource that is not bound to the authenticated subject", () => {
    const session = { subjectId: "subject-a", walletAddress: `0x${"a".repeat(40)}` };
    assert.doesNotThrow(() => assertSubjectMatches(session, { subjectId: "subject-a", walletAddress: `0x${"A".repeat(40)}` }));
    assert.throws(() => assertSubjectMatches(session, { subjectId: "subject-b" }), { code: "SESSION_SUBJECT_MISMATCH" });
    assert.throws(() => assertSubjectMatches(session, { subjectId: "subject-a", walletAddress: `0x${"b".repeat(40)}` }), { code: "SESSION_SUBJECT_MISMATCH" });
    assert.throws(() => assertSubjectMatches(session, { walletAddress: `0x${"a".repeat(40)}` }), { code: "SESSION_SUBJECT_BINDING_UNVERIFIED" });
    assert.throws(() => assertSubjectMatches(session, { subjectId: "subject-a" }), { code: "SESSION_SUBJECT_MISMATCH" });
  });
});

describe("future server-side session cookie policy", () => {
  it("serializes an opaque __Host- cookie with non-weakening attributes", () => {
    const header = serializeSessionCookie("opaque-session-handle");
    assert.match(header, new RegExp(`^${SESSION_COOKIE_NAME}=opaque-session-handle`));
    assert.match(header, /Path=\//);
    assert.match(header, /HttpOnly/);
    assert.match(header, /Secure/);
    assert.match(header, /SameSite=Lax/);
    assert.match(header, new RegExp(`Max-Age=${SESSION_COOKIE_MAX_AGE_SECONDS}`));
    assert.doesNotMatch(header, /Domain=/i);
    assert.equal(parseSessionCookie(header), "opaque-session-handle");
  });

  it("fails closed for unsafe values, invalid lifetimes, and duplicate cookies", () => {
    assert.throws(() => serializeSessionCookie("bad;value"), { code: "SESSION_COOKIE_VALUE_INVALID" });
    assert.throws(() => serializeSessionCookie("opaque", { maxAgeSeconds: 0 }), { code: "SESSION_COOKIE_MAX_AGE_INVALID" });
    assert.throws(() => parseSessionCookie(`${SESSION_COOKIE_NAME}=one; ${SESSION_COOKIE_NAME}=two`), { code: "SESSION_COOKIE_DUPLICATE" });
    assert.throws(() => parseSessionCookie(`${SESSION_COOKIE_NAME}=%`), { code: "SESSION_COOKIE_VALUE_INVALID" });
    assert.equal(parseSessionCookie("other=value"), null);
  });

  it("clears the same cookie with the same hardened policy", () => {
    const header = clearSessionCookie();
    assert.match(header, new RegExp(`^${SESSION_COOKIE_NAME}=`));
    assert.match(header, /Path=\//);
    assert.match(header, /HttpOnly/);
    assert.match(header, /Secure/);
    assert.match(header, /SameSite=Lax/);
    assert.match(header, /Max-Age=0/);
    assert.match(header, /Expires=Thu, 01 Jan 1970 00:00:00 GMT/);
  });
});

describe("captured public schemas", () => {
  it("validates redacted bridge configuration fixtures", () => {
    assert.equal(assertBridgeConfig(bridgeFixture).chains.length, 2);
  });

  it("validates redacted KYC country fixtures", () => {
    assert.equal(assertKycCountries(kycFixture).countries.length, 2);
  });

  it("rejects impossible chain and lease percentage values", () => {
    assert.throws(
      () => assertBridgeConfig({ chains: [{ ...bridgeFixture.chains[0], chainId: 1.5 }] }),
      /INVALID_SCHEMA_CHAIN_ID/,
    );
    assert.throws(
      () => assertLicenseSettings([{ ...authenticatedFixture.licenses.settings[0], leaseDefaultSharePercentage: 101 }]),
      /INVALID_SCHEMA_LICENSE_SETTINGS_SHARE_PERCENTAGE/,
    );
    assert.throws(
      () => assertLeaseDetails({ ...authenticatedFixture.licenses.leaseDetails, minUptimePercentage: -1 }),
      /INVALID_SCHEMA_LEASE_MIN_UPTIME_PERCENTAGE/,
    );
  });
});

describe("captured authenticated read shapes", () => {
  it("validates every live-observed read shape against a synthetic fixture", () => {
    const cases = [
      ["rewards.balance", authenticatedFixture.rewards.balance],
      ["rewards.allocations", authenticatedFixture.rewards.allocations],
      ["rewards.allocations-summary", authenticatedFixture.rewards.allocationsSummary],
      ["rewards.withdrawals", authenticatedFixture.rewards.withdrawals],
      ["rewards.daily-statistics", authenticatedFixture.rewards.dailyStatistics],
      ["statistics.incentives-by-hour", authenticatedFixture.statistics.incentivesByHour],
      ["statistics.withdrawals-summary", authenticatedFixture.statistics.withdrawalsSummary],
      ["statistics.fleet-summary", authenticatedFixture.statistics.fleetSummary],
      ["statistics.license-daily", authenticatedFixture.statistics.licenseDaily],
      ["statistics.license-events", authenticatedFixture.statistics.licenseEvents],
      ["statistics.license-performance", authenticatedFixture.statistics.licensePerformance],
      ["licenses.groups", authenticatedFixture.licenses.groups],
      ["licenses.list", authenticatedFixture.licenses.list],
      ["license.analytics-by-license", authenticatedFixture.licenses.analyticsByLicense],
      ["licenses.settings", authenticatedFixture.licenses.settings],
      ["lease.id-by-license", authenticatedFixture.licenses.leaseDetails],
      ["licenses.ids", authenticatedFixture.licenses.ids],
      ["licenses.activation-credits", authenticatedFixture.licenses.activationCredits],
      ["licenses.activation-credit-transactions", authenticatedFixture.licenses.activationCreditTransactions],
      ["licenses.ban-list", authenticatedFixture.licenses.banList],
      ["licenses.uno-summary", authenticatedFixture.licenses.summary],
      ["kyc.status", authenticatedFixture.kyc],
      ["wallet.settings", authenticatedFixture.wallet],
      ["messaging.conversations", authenticatedFixture.messaging],
      ["messaging.eligibility", authenticatedFixture.messagingDetail.eligibility],
      ["messaging.conversation-for-lease", authenticatedFixture.messagingDetail.conversationForLease],
      ["messaging.opt-in", authenticatedFixture.messagingOptIn],
      ["bridge.transit-assets", authenticatedFixture.bridge.transitAssets],
      ["bridge.quote", authenticatedFixture.bridge.quote],
      ["bridge.requests", authenticatedFixture.bridge.requests],
      ["licenses.active-leases-by-ulo", authenticatedFixture.licenses.activeLeasesByUlo],
    ];

    for (const [routeId, body] of cases) {
      assert.doesNotThrow(() => assertObservedRouteShape(routeId, body), routeId);
    }
  });

  it("accepts nullable performance aliases and rejects invalid daily metrics", () => {
    const performanceRow = { ...authenticatedFixture.statistics.licensePerformance[0], alias: null };
    assert.doesNotThrow(() => assertObservedRouteShape("statistics.license-performance", [performanceRow]));

    const dailyRow = authenticatedFixture.statistics.licenseDaily[0];
    assert.throws(
      () => assertObservedRouteShape("statistics.license-daily", [{ ...dailyRow, uptime: 1.1 }]),
      /INVALID_SCHEMA_STATISTICS_LICENSE_DAILY_UPTIME/,
    );
    assert.throws(
      () => assertObservedRouteShape("statistics.license-daily", [{ ...dailyRow, buckets: ["ok", 3] }]),
      /INVALID_SCHEMA_STATISTICS_LICENSE_DAILY_BUCKETS/,
    );
  });

  it("accepts null task metadata while rejecting scalar or array metadata", () => {
    const allocation = authenticatedFixture.rewards.allocations[0];
    assert.doesNotThrow(() => assertObservedRouteShape("rewards.allocations", [{ ...allocation, taskMetadata: null }]));
    assert.doesNotThrow(() => assertObservedRouteShape("rewards.allocations", [{ ...allocation, taskMetadata: undefined }]));
    assert.doesNotThrow(() => assertObservedRouteShape("rewards.allocations", [{ ...allocation, taskMetadata: { source: "provider" } }]));
    assert.throws(() => assertObservedRouteShape("rewards.allocations", [{ ...allocation, taskMetadata: "unexpected" }]), /INVALID_SCHEMA_ALLOCATION_TASK_METADATA/);
    assert.throws(() => assertObservedRouteShape("rewards.allocations", [{ ...allocation, taskMetadata: [] }]), /INVALID_SCHEMA_ALLOCATION_TASK_METADATA/);
  });

  it("does not pretend incomplete license detail or empty-only contracts are complete", () => {
    assert.throws(() => assertObservedRouteShape("statistics.license-events", [{}]), /ROW_SCHEMA_NOT_CAPTURED/);
    assert.throws(() => assertObservedRouteShape("license.groups-single", []), /OBSERVED_ROUTE_SCHEMA_NOT_CAPTURED/);
    assert.throws(() => assertObservedRouteShape("licenses.activation-credit-transactions", [{}]), /ROW_SCHEMA_NOT_CAPTURED/);
    assert.throws(() => assertObservedRouteShape("licenses.ban-list", [{}]), /ROW_SCHEMA_NOT_CAPTURED/);
  });

  it("keeps the synthetic fixture free of live credential and account markers", () => {
    const serialized = JSON.stringify(authenticatedFixture);
    assert.doesNotMatch(serialized, /0x[a-f0-9]{40}/i);
    assert.doesNotMatch(serialized, /eyJ[a-zA-Z0-9_-]{10,}\./);
    assert.doesNotMatch(serialized, /BEGIN [A-Z ]*PRIVATE KEY/);
    assert.doesNotMatch(serialized, /Authorization/i);
  });

  it("normalizes sensitive reads before they can cross the BFF boundary", () => {
    const kyc = normalizeKycStatus({ ...authenticatedFixture.kyc, verifiedAddress: "REDACTED", verifiedName: "REDACTED", failureReason: "provider detail" });
    const wallet = normalizeWalletSettings(authenticatedFixture.wallet);
    const conversations = normalizeMessagingConversations(authenticatedFixture.messaging.map((row) => ({ ...row, lastMessageBody: "REDACTED" })));
    const analytics = normalizeLicenseAnalyticsByLicense(authenticatedFixture.licenses.analyticsByLicense);
    const licenseSettings = normalizeLicenseSettings(authenticatedFixture.licenses.settings);
    const leaseDetails = normalizeLeaseDetails(authenticatedFixture.licenses.leaseDetails);
    const eligibility = normalizeMessagingEligibility(authenticatedFixture.messagingDetail.eligibility);
    const conversationForLease = normalizeMessagingConversationForLease(authenticatedFixture.messagingDetail.conversationForLease);
    const withdrawals = normalizeRewardsWithdrawals(authenticatedFixture.rewards.withdrawals);
    const bridge = normalizeBridgeRequests(authenticatedFixture.bridge.requests);

    assert.equal("verifiedAddress" in kyc, false);
    assert.equal("verifiedName" in kyc, false);
    assert.equal("failureReason" in kyc, false);
    assert.equal("walletAddress" in wallet, false);
    assert.equal("licenseAlias" in conversations[0], false);
    assert.equal("lastMessageBody" in conversations[0], false);
    assert.equal("licenseId" in licenseSettings, false);
    assert.equal("leaseCode" in leaseDetails, false);
    assert.equal("activeLeaseId" in eligibility[0], false);
    assert.equal("conversationId" in eligibility[0], false);
    assert.equal("unoUserId" in conversationForLease, false);
    assert.equal("uloUserId" in conversationForLease, false);
    assert.equal(analytics[0].uptime, 0.75);
    assert.equal("request" in withdrawals[0], false);
    assert.equal("quote" in withdrawals[0], false);
    assert.equal("srcTxHash" in bridge[0], false);
  });
});

describe("public BFF reads", () => {
  let server;
  let baseUrl;
  const calls = [];

  before(async () => {
    server = createBffServer({
      config: { mode: "public", allowedOrigins: ["http://localhost:5173"] },
      upstreamFetch: async (url, options) => {
        calls.push({ url: String(url), options });
        if (String(url).endsWith("/bridge/config")) {
          return new Response(JSON.stringify(bridgeFixture), { status: 200 });
        }
        if (String(url).endsWith("/kyc_countries")) {
          return new Response(JSON.stringify(kycFixture), { status: 200 });
        }
        return new Response("{}", { status: 404 });
      },
    });
    baseUrl = await start(server);
  });

  after(async () => {
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  });

  it("returns schema-validated bridge configuration without a client token", async () => {
    const response = await fetch(`${baseUrl}/api/reference/bridge-config`);
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.state, "ok");
    assert.equal(body.sources[0].state, "ok");
    assert.equal(body.data.chains.length, 2);
    assert.equal(calls.at(-1).options.headers.authorization, undefined);
    assert.equal(calls.at(-1).options.headers["x-request-id"], body.requestId);
  });

  it("returns schema-validated KYC country reference data", async () => {
    const response = await fetch(`${baseUrl}/api/reference/kyc-countries`);
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.state, "ok");
    assert.equal(body.data.countries.length, 2);
  });
});

describe("synthetic fixture BFF reads", () => {
  let server;
  let baseUrl;

  before(async () => {
    server = createBffServer({
      config: { mode: "fixture", allowedOrigins: ["http://localhost:5173"] },
      upstreamFetch: async () => { throw new Error("fixture mode must not call upstream"); },
    });
    baseUrl = await start(server);
  });

  after(async () => {
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  });

  it("serves the UI through a server-side synthetic dashboard envelope", async () => {
    const response = await fetch(`${baseUrl}/api/dashboard/summary`);
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.state, "ok");
    assert.equal(body.reason, "synthetic_fixture");
    assert.equal(body.data.source, "synthetic-fixture");
    assert.equal(body.data.token.symbol, null);
    assert.equal(body.data.token.decimals, null);
    assert.equal("verifiedAddress" in body.data, false);
    assert.equal("walletAddress" in body.data, false);
    assert.deepEqual(body.sources.map((source) => source.id), [
      "rewards.balance",
      "rewards.allocations-summary",
      "rewards.daily-statistics",
      "licenses.uno-summary",
      "bridge.transit-assets",
      "bridge.requests",
      "rewards.withdrawals",
      "bridge.config",
    ]);
  });

  it("keeps bridge quote and request projections bound to the bridge route", async () => {
    const response = await fetch(`${baseUrl}/api/bridge`);
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.state, "ok");
    assert.deepEqual(body.sources.map((source) => source.id), [
      "bridge.config",
      "bridge.transit-assets",
      "bridge.requests",
    ]);
    assert.equal(typeof body.data.quote.sampledAt, "string");
    assert.ok(Array.isArray(body.data.requests));
  });

  it("keeps normalized account and messaging data free of sensitive fields", async () => {
    const response = await fetch(`${baseUrl}/api/account/status`);
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.data.source, "synthetic-fixture");
    assert.equal("walletAddress" in body.data.wallet, false);
    assert.equal(body.data.optedIn, true);
    assert.equal(body.data.messaging.conversationCount, 1);
    assert.equal("licenseAlias" in body.data.messaging, false);
    assert.equal("lastMessageBody" in body.data.messaging, false);
  });

  it("exposes every staged read through the same BFF boundary", async () => {
    for (const pathname of ["/api/rewards/allocations", "/api/rewards/withdrawals", "/api/licenses", "/api/bridge", "/api/statistics"]) {
      const response = await fetch(`${baseUrl}${pathname}`);
      const body = await response.json();
      assert.equal(response.status, 200, pathname);
      assert.equal(body.state, "ok", pathname);
      assert.equal(body.data.source, "synthetic-fixture", pathname);
    }
  });

  it("serves every application read route with a safe fixture projection", async () => {
    const forbiddenFields = [
      "walletAddress",
      "ownerId",
      "userId",
      "unoUserId",
      "uloUserId",
      "licenseId",
      "nodeId",
      "leaseId",
      "leaseCode",
      "conversationId",
      "messageBody",
      "srcTxHash",
      "verifiedAddress",
      "verifiedName",
      "residenceCountry",
      "failureReason",
      "settlement",
    ];

    for (const pathname of Object.keys(APP_READ_ROUTES)) {
      const response = await fetch(`${baseUrl}${pathname}`);
      const body = await response.json();
      if (["/api/licenses/history", "/api/licenses/owner-rewards", "/api/licenses/management", "/api/statistics/earning-licenses", "/api/statistics/fleet-performance"].includes(pathname)) {
        assert.equal(response.status, 503);
        assert.equal(body.state, "unavailable");
        assert.equal(body.reason, "real_account_required");
        assert.equal(body.data, null);
        assert.doesNotThrow(() => assertAppEnvelope(pathname, body));
        continue;
      }
      assert.equal(response.status, 200, pathname);
      assert.doesNotThrow(() => assertAppEnvelope(pathname, body), pathname);
      assert.equal(body.state, "ok", pathname);
      if (pathname.startsWith("/api/reference/")) {
        assert.equal(body.reason, undefined, pathname);
      } else {
        assert.equal(body.data.source, "synthetic-fixture", pathname);
      }
      const serialized = JSON.stringify(body.data);
      for (const field of forbiddenFields) {
        // The Tasks license column reads the allocation's own license id.
        // Wallet, user, node, and lease identifiers stay off this projection.
        if ((pathname === "/api/rewards/allocations" || pathname === "/api/rewards/task-allocations") && field === "licenseId") continue;
        assert.equal(serialized.includes(`\"${field}\"`), false, `${pathname} leaked ${field}`);
      }
      if (pathname === "/api/rewards/allocations") {
        assert.ok(Array.isArray(body.data.allocations));
        for (const row of body.data.allocations) {
          assert.equal(typeof row.licenseId === "string" || row.licenseId === null, true);
          assert.equal("userId" in row, false);
          assert.equal("nodeId" in row, false);
          assert.equal("licenseLeaseId" in row, false);
        }
      }
    }
  });
});

describe("fixture demo session guard", () => {
  let localServer;
  let externalServer;
  let localBaseUrl;
  let externalBaseUrl;

  before(async () => {
    localServer = createBffServer({ config: { mode: "fixture", demoSessionEnabled: true, allowedOrigins: ["http://localhost:5173"] }, upstreamFetch: async () => { throw new Error("fixture mode must not call upstream"); } });
    externalServer = createBffServer({ config: { mode: "fixture", demoSessionEnabled: true, allowedOrigins: ["https://preview.example.com"] }, upstreamFetch: async () => { throw new Error("fixture mode must not call upstream"); } });
    [localBaseUrl, externalBaseUrl] = await Promise.all([start(localServer), start(externalServer)]);
  });

  after(async () => {
    await Promise.all([
      new Promise((resolve, reject) => localServer.close(error => error ? reject(error) : resolve())),
      new Promise((resolve, reject) => externalServer.close(error => error ? reject(error) : resolve())),
    ]);
  });

  it("returns an explicitly synthetic demo session on loopback", async () => {
    const response = await fetch(`${localBaseUrl}/api/session`, { headers: { origin: "http://localhost:5173" } });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.reason, "demo_session");
    assert.equal(body.data.source, "synthetic-fixture");
    assert.equal(body.data.authenticated, true);
    assert.equal(body.data.demo, true);
  });

  it("does not expose a demo session to an external request host", async () => {
    const response = await fetch(`${externalBaseUrl}/api/session`, { headers: { origin: "https://preview.example.com", host: "preview.example.com" } });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.reason, "synthetic_fixture");
    assert.equal(body.data.source, "synthetic-fixture");
    assert.equal(body.data.authenticated, false);
    assert.equal(body.data.demo, undefined);
  });

  it("exercises the populated messaging fixture without enabling a provider write", async () => {
    const readResponse = await fetch(`${localBaseUrl}/api/licenses/messaging?licenseId=fixture-license-1&page=1`, { headers: { origin: "http://localhost:5173" } });
    const readBody = await readResponse.json();
    assert.equal(readResponse.status, 200);
    assert.equal(readBody.route, "/api/licenses/messaging");
    assert.equal(readBody.data.source, "synthetic-fixture");
    assert.equal(readBody.data.licenseId, "fixture-license-1");
    assert.equal(readBody.data.conversation.messages.length, 1);
    assert.match(readBody.data.conversation.messages[0].body, /my node went offline/);
    assert.doesNotMatch(readBody.data.conversation.messages[0].body, /REDACTED/);
    assert.equal(readBody.data.conversation.unreadCount, 1);
    for (const secret of ["fixture-lease-code", "fixture-conversation-1", "fixture-uno-user-1", "fixture-ulo-user-1"]) assert.doesNotMatch(JSON.stringify(readBody), new RegExp(secret));

    const previewResponse = await fetch(`${localBaseUrl}/api/licenses/messaging/send/preview`, {
      method: "POST",
      headers: { origin: "http://localhost:5173", "content-type": "application/json" },
      body: JSON.stringify({ licenseId: "fixture-license-1", page: 1, body: "Preview only" }),
    });
    const previewBody = await previewResponse.json();
    assert.equal(previewResponse.status, 200);
    assert.equal(previewBody.ok, true);
    assert.equal(previewBody.liveAccepted, false);
    assert.equal(previewBody.messageLength, "Preview only".length);

    const confirmResponse = await fetch(`${localBaseUrl}/api/licenses/messaging/send/confirm`, {
      method: "POST",
      headers: { origin: "http://localhost:5173", "content-type": "application/json" },
      body: JSON.stringify({ confirmationId: previewBody.confirmationId }),
    });
    const confirmBody = await confirmResponse.json();
    assert.equal(confirmResponse.status, 503);
    assert.equal(confirmBody.error.code, "LIVE_MESSAGING_NOT_ACCEPTED");
  });

  it("prepares bounded, synthetic-context drafts without exposing upstream identifiers", async () => {
    const headers = { origin: "http://localhost:5173" };
    const draftResponse = await fetch(`${localBaseUrl}/api/licenses/messaging/assist/draft?licenseId=fixture-license-1&page=1`, { headers });
    const draftBody = await draftResponse.json();
    assert.equal(draftResponse.status, 200);
    assert.equal(draftBody.route, "/api/licenses/messaging/assist/draft");
    assert.equal(draftBody.data.source, "synthetic-fixture");
    assert.equal(draftBody.data.state, "ready");
    assert.equal(draftBody.data.engine, "nodehub-policy-v1");
    assert.match(draftBody.data.draft, /Synthetic license/);
    assert.doesNotMatch(JSON.stringify(draftBody), /fixture-lease-code|fixture-conversation-1|fixture-uno-user-1|fixture-ulo-user-1/);

    const batchResponse = await fetch(`${localBaseUrl}/api/licenses/messaging/assist/batch?page=1&limit=12`, { headers });
    const batchBody = await batchResponse.json();
    assert.equal(batchResponse.status, 200);
    assert.equal(batchBody.route, "/api/licenses/messaging/assist/batch");
    assert.equal(batchBody.data.scope, "current-page");
    assert.equal(batchBody.data.page, 1);
    assert.equal(batchBody.data.limit, 12);
    assert.equal(batchBody.data.returnedCount, 1);
    assert.equal(batchBody.data.items[0].state, "ready");
    assert.equal(batchBody.data.items[0].licenseId, "fixture-license-1");
    assert.doesNotMatch(JSON.stringify(batchBody), /fixture-lease-code|fixture-conversation-1|fixture-uno-user-1|fixture-ulo-user-1/);
  });

  it("exposes a tenant-scoped Support Brain draft and records approval feedback", async () => {
    const headers = { origin: "http://localhost:5173" };
    const draftResponse = await fetch(`${localBaseUrl}/api/licenses/messaging/support-brain/draft?licenseId=fixture-license-1&page=1`, { headers });
    const draftBody = await draftResponse.json();
    assert.equal(draftResponse.status, 200);
    assert.equal(draftBody.route, "/api/licenses/messaging/support-brain/draft");
    assert.equal(draftBody.data.source, "support-brain");
    assert.equal(draftBody.data.provenance.provider, "nodehub-deterministic");
    assert.equal(draftBody.data.provenance.inputMessageId, "fixture-message-1");
    assert.equal(draftBody.data.context.durableSummary.issueHistory.length > 0, true);
    assert.equal(draftBody.data.decision.route, "review");
    assert.equal(draftBody.data.state, "hold");
    assert.match(draftBody.data.decision.reason, /human review/i);

    const feedbackResponse = await fetch(`${localBaseUrl}/api/licenses/messaging/support-brain/feedback`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ draftId: draftBody.data.provenance.draftId, decision: "approved_edited", finalReply: "Approved fixture reply" }),
    });
    const feedbackBody = await feedbackResponse.json();
    assert.equal(feedbackResponse.status, 200);
    assert.equal(feedbackBody.ok, true);
    assert.equal(feedbackBody.data.eligibleForRetrieval, false);

    const contextResponse = await fetch(`${localBaseUrl}/api/licenses/messaging/support-brain/context?threadId=fixture-conversation-1`, { headers });
    const contextBody = await contextResponse.json();
    assert.equal(contextResponse.status, 200);
    assert.equal(contextBody.state, "ok");
    assert.equal(contextBody.data.latestInboundMessageId, "fixture-message-1");
  });

  it("loads the recent inbox without a scan and pages older history on demand", async () => {
    const headers = { origin: "http://localhost:5173" };
    const result = await fetch(`${localBaseUrl}/api/licenses/messaging/inbox`, { headers });
    const envelope = await result.json();
    assert.equal(result.status, 200);
    assert.equal(envelope.data.items[0].conversationId, "fixture-conversation-1");
    assert.equal(envelope.data.items[0].licenseId, "fixture-license-1");
    assert.equal(envelope.data.next, null);
    const older = await fetch(`${localBaseUrl}/api/licenses/messaging/inbox?${new URLSearchParams({ asOf: envelope.data.asOf, cutoff: envelope.data.cutoff, older: "1" })}`, { headers });
    assert.deepEqual((await older.json()).data.items, []);
    const malformed = await fetch(`${localBaseUrl}/api/licenses/messaging/inbox?asOf=nope`, { headers });
    assert.equal(malformed.status, 400);
    const external = await fetch(`${externalBaseUrl}/api/licenses/messaging/inbox`, { headers: { origin: "https://preview.example.com" } });
    assert.equal(external.status, 503);
  });

  it("runs an account-wide manual scan, persists its run, and reports fixture coverage", async () => {
    const headers = { origin: "http://localhost:5173" };
    const response = await fetch(`${localBaseUrl}/api/licenses/messaging/scan`, { method: "POST", headers });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.route, "/api/licenses/messaging/scan");
    assert.equal(body.data.run.state, "running");
    assert.equal(body.data.items.length, 0);
    let statusResponse;
    let status;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      statusResponse = await fetch(`${localBaseUrl}/api/licenses/messaging/scan/status?runId=${encodeURIComponent(body.data.run.runId)}`, { headers });
      status = await statusResponse.json();
      if (status.data.run.state !== "running") break;
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    assert.equal(statusResponse.status, 200);
    assert.equal(status.data.run.runId, body.data.run.runId);
    assert.equal(status.data.run.state, "completed");
    assert.equal(status.data.run.coverage.state, "complete");
    assert.equal(status.data.items.length, 1);
    assert.equal(status.data.items[0].licenseId, "fixture-license-1");
  });

  it("does not expose manual scan routes outside loopback demo mode", async () => {
    const response = await fetch(`${externalBaseUrl}/api/licenses/messaging/scan`, { method: "POST", headers: { origin: "https://preview.example.com", "content-type": "application/json" }, body: "{}" });
    const body = await response.json();
    assert.equal(response.status, 503);
    assert.equal(body.error.code, "DEMO_SESSION_REQUIRED");
  });

  it("does not expose fixture messaging outside loopback demo mode", async () => {
    const response = await fetch(`${externalBaseUrl}/api/licenses/messaging?licenseId=fixture-license-1&page=1`, { headers: { origin: "https://preview.example.com", host: "preview.example.com" } });
    const body = await response.json();
    assert.equal(response.status, 503);
    assert.equal(body.error.code, "DEMO_SESSION_REQUIRED");
  });

  it("does not expose fixture message-assist reads outside loopback demo mode", async () => {
    const response = await fetch(`${externalBaseUrl}/api/licenses/messaging/assist/batch?page=1&limit=12`, { headers: { origin: "https://preview.example.com", host: "preview.example.com" } });
    const body = await response.json();
    assert.equal(response.status, 503);
    assert.equal(body.error.code, "DEMO_SESSION_REQUIRED");
  });
});

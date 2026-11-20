/**
 * Worker-environment integration tests for the Phase 16 / Task 17 route list.
 *
 * The other two Worker suites prove the platform contract
 * (`server/cloudflare-runtime.test.mjs`) and the storage wiring
 * (`server/storage/cloudflare-wiring.test.mjs`) against hand-written D1 fakes.
 * Neither runs a real route with a real database behind the Worker, so this
 * file does exactly that: every request enters through the Worker's own
 * `fetch(request, env)` export, crosses the runtime bridge, and runs the BFF
 * and its storage adapters over a real SQLite engine behind the D1 API
 * (`server/storage/d1-sqlite-shim.mjs`), with the committed migrations applied
 * in order.
 *
 * The environment is the committed `--env staging` shape from `wrangler.jsonc`:
 * `NODE_ENV=production`, `NODEHUB_DEPLOYMENT=cloudflare-workers`, `BFF_MODE=live`,
 * one HTTPS origin, the `DB` binding, the `ASSETS` binding and the
 * `NODEHUB_STORAGE_KEY` Worker Secret. No demo or local-auth flag is set, so a
 * route that only answers for a synthetic fixture session is deliberately not
 * covered here.
 *
 * The one substitution is the outbound provider transport: `globalThis.fetch`
 * is replaced for the duration of the suite so the routes can be exercised
 * without reaching api.unityedge.io. The BFF captures that function when it
 * builds its provider client, exactly as it does in production, so the request
 * path under test is unchanged.
 *
 * `node:sqlite` is required; the suite skips itself when the runtime does not
 * provide it rather than failing for an unrelated reason.
 */
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { privateKeyToAccount } from "viem/accounts";
import worker from "./cloudflare-worker.mjs";
import { readMigrationSql } from "./storage/migration-fixtures.mjs";

// Every committed migration, in order: the schema the BFF's whole durable store
// set needs, including the `fleet_scan_jobs` table the fleet-scan adapter reads.
// Read from the directory rather than named here, so this fixture cannot keep a
// schema the request path no longer builds.
const MIGRATION = readMigrationSql();

let createSqliteD1 = null;
let sqliteUnavailable = false;
try {
  ({ createSqliteD1 } = await import("./storage/d1-sqlite-shim.mjs"));
} catch (error) {
  // Only a genuinely missing `node:sqlite` builtin may skip this suite. A syntax
  // error, a broken relative specifier, or anything else wrong inside the shim
  // has to fail loudly instead of turning the suite into a silent no-op.
  const missingSqlite = error?.code === "ERR_UNKNOWN_BUILTIN_MODULE" && /node:sqlite\b/.test(String(error?.message));
  if (!missingSqlite) throw error;
  sqliteUnavailable = true;
}

const WORKER_ORIGIN = "https://staging.unetworknodes.io";
// The Worker Secret shape `wrangler secret put NODEHUB_STORAGE_KEY` holds: 64
// hex characters, from which the per-purpose store keys are derived.
const STORAGE_KEY = "5b".repeat(32);
const STRIPE_SECRET = "whsec_worker_route_tests";
const STRIPE_API_KEY = "sk_test_worker_routes";
const STRIPE_OPERATOR_PRICE = "price_workeroperator";
const STRIPE_PRO_PRICE = "price_workerpro";
const CHAIN_ID = 8453;
const SUBJECT = "worker-routes-subject";
const ULO_USER = "ulo-worker-routes";
const LICENSE_ID = "license-1";
const LEASE_ID = "lease-1";
const CONVERSATION_ID = "conversation-1";
const LEASE_START = "2026-09-01T12:00:00.000Z";
const LEASE_END = "2027-09-01T12:00:00.000Z";
const INBOUND_MESSAGE = "Can you confirm the current uptime and status?";

// The `ASSETS` binding the Worker serves the built app from. Only `/api/*` is
// exercised here, but the runtime refuses to build without the binding.
const ASSETS = {
  async fetch(request) {
    if (new URL(request.url).pathname === "/index.html") {
      return new Response("<!doctype html><html><body><div id=\"root\"></div></body></html>", { status: 200, headers: { "content-type": "text/html" } });
    }
    return new Response("missing", { status: 404 });
  },
};

const account = privateKeyToAccount(`0x${randomBytes(32).toString("hex")}`);

function tokens(subject) {
  return { access_token: `access-${subject}`, refresh_token: `refresh-${subject}`, expires_in: 3600, token_type: "bearer", user: { id: subject } };
}

function identity(walletAddress, subject) {
  const sub = `web3:ethereum:${walletAddress.toLowerCase()}`;
  return { id: subject, identities: [{ id: sub, provider: "web3", user_id: subject, identity_data: { sub } }], user: { id: subject } };
}

/**
 * The captured shape of each upstream read the routes below depend on. The
 * values are synthetic but consistent (one license, one lease, one
 * conversation), because `readOwnedMessagingTarget` binds the license row, the
 * lease, the conversation and the eligibility row to one another and fails
 * closed on any mismatch.
 */
function upstreamFor(walletAddress, subject = SUBJECT) {
  return async (url) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname === "/auth/v1/token" && searchParams.get("grant_type") === "web3") return Response.json(tokens(subject));
    if (pathname === "/auth/v1/user") return Response.json(identity(walletAddress, subject));
    if (pathname === "/auth/v1/logout") return new Response(null, { status: 204 });
    // The captured account reads are either PostgREST RPCs (`/rest/v1/rpc/*`)
    // or edge functions (`/functions/v1/*`, which is where `licenses.list`
    // lives), so dispatch on the final path segment the way the route registry
    // records them.
    const read = pathname.split("/").at(-1);
    if (read === "kyc_get_status") return Response.json([]);
    if (read === "wallet_settings_get") return Response.json([{ walletAddress }]);
    if (read === "messaging_conversations_list") return Response.json([]);
    if (read === "messaging_opt_in_get") return Response.json(false);
    if (read === "licenses_get_all_ids") {
      return Response.json([{ id: LICENSE_ID, alias: "Office node", isBound: true, isLeased: true, attested: true }]);
    }
    if (read === "licenses_get_licenses") {
      return Response.json([{
        id: LICENSE_ID, alias: "Office node", ownerWalletAddress: walletAddress, isBound: true, isLeased: true,
        leaseId: LEASE_ID, attested: true, flagged: false, uptime: 0.97, deviceName: "Office PC",
      }]);
    }
    if (read === "get_lease_id_by_license") {
      return Response.json({ leaseCode: LEASE_ID, startAt: LEASE_START, endAt: LEASE_END, sharePercentage: 45, minUptimePercentage: 60 });
    }
    if (read === "messaging_conversation_get_for_lease") {
      return Response.json({
        id: CONVERSATION_ID, leaseId: LEASE_ID, unoUserId: subject, uloUserId: ULO_USER,
        createdAt: LEASE_START, updatedAt: LEASE_START,
        unoBlockedAt: null, uloBlockedAt: null, unoLastReadAt: null, uloLastReadAt: null,
      });
    }
    if (read === "messaging_contact_eligibility_get") {
      return Response.json([{
        isEligible: true, reason: "OK", activeLeaseId: LEASE_ID, conversationId: CONVERSATION_ID,
        unoUserId: subject, uloUserId: ULO_USER, unoOptedIn: true, uloOptedIn: true,
      }]);
    }
    if (read === "messaging_conversation_get") {
      return Response.json({
        conversation: { id: CONVERSATION_ID, leaseId: LEASE_ID, licenseId: LICENSE_ID, unoUserId: subject, uloUserId: ULO_USER, createdAt: LEASE_START, updatedAt: LEASE_START },
        messages: [{ id: "message-1", body: INBOUND_MESSAGE, sentAt: LEASE_START, senderUserId: ULO_USER, readAt: null }],
        hasMore: false, userRole: "uno", isArchived: false, myOptIn: true, theirOptIn: true,
      });
    }
    throw new Error(`unexpected upstream call: ${url}`);
  };
}

function workerEnv(db) {
  // A fresh object per call is a fresh isolate: `runtimeFor(env)` memoizes on
  // env identity, so this is how the "same database, new isolate" case below is
  // driven through the Worker rather than through an adapter shortcut.
  return {
    NODE_ENV: "production",
    NODEHUB_DEPLOYMENT: "cloudflare-workers",
    BFF_MODE: "live",
    UNETWORK_ALLOWED_ORIGINS: WORKER_ORIGIN,
    NODEHUB_STORAGE_KEY: STORAGE_KEY,
    AUTOMATION_QUEUE: { async send() {} },
    STRIPE_WEBHOOK_SECRET: STRIPE_SECRET,
    STRIPE_BILLING_MODE: "test",
    STRIPE_SECRET_KEY: STRIPE_API_KEY,
    STRIPE_PRICE_OPERATOR: STRIPE_OPERATOR_PRICE,
    STRIPE_PRICE_PRO: STRIPE_PRO_PRICE,
    DB: db,
    ASSETS,
  };
}

function apiRequest(path, { method = "GET", headers = {}, body, clientIp } = {}) {
  const requestHeaders = { ...headers };
  // Cloudflare overwrites CF-Connecting-IP, and the bridge reads it as the
  // client address the session broker rate limits on.
  if (clientIp) requestHeaders["cf-connecting-ip"] = clientIp;
  return new Request(`${WORKER_ORIGIN}${path}`, { method, headers: requestHeaders, body });
}

const call = (env, path, options) => {
  if (path === "/api/billing/webhook" && typeof options?.body === "string") {
    const object = JSON.parse(options.body).data?.object;
    if (object) currentStripeSubscription = { ...object, cancel_at_period_end: object.cancel_at_period_end === true };
  }
  return worker.fetch(apiRequest(path, options), env);
};

const cookiePairs = (response) => response.headers.getSetCookie().map((value) => value.split(";")[0]);
const cookieHeader = (response) => cookiePairs(response).join("; ");

/** The real browser flow, driven entirely through the Worker entrypoint. */
async function signIn(env, clientIp) {
  const challengeResponse = await call(env, "/api/auth/challenge", {
    method: "POST",
    clientIp,
    headers: { origin: WORKER_ORIGIN, "content-type": "application/json" },
    body: JSON.stringify({ address: account.address, chainId: CHAIN_ID }),
  });
  assert.equal(challengeResponse.status, 200, await challengeResponse.clone().text());
  const challenge = await challengeResponse.json();
  const verified = await call(env, "/api/auth/verify", {
    method: "POST",
    clientIp,
    headers: { origin: WORKER_ORIGIN, "content-type": "application/json", cookie: cookieHeader(challengeResponse) },
    body: JSON.stringify({ message: challenge.message, signature: await account.signMessage({ message: challenge.message }) }),
  });
  assert.equal(verified.status, 200, await verified.clone().text());
  const body = await verified.json();
  return { response: verified, body, sessionCookie: cookiePairs(verified)[0], accountId: body.accountId };
}

function signBilling(body, timestampSeconds = Math.floor(Date.now() / 1000)) {
  const digest = createHmac("sha256", STRIPE_SECRET).update(`${timestampSeconds}.${body}`, "utf8").digest("hex");
  return `t=${timestampSeconds},v1=${digest}`;
}

function subscriptionEvent(eventId, tenantAccountId, planId = "operator") {
  return JSON.stringify({
    id: eventId,
    type: "customer.subscription.updated",
    livemode: false,
    data: {
      object: {
        id: "sub_workerroutes",
        customer: "cus_workerroutes",
        status: "active",
        current_period_end: 1_900_000_000,
        metadata: { nodehubAccountId: tenantAccountId, nodehubPlanId: planId },
        items: { data: [{ quantity: 1, price: { id: planId === "pro" ? STRIPE_PRO_PRICE : STRIPE_OPERATOR_PRICE } }] },
      },
    },
  });
}

// The provider transport seam. Every outbound call the BFF makes lands here, so
// a route that tries to reach the real network fails the test instead.
let upstream = null;
const upstreamCalls = [];
let currentStripeSubscription = null;
const realFetch = globalThis.fetch;

describe("Cloudflare Worker routes", { skip: sqliteUnavailable ? "node:sqlite unavailable" : false }, () => {
  let directory;
  let db;
  let env;
  let sessionCookie;
  let tenantAccountId;

  before(async () => {
    if (sqliteUnavailable) return;
    globalThis.fetch = async (url, init) => {
      const parsed = new URL(String(url));
      if (parsed.hostname === "api.stripe.com") {
        assert.equal(init.headers.authorization, `Bearer ${STRIPE_API_KEY}`);
        assert.equal(parsed.pathname, "/v1/subscriptions/sub_workerroutes");
        if (!currentStripeSubscription) throw new Error("missing test subscription state");
        return Response.json(currentStripeSubscription);
      }
      upstreamCalls.push(String(url));
      if (!upstream) throw new Error(`no upstream handler installed for ${url}`);
      return upstream(String(url), init);
    };

    directory = mkdtempSync(join(tmpdir(), "nodehub-worker-routes-"));
    db = createSqliteD1({ filePath: join(directory, "nodehub.sqlite") });
    db.exec(MIGRATION);
    env = workerEnv(db);
    upstream = upstreamFor(account.address);
    const signedIn = await signIn(env, "203.0.113.10");
    sessionCookie = signedIn.sessionCookie;
    tenantAccountId = signedIn.accountId;
  });

  after(() => {
    globalThis.fetch = realFetch;
    db?.close?.();
    if (directory) rmSync(directory, { recursive: true, force: true });
  });

  it("GET /api/health answers from the Worker and a foreign host is refused", async () => {
    const response = await call(env, "/api/health");
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.status, "ok");
    assert.equal(body.mode, "live");
    assert.equal(body.service, "unetwork-uno-dashboard-bff");
    // The runtime adds HSTS to every response it returns.
    assert.equal(response.headers.get("strict-transport-security"), "max-age=31536000");

    // Same isolate, second hostname: the Worker boundary refuses before any
    // route runs.
    const foreign = await worker.fetch(new Request("https://evil.example/api/health"), env);
    assert.equal(foreign.status, 421);
  });

  it("an authenticated origin-host proxy request gets the same SIWE message, __Host- cookie and origin checks", async () => {
    const ORIGIN_HOST = "origin.unetworknodes.test";
    const proxyEnv = { ...env, NODEHUB_ORIGIN_HOST: ORIGIN_HOST, NODEHUB_ORIGIN_SECRET: "route-test-origin-secret" };
    const viaProxy = (path, { headers = {}, ...rest } = {}) => worker.fetch(new Request(`https://${ORIGIN_HOST}${path}`, {
      ...rest,
      headers: { ...headers, "x-nodehub-origin-auth": "route-test-origin-secret", "x-nodehub-client-ip": "198.51.100.20" },
    }), proxyEnv);
    const body = JSON.stringify({ address: account.address, chainId: CHAIN_ID });
    const direct = await call(env, "/api/auth/challenge", { method: "POST", clientIp: "203.0.113.50", headers: { origin: WORKER_ORIGIN, "content-type": "application/json" }, body });
    const proxied = await viaProxy("/api/auth/challenge", { method: "POST", headers: { origin: WORKER_ORIGIN, "content-type": "application/json" }, body });
    assert.equal(proxied.status, 200, await proxied.clone().text());
    const stable = (message) => message.replace(/^Nonce: .*$/m, "").replace(/^Issued At: .*$/m, "").replace(/^Expiration Time: .*$/m, "").replace(/^Not Before: .*$/m, "");
    assert.equal(stable((await proxied.json()).message), stable((await direct.json()).message), "SIWE domain/uri/statement are identical");
    assert.equal(proxied.headers.getSetCookie().length, 1);
    assert.match(proxied.headers.getSetCookie()[0], /^__Host-nodehub_challenge=/);
    assert.doesNotMatch(proxied.headers.getSetCookie()[0], /Domain=/i);
    // A cross-origin Origin header is still refused, exactly as on the canonical host.
    const crossOrigin = await viaProxy("/api/auth/challenge", { method: "POST", headers: { origin: "https://evil.example", "content-type": "application/json" }, body });
    const crossOriginDirect = await call(env, "/api/auth/challenge", { method: "POST", clientIp: "203.0.113.51", headers: { origin: "https://evil.example", "content-type": "application/json" }, body });
    assert.equal(crossOrigin.status, crossOriginDirect.status);
    assert.notEqual(crossOrigin.status, 200);
    // No secret: refused like a foreign host.
    const unauthenticated = await worker.fetch(new Request(`https://${ORIGIN_HOST}/api/health`), proxyEnv);
    assert.equal(unauthenticated.status, 421);
  });

  it("POST /api/auth/challenge issues a SIWE challenge cookie through the Worker", async () => {
    const callsBefore = upstreamCalls.length;
    const response = await call(env, "/api/auth/challenge", {
      method: "POST",
      clientIp: "203.0.113.11",
      headers: { origin: WORKER_ORIGIN, "content-type": "application/json" },
      body: JSON.stringify({ address: account.address, chainId: CHAIN_ID }),
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.match(body.message, /^unitynodes\.io wants you to sign in with your Ethereum account:/);
    assert.match(body.expiresAt, /^\d{4}-\d{2}-\d{2}T/);

    const cookies = response.headers.getSetCookie();
    assert.equal(cookies.length, 1);
    assert.match(cookies[0], /^__Host-nodehub_challenge=/);
    assert.match(cookies[0], /HttpOnly/);
    assert.match(cookies[0], /SameSite=Strict/);
    // Issuing a challenge is local: it must not call the provider.
    assert.equal(upstreamCalls.length, callsBefore);
  });

  it("POST /api/auth/verify performs the exchange and returns one Set-Cookie per cookie", async () => {
    const signedIn = await signIn(env, "203.0.113.12");
    assert.equal(signedIn.response.status, 200);
    const { body } = signedIn;
    assert.equal(body.ok, true);
    assert.equal(body.authenticated, true);
    assert.equal(body.walletAddress, account.address);
    assert.match(body.accountId, /^acct_/);

    const names = signedIn.response.headers.getSetCookie().map((value) => value.split("=", 1)[0]);
    assert.deepEqual(names, ["__Host-nodehub_session", "__Host-nodehub_challenge", "__Host-nodehub_demo"]);
    for (const value of signedIn.response.headers.getSetCookie()) {
      assert.doesNotMatch(value, /,/, `a Set-Cookie value must not contain a comma: ${value}`);
    }
    // The exchange is the only route in this list that talks to the provider.
    assert.ok(upstreamCalls.some((url) => url.includes("/auth/v1/token?grant_type=web3")));
    assert.ok(upstreamCalls.some((url) => url.endsWith("/auth/v1/user")));

    // Presenting no challenge cookie is refused, so the exchange cannot be
    // replayed after sign-in and cannot mint a session from a bare signature.
    const withoutChallenge = await call(env, "/api/auth/verify", {
      method: "POST",
      clientIp: "203.0.113.15",
      headers: { origin: WORKER_ORIGIN, "content-type": "application/json" },
      body: JSON.stringify({ message: "not a real challenge", signature: "0x00" }),
    });
    assert.equal(withoutChallenge.status, 400);
    assert.equal((await withoutChallenge.json()).error.code, "SIGN_IN_CHALLENGE_EXPIRED_OR_INVALID");
  });

  it("GET /api/session reports the anonymous session and the signed-in one", async () => {
    const anonymous = await call(env, "/api/session", { headers: { origin: WORKER_ORIGIN } });
    assert.equal(anonymous.status, 200);
    const anonymousBody = await anonymous.json();
    assert.equal(anonymousBody.data.authenticated, false);
    assert.equal(anonymousBody.data.accountId, undefined);

    const authenticated = await call(env, "/api/session", { headers: { origin: WORKER_ORIGIN, cookie: sessionCookie } });
    assert.equal(authenticated.status, 200);
    const data = (await authenticated.json()).data;
    assert.equal(data.authenticated, true);
    assert.equal(data.accountId, tenantAccountId);
    assert.equal(data.walletAddress, account.address);
    assert.equal(data.planId, "free");
    assert.equal(data.entitlements.limits.monthlyAiRuns, 10);
    assert.equal(data.entitlements.recommendedFor, "1–2 nodes");
    assert.deepEqual(data.entitlements.capabilities, ["account.read", "message.assist"]);
  });

  it("GET /api/account/status refuses the anonymous caller and answers for the signed-in account", async () => {
    const anonymous = await call(env, "/api/account/status", { headers: { origin: WORKER_ORIGIN } });
    assert.equal(anonymous.status, 401);
    assert.equal((await anonymous.json()).error.code, "SIGN_IN_REQUIRED");

    const authenticated = await call(env, "/api/account/status", { headers: { origin: WORKER_ORIGIN, cookie: sessionCookie } });
    assert.equal(authenticated.status, 200, await authenticated.clone().text());
    const envelope = await authenticated.json();
    assert.equal(envelope.state, "ok");
    assert.deepEqual(envelope.sources.map((source) => source.id), ["kyc.status", "wallet.settings", "messaging.conversations", "messaging.opt-in"]);
    assert.deepEqual(envelope.sources.map((source) => source.state), ["ok", "ok", "ok", "ok"]);
    assert.equal(envelope.data.kyc, null);
    assert.equal(envelope.data.optedIn, false);
    assert.equal(envelope.data.messaging.conversationCount, 0);
    // The wallet row is a settings projection: the address itself stays server-side.
    assert.equal("walletAddress" in envelope.data.wallet, false);
  });

  it("automation reads accept a same-host browser GET without Origin while writes require Origin", async () => {
    const read = await call(env, "/api/automation/status", { headers: { cookie: sessionCookie } });
    assert.equal(read.status, 200, await read.clone().text());
    assert.equal((await read.json()).data.providerSemanticsVerified, false);

    const write = await call(env, "/api/automation/preferences", {
      method: "POST",
      headers: { cookie: sessionCookie, "content-type": "application/json" },
      body: JSON.stringify({ rewardReviewEnabled: false, messageTriageEnabled: false, uptimeThresholdBasisPoints: 9000, rewardThresholdMicros: "10000" }),
    });
    assert.equal(write.status, 403);
    assert.equal((await write.json()).error.code, "AUTH_ORIGIN_REQUIRED");
  });

  it("the assist routes refuse the anonymous caller", async () => {
    for (const path of [`/api/licenses/messaging/assist/draft?licenseId=${LICENSE_ID}&page=1`, "/api/licenses/messaging/assist/batch?page=1&limit=1"]) {
      const response = await call(env, path, { headers: { origin: WORKER_ORIGIN } });
      assert.equal(response.status, 401, path);
      assert.equal((await response.json()).error.code, "SIGN_IN_REQUIRED", path);
    }
  });

  it("GET /api/licenses/messaging/assist/draft returns a source-backed draft and meters it", async () => {
    const response = await call(env, `/api/licenses/messaging/assist/draft?licenseId=${LICENSE_ID}&page=1`, {
      headers: { origin: WORKER_ORIGIN, cookie: sessionCookie },
    });
    assert.equal(response.status, 200, await response.clone().text());
    const envelope = await response.json();
    assert.equal(envelope.route, "/api/licenses/messaging/assist/draft");
    assert.equal(envelope.state, "ok");
    assert.equal(envelope.data.state, "ready");
    assert.equal(envelope.data.intent, "uptime_status");
    assert.match(envelope.data.draft, /about 97% uptime this past week/i);
    assert.equal(envelope.data.engine, "nodehub-policy-v1");
    // Raw counterpart message text never leaves the server projection.
    assert.equal(JSON.stringify(envelope).includes(INBOUND_MESSAGE), false);

    // The metered quantity is what the adapter reported, so the signed-in
    // session reads it back as one.
    const session = await call(env, "/api/session", { headers: { origin: WORKER_ORIGIN, cookie: sessionCookie } });
    const data = (await session.json()).data;
    assert.equal(data.entitlements.usage.monthlyMessageAssist, 1);
  });

  it("GET /api/licenses/messaging/assist/batch returns a bounded batch and rejects a malformed limit", async () => {
    const response = await call(env, "/api/licenses/messaging/assist/batch?page=1&limit=1", { headers: { origin: WORKER_ORIGIN, cookie: sessionCookie } });
    assert.equal(response.status, 200, await response.clone().text());
    const envelope = await response.json();
    assert.equal(envelope.route, "/api/licenses/messaging/assist/batch");
    assert.equal(envelope.state, "ok");
    assert.equal(envelope.data.limit, 1);
    assert.equal(envelope.data.returnedCount, 1);
    assert.equal(envelope.data.items[0].licenseId, LICENSE_ID);

    const invalid = await call(env, "/api/licenses/messaging/assist/batch?page=1&limit=13", { headers: { origin: WORKER_ORIGIN, cookie: sessionCookie } });
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).error.code, "MESSAGE_ASSIST_LIMIT_INVALID");
  });

  it("POST /api/billing/webhook verifies the Stripe signature before it changes the plan", async () => {
    const payload = subscriptionEvent("evt_worker_routes_1", tenantAccountId);

    // No Origin header: Stripe calls this server-to-server, and authority is the
    // signature rather than an origin. An unsigned delivery is refused.
    const unsigned = await call(env, "/api/billing/webhook", { method: "POST", headers: { "content-type": "application/json" }, body: payload });
    assert.equal(unsigned.status, 400);
    assert.equal((await unsigned.json()).error.code, "BILLING_SIGNATURE_REQUIRED");

    // A signature that does not cover the delivered bytes is refused too: the
    // body is signed as delivered, not as parsed.
    const tampered = await call(env, "/api/billing/webhook", {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": signBilling(payload) },
      body: subscriptionEvent("evt_worker_routes_1", tenantAccountId, "pro"),
    });
    assert.equal(tampered.status, 400);
    assert.equal((await tampered.json()).error.code, "BILLING_SIGNATURE_INVALID");

    const signed = await call(env, "/api/billing/webhook", {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": signBilling(payload) },
      body: payload,
    });
    assert.equal(signed.status, 200, await signed.clone().text());
    const applied = await signed.json();
    assert.equal(applied.data.state, "applied");
    assert.equal(applied.data.eventId, "evt_worker_routes_1");

    // The same event id is a replay, not a second plan change.
    const replay = await call(env, "/api/billing/webhook", {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": signBilling(payload) },
      body: payload,
    });
    assert.equal(replay.status, 200);
    assert.equal((await replay.json()).data.state, "duplicate");

    const session = await call(env, "/api/session", { headers: { origin: WORKER_ORIGIN, cookie: sessionCookie } });
    const data = (await session.json()).data;
    assert.equal(data.planId, "starter");
    assert.equal(data.entitlements.limits.monthlyMessageAssist, 5_000);
    assert.equal(data.entitlements.limits.monthlyAiRuns, 50);
  });

  it("the applied plan and the session survive into a fresh isolate over the same D1 database", async () => {
    const payload = subscriptionEvent("evt_worker_routes_2", tenantAccountId);
    const applied = await call(env, "/api/billing/webhook", {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": signBilling(payload) },
      body: payload,
    });
    assert.equal(applied.status, 200);

    // A new env object is a new isolate: nothing may resolve from the first
    // isolate's memory, so the cookie and the subscription both have to be in D1.
    const secondIsolate = workerEnv(db);
    const session = await call(secondIsolate, "/api/session", { headers: { origin: WORKER_ORIGIN, cookie: sessionCookie } });
    assert.equal(session.status, 200, await session.clone().text());
    const data = (await session.json()).data;
    assert.equal(data.authenticated, true);
    assert.equal(data.accountId, tenantAccountId);
    assert.equal(data.walletAddress, account.address);
    assert.equal(data.planId, "starter");
  });

  it("POST /api/auth/logout clears the session cookies and stays idempotent when anonymous", async () => {
    // A dedicated sign-in, so this case cannot invalidate the session the other
    // cases share.
    const signedIn = await signIn(env, "203.0.113.13");
    const signedOut = await call(env, "/api/auth/logout", {
      method: "POST",
      clientIp: "203.0.113.13",
      headers: { origin: WORKER_ORIGIN, "content-type": "application/json", cookie: signedIn.sessionCookie },
      body: "{}",
    });
    assert.equal(signedOut.status, 200, await signedOut.clone().text());
    const body = await signedOut.json();
    assert.equal(body.ok, true);
    const cookies = signedOut.headers.getSetCookie();
    assert.deepEqual(cookies.map((value) => value.split("=", 1)[0]), ["__Host-nodehub_session", "__Host-nodehub_challenge", "__Host-nodehub_demo"]);
    for (const value of cookies) assert.match(value, /Max-Age=0/);

    const afterSignOut = await call(env, "/api/session", { headers: { origin: WORKER_ORIGIN, cookie: signedIn.sessionCookie } });
    assert.equal((await afterSignOut.json()).data.authenticated, false);

    // Sign-out with no session is not an error: the route answers and the
    // session stays gone.
    const anonymous = await call(env, "/api/auth/logout", {
      method: "POST",
      clientIp: "203.0.113.14",
      headers: { origin: WORKER_ORIGIN, "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(anonymous.status, 200);
    assert.equal((await anonymous.json()).ok, true);
  });
});

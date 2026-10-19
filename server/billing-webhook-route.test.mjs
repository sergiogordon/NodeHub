/**
 * End-to-end proof that `POST /api/billing/webhook` is wired to the billing
 * boundary, that it verifies the Stripe signature before touching tenant state,
 * and that a verified event actually changes the plan the rest of the app reads.
 */
import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import { createHmac, randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { privateKeyToAccount } from "viem/accounts";
import { createBffServer } from "./bff.mjs";
import { BILLING_MAX_BODY_BYTES } from "./billing-limits.mjs";
import { createSqliteD1 } from "./storage/d1-sqlite-shim.mjs";
import { readMigrationSql } from "./storage/migration-fixtures.mjs";

const SECRET = "whsec_route_test_secret";
const ORIGIN = "http://localhost:5173";
const TEST_PRICE = "price_starterroutetest";
const TEST_PRO_PRICE = "price_proroutetest";
const PORTAL_CONFIGURATION = "bpc_routebilling";
const LIVE_SECRET = "whsec_legacy_live_route_test";
const LIVE_ORIGIN = "https://manage.unetworknodes.io";
const LIVE_STARTER_PRICE = "price_starterroutelive";
const LIVE_PRO_PRICE = "price_proroutelive";
const LIVE_PORTAL_CONFIGURATION = "bpc_routeroutelive";
let currentStripeSubscription;
let checkoutSessionRequest;
let portalSessionRequest;

function portalConfiguration() {
  return {
    id: PORTAL_CONFIGURATION,
    active: true,
    livemode: false,
    features: {
      payment_method_update: { enabled: true },
      invoice_history: { enabled: true },
      subscription_cancel: { enabled: true, mode: "at_period_end", proration_behavior: "none" },
      subscription_update: { enabled: true, default_allowed_updates: ["price"], proration_behavior: "none", products: [{ product: "prod_route", prices: [TEST_PRICE, TEST_PRO_PRICE] }] },
    },
  };
}

function sign(body, secret = SECRET, timestampSeconds = Math.floor(Date.now() / 1000)) {
  const digest = createHmac("sha256", secret).update(`${timestampSeconds}.${body}`, "utf8").digest("hex");
  return `t=${timestampSeconds},v1=${digest}`;
}

// Node's fetch may replace a caller-supplied Host header, and the sign-in flow
// checks it, so requests go through the raw HTTP client.
const request = (url, init = {}) => new Promise((resolve, reject) => {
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
  req.on("error", reject);
  req.end(init.body);
});

async function start(server) {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${server.address().port}`;
}

const account = privateKeyToAccount(`0x${randomBytes(32).toString("hex")}`);
const subject = "billing-route-subject";

function liveUpstream() {
  return async (url) => {
    const parsed = new URL(url);
    if (parsed.searchParams.get("grant_type")) {
      return Response.json({ access_token: "billing-access", refresh_token: "billing-refresh", expires_in: 3600, token_type: "bearer", user: { id: subject } });
    }
    if (parsed.pathname.endsWith("/user")) {
      const identity = `web3:ethereum:${account.address.toLowerCase()}`;
      return Response.json({ id: subject, identities: [{ id: identity, provider: "web3", user_id: subject, identity_data: { sub: identity } }], user: { id: subject } });
    }
    throw new Error(`unexpected upstream call: ${url}`);
  };
}

function subscriptionEvent(id, accountId, overrides = {}) {
  const payload = {
    id,
    type: "customer.subscription.updated",
    livemode: false,
    data: {
      object: {
        id: "sub_routetest",
        customer: "cus_routetest",
        status: "active",
        current_period_end: 1_900_000_000,
        metadata: { nodehubAccountId: accountId, nodehubPlanId: "pro" },
        items: { data: [{ quantity: 1, price: { id: TEST_PRICE } }] },
        ...overrides,
      },
    },
  };
  currentStripeSubscription = payload.data.object;
  return JSON.stringify(payload);
}

// A placeholder that survives `JSON.stringify` byte-for-byte, so the padding
// arithmetic below is exact for ASCII.
const PAD = "PAD_TOKEN_0123456789";

/** A signed-event-shaped body of exactly `bytes` bytes. */
function sizedSubscriptionEvent(id, accountId, bytes) {
  const shell = subscriptionEvent(id, accountId, {
    metadata: { nodehubAccountId: accountId, nodehubPlanId: "operator", pad: PAD },
  });
  // The filler replaces the placeholder, so the body grows by its length minus
  // the placeholder's.
  return shell.replace(PAD, "x".repeat(bytes - Buffer.byteLength(shell) + PAD.length));
}

describe("billing webhook route", () => {
  let server;
  let baseUrl;
  let authenticatedHeaders;
  let accountId;

  before(async () => {
    server = createBffServer({
      config: { mode: "live", allowedOrigins: [ORIGIN] },
      env: { STRIPE_BILLING_MODE: "test", STRIPE_SECRET_KEY: "sk_test_billing_route", STRIPE_WEBHOOK_SECRET: SECRET, STRIPE_PRICE_STARTER: TEST_PRICE, STRIPE_PRICE_PRO: TEST_PRO_PRICE, STRIPE_PORTAL_CONFIGURATION_ID: PORTAL_CONFIGURATION },
      upstreamFetch: liveUpstream(),
      stripeFetch: async (input, init) => {
        assert.equal(init.headers.authorization, "Bearer sk_test_billing_route");
        const url = new URL(input);
        if (url.pathname.startsWith("/v1/prices/")) return Response.json({ id: url.pathname.split("/").at(-1), livemode: false, active: true, type: "recurring", billing_scheme: "per_unit", currency: "usd", unit_amount: url.pathname.endsWith(TEST_PRICE) ? 900 : 1900, recurring: { interval: "month", interval_count: 1 } });
        if (url.pathname === `/v1/billing_portal/configurations/${PORTAL_CONFIGURATION}`) return Response.json(portalConfiguration());
        if (url.pathname === "/v1/checkout/sessions") {
          checkoutSessionRequest = { params: new URLSearchParams(init.body), idempotencyKey: init.headers["idempotency-key"] };
          return Response.json({ id: "cs_test_routetest", url: "https://checkout.stripe.com/c/pay/cs_test_routetest" });
        }
        if (url.pathname === "/v1/checkout/sessions/cs_test_routetest") return Response.json({ id: "cs_test_routetest", status: "complete", subscription: "sub_routetest" });
        if (url.pathname === "/v1/billing_portal/sessions") {
          portalSessionRequest = { params: new URLSearchParams(init.body), idempotencyKey: init.headers["idempotency-key"] };
          return Response.json({ url: "https://billing.stripe.com/p/session/route" });
        }
        if (url.pathname === "/v1/invoices") return Response.json({ data: [{ id: "in_route", number: "ROUTE-1", status: "paid", currency: "usd", amount_due: 900, amount_paid: 900, created: 1_790_000_000, hosted_invoice_url: "https://invoice.stripe.com/i/route", invoice_pdf: null }] });
        if (url.pathname === "/v1/subscriptions/sub_routetest") return Response.json({ ...currentStripeSubscription, current_period_end: currentStripeSubscription.current_period_end, cancel_at_period_end: currentStripeSubscription.cancel_at_period_end === true });
        throw new Error(`unexpected Stripe path: ${url.pathname}`);
      },
    });
    baseUrl = await start(server);

    const sessionHeaders = { host: "localhost:5173", origin: ORIGIN, "content-type": "application/json" };
    const challengeResponse = await request(`${baseUrl}/api/auth/challenge`, {
      method: "POST",
      headers: sessionHeaders,
      body: JSON.stringify({ address: account.address, chainId: 1 }),
    });
    assert.equal(challengeResponse.status, 200);
    const challenge = await challengeResponse.json();
    const verified = await request(`${baseUrl}/api/auth/verify`, {
      method: "POST",
      headers: { ...sessionHeaders, cookie: challengeResponse.headers.get("set-cookie").split(";")[0] },
      body: JSON.stringify({ message: challenge.message, signature: await account.signMessage({ message: challenge.message }) }),
    });
    assert.equal(verified.status, 200, `sign-in failed: ${await verified.clone().text()}`);
    authenticatedHeaders = { host: "localhost:5173", origin: ORIGIN, cookie: verified.headers.getSetCookie()[0].split(";")[0] };
    const session = await (await request(`${baseUrl}/api/session`, { headers: authenticatedHeaders })).json();
    accountId = session.data.accountId;
    assert.match(accountId, /^acct_/);
    assert.equal(session.data.planId, "free");
  });

  it("serves status and creates a tenant-scoped, server-priced checkout session", async () => {
    const statusResponse = await request(`${baseUrl}/api/billing/status`, { headers: authenticatedHeaders });
    assert.equal(statusResponse.status, 200);
    const status = (await statusResponse.json()).data;
    assert.equal(status.currentPlan.id, "free");
    assert.equal(status.checkoutAvailable, true);
    assert.deepEqual(status.availablePlans.map(plan => plan.planId), ["starter", "pro"]);

    const idempotencyKey = "routecheckoute2e_1234567890";
    const response = await request(`${baseUrl}/api/billing/checkout`, {
      method: "POST",
      headers: { ...authenticatedHeaders, "content-type": "application/json", "idempotency-key": idempotencyKey },
      body: JSON.stringify({ planId: "starter" }),
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).data.url, "https://checkout.stripe.com/c/pay/cs_test_routetest");
    assert.equal(checkoutSessionRequest.params.get("line_items[0][price]"), TEST_PRICE);
    assert.equal(checkoutSessionRequest.params.get("client_reference_id"), accountId);
    assert.equal(checkoutSessionRequest.params.has("customer"), false);
    assert.equal(checkoutSessionRequest.params.get("success_url"), `${ORIGIN}/#/billing`);
    assert.equal(checkoutSessionRequest.idempotencyKey, `nodehub:checkout:${accountId}:${idempotencyKey}`);
  });

  after(async () => {
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  });

  it("rejects a non-POST method", async () => {
    const response = await request(`${baseUrl}/api/billing/webhook`, { headers: { host: "localhost:5173" } });
    assert.equal(response.status, 405);
    assert.equal((await response.json()).error.code, "METHOD_NOT_ALLOWED");
  });

  it("rejects an unsigned body", async () => {
    const body = subscriptionEvent("evt_unsigned", accountId);
    const response = await request(`${baseUrl}/api/billing/webhook`, {
      method: "POST",
      headers: { host: "localhost:5173", "content-type": "application/json" },
      body,
    });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, "BILLING_SIGNATURE_REQUIRED");
  });

  it("rejects a body whose signature does not match its contents", async () => {
    const body = subscriptionEvent("evt_tampered", accountId);
    const response = await request(`${baseUrl}/api/billing/webhook`, {
      method: "POST",
      headers: { host: "localhost:5173", "content-type": "application/json", "stripe-signature": sign(body.replace("starter", "pro")) },
      body,
    });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, "BILLING_SIGNATURE_INVALID");
  });

  it("reads exactly the shared billing body cap rather than a private copy of it", async () => {
    // The route buffers the body and the verifier hashes it, so both have to
    // agree on the cap. This drives the real route at both sides of the byte:
    // a body the verifier accepts must not be refused by the reader, and one
    // byte more must be refused here rather than buffered and hashed first.
    const atCap = sizedSubscriptionEvent("evt_route_at_cap", accountId, BILLING_MAX_BODY_BYTES);
    assert.equal(Buffer.byteLength(atCap, "utf8"), BILLING_MAX_BODY_BYTES);
    const accepted = await request(`${baseUrl}/api/billing/webhook`, {
      method: "POST",
      headers: { host: "localhost:5173", "content-type": "application/json", "stripe-signature": sign(atCap) },
      body: atCap,
    });
    assert.equal(accepted.status, 200);
    assert.equal((await accepted.json()).data.state, "applied");

    const overCap = sizedSubscriptionEvent("evt_route_over_cap", accountId, BILLING_MAX_BODY_BYTES + 1);
    const rejected = await request(`${baseUrl}/api/billing/webhook`, {
      method: "POST",
      headers: { host: "localhost:5173", "content-type": "application/json", "stripe-signature": sign(overCap) },
      body: overCap,
    });
    assert.equal(rejected.status, 413);
    assert.equal((await rejected.json()).error.code, "BILLING_BODY_TOO_LARGE");
  });

  it("applies a verified event, is idempotent on replay, and blocks event reuse with different content", async () => {
    const body = subscriptionEvent("evt_route_applied", accountId);
    const headers = { host: "localhost:5173", "content-type": "application/json", "stripe-signature": sign(body) };

    const applied = await request(`${baseUrl}/api/billing/webhook`, { method: "POST", headers, body });
    assert.equal(applied.status, 200);
    assert.equal((await applied.json()).data.state, "applied");

    // The change is visible through the product's own session read, not only in
    // the webhook response.
    const session = await (await request(`${baseUrl}/api/session`, { headers: authenticatedHeaders })).json();
    assert.equal(session.data.planId, "starter");
    assert.equal(session.data.subscriptionStatus, "active");

    const replay = await request(`${baseUrl}/api/billing/webhook`, { method: "POST", headers, body });
    assert.equal(replay.status, 200);
    assert.equal((await replay.json()).data.state, "duplicate");

    const conflictingBody = subscriptionEvent("evt_route_applied", accountId, { status: "past_due" });
    const conflicting = await request(`${baseUrl}/api/billing/webhook`, {
      method: "POST",
      headers: { ...headers, "stripe-signature": sign(conflictingBody) },
      body: conflictingBody,
    });
    assert.equal(conflicting.status, 409);
    assert.equal((await conflicting.json()).error.code, "BILLING_EVENT_CONFLICT");
  });

  it("serves customer-scoped invoices and only creates a verified self-service portal", async () => {
    const statusResponse = await request(`${baseUrl}/api/billing/status`, { headers: authenticatedHeaders });
    assert.equal(statusResponse.status, 200);
    const status = (await statusResponse.json()).data;
    assert.equal(status.portalAvailable, true);
    assert.equal(status.invoiceHistoryAvailable, true);

    const invoicesResponse = await request(`${baseUrl}/api/billing/invoices`, { headers: authenticatedHeaders });
    assert.equal(invoicesResponse.status, 200);
    const invoices = (await invoicesResponse.json()).data.invoices;
    assert.equal(invoices.length, 1);
    assert.equal(invoices[0].number, "ROUTE-1");

    const idempotencyKey = "routeportale2e_1234567890";
    const portalResponse = await request(`${baseUrl}/api/billing/portal`, {
      method: "POST",
      headers: { ...authenticatedHeaders, "content-type": "application/json", "idempotency-key": idempotencyKey },
      body: "{}",
    });
    assert.equal(portalResponse.status, 200);
    assert.equal((await portalResponse.json()).data.url, "https://billing.stripe.com/p/session/route");
    assert.equal(portalSessionRequest.params.get("customer"), "cus_routetest");
    assert.equal(portalSessionRequest.params.get("configuration"), PORTAL_CONFIGURATION);
    assert.equal(portalSessionRequest.params.get("return_url"), `${ORIGIN}/#/billing`);
    assert.equal(portalSessionRequest.idempotencyKey, `nodehub:portal:${accountId}:${idempotencyKey}`);
  });

  it("a verified event for an unknown account is refused by the tenant directory", async () => {
    const body = subscriptionEvent("evt_unknown_account", `acct_${"z".repeat(32)}`);
    const response = await request(`${baseUrl}/api/billing/webhook`, {
      method: "POST",
      headers: { host: "localhost:5173", "content-type": "application/json", "stripe-signature": sign(body) },
      body,
    });
    assert.equal(response.status, 404);
    assert.equal((await response.json()).error.code, "BILLING_TENANT_NOT_FOUND");
  });

  it("deletion cancels the subscription the product reads", async () => {
    const body = subscriptionEvent("evt_route_deleted", accountId);
    const deleted = body.replace("customer.subscription.updated", "customer.subscription.deleted");
    const response = await request(`${baseUrl}/api/billing/webhook`, {
      method: "POST",
      headers: { host: "localhost:5173", "content-type": "application/json", "stripe-signature": sign(deleted) },
      body: deleted,
    });
    assert.equal(response.status, 200);
    const session = await (await request(`${baseUrl}/api/session`, { headers: authenticatedHeaders })).json();
    assert.equal(session.data.subscriptionStatus, "canceled");
  });
});

describe("billing webhook route without a configured secret", () => {
  let server;
  let baseUrl;

  before(async () => {
    // `env` is explicit so this case tests a deployment without the secret, not
    // whatever the ambient process environment happens to contain.
    server = createBffServer({ config: { mode: "live", allowedOrigins: [ORIGIN] }, env: {}, upstreamFetch: liveUpstream() });
    baseUrl = await start(server);
  });

  after(async () => {
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  });

  it("stays disabled rather than accepting an unverified event", async () => {
    const body = subscriptionEvent("evt_no_secret", `acct_${"a".repeat(32)}`);
    const response = await request(`${baseUrl}/api/billing/webhook`, {
      method: "POST",
      headers: { host: "localhost:5173", "content-type": "application/json", "stripe-signature": sign(body) },
      body,
    });
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error.code, "BILLING_SIGNATURE_VERIFIER_NOT_CONFIGURED");
  });
});

describe("legacy live webhook route during billing rollback", () => {
  let server;
  let baseUrl;
  let authenticatedHeaders;
  let accountId;
  const stripeCalls = [];
  const currentLiveSubscription = {
    id: "sub_legacyrouterlive",
    livemode: true,
    customer: "cus_legacyrouterlive",
    status: "canceled",
    current_period_end: 1_900_000_000,
    cancel_at_period_end: false,
    metadata: { nodehubPlanId: "starter" },
    items: { data: [{ quantity: 1, price: { id: "price_legacyrouterlive" } }] },
  };

  before(async () => {
    server = createBffServer({
      config: { mode: "live", allowedOrigins: [ORIGIN] },
      env: {
        STRIPE_BILLING_MODE: "disabled",
        STRIPE_SECRET_KEY: "sk_live_rollback_route_test",
        STRIPE_WEBHOOK_SECRET: LIVE_SECRET,
        STRIPE_PRICE_OPERATOR: "price_legacyrouterlive",
        STRIPE_PRICE_PRO: "price_prolegacyrouterlive",
      },
      upstreamFetch: liveUpstream(),
      stripeFetch: async (input, init) => {
        const url = new URL(input);
        stripeCalls.push({ method: init.method, path: url.pathname });
        if (url.pathname === `/v1/subscriptions/${currentLiveSubscription.id}`) return Response.json(currentLiveSubscription);
        throw new Error(`unexpected Stripe request: ${url.pathname}`);
      },
    });
    baseUrl = await start(server);

    const sessionHeaders = { host: "localhost:5173", origin: ORIGIN, "content-type": "application/json" };
    const challengeResponse = await request(`${baseUrl}/api/auth/challenge`, {
      method: "POST",
      headers: sessionHeaders,
      body: JSON.stringify({ address: account.address, chainId: 1 }),
    });
    assert.equal(challengeResponse.status, 200);
    const challenge = await challengeResponse.json();
    const verified = await request(`${baseUrl}/api/auth/verify`, {
      method: "POST",
      headers: { ...sessionHeaders, cookie: challengeResponse.headers.get("set-cookie").split(";")[0] },
      body: JSON.stringify({ message: challenge.message, signature: await account.signMessage({ message: challenge.message }) }),
    });
    assert.equal(verified.status, 200, `sign-in failed: ${await verified.clone().text()}`);
    authenticatedHeaders = { host: "localhost:5173", origin: ORIGIN, cookie: verified.headers.getSetCookie()[0].split(";")[0] };
    const session = await (await request(`${baseUrl}/api/session`, { headers: authenticatedHeaders })).json();
    accountId = session.data.accountId;
    currentLiveSubscription.metadata.nodehubAccountId = accountId;
  });

  after(async () => {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  });

  it("accepts a correctly signed live cancellation through HTTP while new billing actions stay disabled", async () => {
    const body = JSON.stringify({
      id: "evt_legacy_route_live_cancel",
      type: "customer.subscription.deleted",
      livemode: true,
      data: { object: { id: currentLiveSubscription.id, metadata: { nodehubAccountId: accountId } } },
    });
    const response = await request(`${baseUrl}/api/billing/webhook`, {
      method: "POST",
      headers: { host: "localhost:5173", "content-type": "application/json", "stripe-signature": sign(body, LIVE_SECRET) },
      body,
    });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    assert.equal(result.data.state, "applied");
    assert.deepEqual(stripeCalls, [{ method: "GET", path: `/v1/subscriptions/${currentLiveSubscription.id}` }]);

    const session = await (await request(`${baseUrl}/api/session`, { headers: authenticatedHeaders })).json();
    assert.equal(session.data.subscriptionStatus, "canceled");
    assert.equal(session.data.planId, "free");
    const status = await (await request(`${baseUrl}/api/billing/status`, { headers: authenticatedHeaders })).json();
    assert.equal(status.data.configured, false);
    assert.deepEqual(status.data.availablePlans, []);
    const checkout = await request(`${baseUrl}/api/billing/checkout`, {
      method: "POST",
      headers: { ...authenticatedHeaders, "content-type": "application/json", "idempotency-key": "rollbackcheckout_123456789" },
      body: JSON.stringify({ planId: "starter" }),
    });
    assert.equal(checkout.status, 503);
    assert.equal((await checkout.json()).error.code, "BILLING_NOT_CONFIGURED");
    assert.deepEqual(stripeCalls, [{ method: "GET", path: `/v1/subscriptions/${currentLiveSubscription.id}` }], "rollback accepts existing live sync reads but creates no billing writes");
  });
});

describe("live Checkout reservation release through the BFF", () => {
  let server;
  let baseUrl;
  let db;
  let authenticatedHeaders;
  let accountId;
  let liveSubscriptionStatus = "active";
  let nextCheckoutSession = 0;
  let checkoutSessionReadAttempts = 0;
  const checkoutResultsByIdempotencyKey = new Map();
  const providerCalls = [];
  const reservationReleaseSnapshots = [];
  const liveSubscriptionId = "sub_routelivecheckout";
  const liveCustomerId = "cus_routelivecheckout";

  const liveSubscription = () => ({
    id: liveSubscriptionId,
    livemode: true,
    customer: liveCustomerId,
    status: liveSubscriptionStatus,
    current_period_end: 1_900_000_000,
    cancel_at_period_end: false,
    metadata: { nodehubPlanId: "starter", nodehubAccountId: accountId },
    items: { data: [{ quantity: 1, price: { id: LIVE_STARTER_PRICE } }] },
  });

  const livePortalConfiguration = () => ({
    id: LIVE_PORTAL_CONFIGURATION,
    active: true,
    livemode: true,
    features: {
      payment_method_update: { enabled: true },
      invoice_history: { enabled: true },
      subscription_cancel: { enabled: true, mode: "at_period_end", proration_behavior: "none" },
      subscription_update: {
        enabled: true,
        default_allowed_updates: ["price"],
        proration_behavior: "none",
        products: [{ product: "prod_route_live", prices: [LIVE_STARTER_PRICE, LIVE_PRO_PRICE] }],
      },
    },
  });

  async function postLiveSubscriptionEvent(id, type) {
    const body = JSON.stringify({
      id,
      type,
      livemode: true,
      data: { object: { id: liveSubscriptionId, customer: liveCustomerId, metadata: { nodehubAccountId: accountId } } },
    });
    const response = await request(`${baseUrl}/api/billing/webhook`, {
      method: "POST",
      headers: { host: new URL(LIVE_ORIGIN).host, "content-type": "application/json", "stripe-signature": sign(body, LIVE_SECRET) },
      body,
    });
    return { response, body };
  }

  before(async () => {
    db = createSqliteD1();
    db.exec(readMigrationSql());
    server = createBffServer({
      config: { mode: "live", allowedOrigins: [LIVE_ORIGIN] },
      env: {
        NODE_ENV: "production",
        NODEHUB_DEPLOYMENT: "cloudflare-workers",
        NODEHUB_STORAGE_KEY: "76".repeat(32),
        DB: db,
        AUTOMATION_QUEUE: { send: async () => {} },
        UNETWORK_ALLOWED_ORIGINS: LIVE_ORIGIN,
        STRIPE_BILLING_MODE: "live",
        STRIPE_SECRET_KEY: "sk_live_synthetic_bff_route",
        STRIPE_WEBHOOK_SECRET: LIVE_SECRET,
        STRIPE_WEBHOOK_ENDPOINT_ID: "we_bfflivecheckout",
        STRIPE_LIVE_SETUP_VERIFIED: "1",
        STRIPE_LIVE_BILLING_ACCEPTED: "1",
        STRIPE_PRICE_STARTER: LIVE_STARTER_PRICE,
        STRIPE_PRICE_PRO: LIVE_PRO_PRICE,
        STRIPE_PORTAL_CONFIGURATION_ID: LIVE_PORTAL_CONFIGURATION,
      },
      upstreamFetch: liveUpstream(),
      // Every Stripe call is fulfilled by this local synthetic provider. The
      // live gates are test fixture inputs; this never contacts Stripe or a
      // real customer account.
      stripeFetch: async (input, init) => {
        const url = new URL(input);
        providerCalls.push({ method: init.method, path: url.pathname, idempotencyKey: init.headers["idempotency-key"] ?? null });
        assert.equal(init.headers.authorization, "Bearer sk_live_synthetic_bff_route");
        if (url.pathname === "/v1/account") return Response.json({ charges_enabled: true, payouts_enabled: true, details_submitted: true });
        if (url.pathname === "/v1/webhook_endpoints/we_bfflivecheckout") return Response.json({
          id: "we_bfflivecheckout",
          status: "enabled",
          livemode: true,
          url: `${LIVE_ORIGIN}/api/billing/webhook`,
          enabled_events: ["customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted"],
        });
        if (url.pathname === `/v1/prices/${LIVE_STARTER_PRICE}` || url.pathname === `/v1/prices/${LIVE_PRO_PRICE}`) {
          const id = url.pathname.split("/").at(-1);
          return Response.json({
            id,
            livemode: true,
            active: true,
            type: "recurring",
            billing_scheme: "per_unit",
            currency: "usd",
            unit_amount: id === LIVE_STARTER_PRICE ? 900 : 1900,
            recurring: { interval: "month", interval_count: 1 },
          });
        }
        if (url.pathname === `/v1/billing_portal/configurations/${LIVE_PORTAL_CONFIGURATION}`) return Response.json(livePortalConfiguration());
        if (url.pathname === `/v1/subscriptions/${liveSubscriptionId}`) return Response.json(liveSubscription());
        if (url.pathname === "/v1/checkout/sessions" && init.method === "POST") {
          const key = init.headers["idempotency-key"];
          let result = checkoutResultsByIdempotencyKey.get(key);
          if (!result) {
            nextCheckoutSession += 1;
            const id = `cs_live_routecheckout_${nextCheckoutSession}`;
            result = { id, url: `https://checkout.stripe.com/c/pay/${id}` };
            checkoutResultsByIdempotencyKey.set(key, result);
          }
          return Response.json(result);
        }
        if (url.pathname === "/v1/checkout/sessions/cs_live_routecheckout_1" && init.method === "GET") {
          checkoutSessionReadAttempts += 1;
          if (checkoutSessionReadAttempts === 1) throw new Error("synthetic first Checkout session lookup failure");
          const subscriptionRow = accountId
            ? await db.prepare("SELECT status FROM subscriptions WHERE account_id = ?").bind(accountId).first()
            : null;
          reservationReleaseSnapshots.push({ sessionId: "cs_live_routecheckout_1", durableStatus: subscriptionRow?.status ?? null });
          return Response.json({ id: "cs_live_routecheckout_1", status: "complete", subscription: liveSubscriptionId });
        }
        throw new Error(`unexpected Stripe request: ${init.method} ${url.pathname}`);
      },
    });
    baseUrl = await start(server);

    const sessionHeaders = { host: new URL(LIVE_ORIGIN).host, origin: LIVE_ORIGIN, "content-type": "application/json" };
    const challengeResponse = await request(`${baseUrl}/api/auth/challenge`, {
      method: "POST",
      headers: sessionHeaders,
      body: JSON.stringify({ address: account.address, chainId: 1 }),
    });
    assert.equal(challengeResponse.status, 200, `challenge failed: ${await challengeResponse.clone().text()}`);
    const challenge = await challengeResponse.json();
    const verified = await request(`${baseUrl}/api/auth/verify`, {
      method: "POST",
      headers: { ...sessionHeaders, cookie: challengeResponse.headers.get("set-cookie").split(";")[0] },
      body: JSON.stringify({ message: challenge.message, signature: await account.signMessage({ message: challenge.message }) }),
    });
    assert.equal(verified.status, 200, `sign-in failed: ${await verified.clone().text()}`);
    authenticatedHeaders = { host: new URL(LIVE_ORIGIN).host, origin: LIVE_ORIGIN, cookie: verified.headers.getSetCookie()[0].split(";")[0] };
    const session = await (await request(`${baseUrl}/api/session`, { headers: authenticatedHeaders })).json();
    accountId = session.data.accountId;
    assert.match(accountId, /^acct_/);
  });

  after(async () => {
    if (server) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    db?.close();
  });

  it("retries live Checkout reservation cleanup after a transient signed webhook failure", async () => {
    const firstCheckout = await request(`${baseUrl}/api/billing/checkout`, {
      method: "POST",
      headers: { ...authenticatedHeaders, "content-type": "application/json", "idempotency-key": "livecheckout_first_123456" },
      body: JSON.stringify({ planId: "starter" }),
    });
    assert.equal(firstCheckout.status, 200, `initial live checkout failed: ${await firstCheckout.clone().text()}`);
    const firstUrl = (await firstCheckout.json()).data.url;
    assert.equal(firstUrl, "https://checkout.stripe.com/c/pay/cs_live_routecheckout_1");

    const createdEvent = await postLiveSubscriptionEvent("evt_route_livecheckout_created", "customer.subscription.created");
    const createdResponse = await createdEvent.response.json();
    assert.equal(createdEvent.response.status, 503, JSON.stringify(createdResponse));
    assert.equal(createdResponse.error.code, "BILLING_CHECKOUT_RESERVATION_RELEASE_UNAVAILABLE");
    assert.deepEqual(reservationReleaseSnapshots, [], "the first synthetic Stripe read fails before a release can be verified");

    const createdReplay = await postLiveSubscriptionEvent("evt_route_livecheckout_created", "customer.subscription.created");
    const replayResponse = await createdReplay.response.json();
    assert.equal(createdReplay.response.status, 200, JSON.stringify(replayResponse));
    assert.equal(replayResponse.data.state, "duplicate", "the signed replay retries cleanup without applying subscription state twice");
    assert.deepEqual(reservationReleaseSnapshots, [{ sessionId: "cs_live_routecheckout_1", durableStatus: "active" }], "release verifies the completed session only after the subscription row is durable");

    let session = await (await request(`${baseUrl}/api/session`, { headers: authenticatedHeaders })).json();
    assert.equal(session.data.planId, "starter");
    assert.equal(session.data.subscriptionStatus, "active");

    liveSubscriptionStatus = "canceled";
    const deletedEvent = await postLiveSubscriptionEvent("evt_route_livecheckout_deleted", "customer.subscription.deleted");
    const deletedResponse = await deletedEvent.response.json();
    assert.equal(deletedEvent.response.status, 200, JSON.stringify(deletedResponse));
    assert.equal(deletedResponse.data.state, "applied");
    session = await (await request(`${baseUrl}/api/session`, { headers: authenticatedHeaders })).json();
    assert.equal(session.data.planId, "free");
    assert.equal(session.data.subscriptionStatus, "canceled");

    const secondCheckout = await request(`${baseUrl}/api/billing/checkout`, {
      method: "POST",
      headers: { ...authenticatedHeaders, "content-type": "application/json", "idempotency-key": "livecheckout_second_123456" },
      body: JSON.stringify({ planId: "starter" }),
    });
    assert.equal(secondCheckout.status, 200, `replacement live checkout failed: ${await secondCheckout.clone().text()}`);
    const secondUrl = (await secondCheckout.json()).data.url;
    assert.equal(secondUrl, "https://checkout.stripe.com/c/pay/cs_live_routecheckout_2");
    const checkoutPosts = providerCalls.filter(call => call.method === "POST" && call.path === "/v1/checkout/sessions");
    assert.equal(checkoutPosts.length, 2, "a canceled live subscription can start a fresh Checkout session");
    assert.notEqual(checkoutPosts[0].idempotencyKey, checkoutPosts[1].idempotencyKey);
  });

  it("acknowledges a live webhook with a retained sandbox reservation without querying live Stripe", async () => {
    const staleTestSession = "cs_test_stale_webhook_session";
    const reservationRow = await db.prepare("SELECT stripe_live_session_id FROM stripe_checkout_reservations WHERE account_id = ?").bind(accountId).first();
    assert.equal(reservationRow?.stripe_live_session_id, "cs_live_routecheckout_2");
    await db.prepare(`UPDATE stripe_checkout_reservations
      SET stripe_session_id = ?, stripe_live_session_id = NULL
      WHERE account_id = ?`).bind(staleTestSession, accountId).run();

    liveSubscriptionStatus = "active";
    const providerCallOffset = providerCalls.length;
    const event = await postLiveSubscriptionEvent("evt_route_livecheckout_test_reservation", "customer.subscription.updated");
    const response = await event.response.json();
    assert.equal(event.response.status, 200, JSON.stringify(response));
    assert.equal(response.data.state, "applied");
    assert.equal(providerCalls.slice(providerCallOffset).some(call => call.path.includes(staleTestSession)), false);
    assert.equal(await db.prepare("SELECT account_id FROM stripe_checkout_reservations WHERE account_id = ?").bind(accountId).first(), null,
      "the obsolete sandbox reservation is removed after the live subscription state is durable");
  });
});

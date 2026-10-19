import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createStripeBilling } from "./stripe-billing.mjs";
import { createTenantDirectory } from "./tenant-directory.mjs";
import { createD1StripeCheckoutReservationStore, createMemoryStripeCheckoutReservationStore } from "./storage/stripe-checkout-reservation-store.mjs";
import { createSqliteD1 } from "./storage/d1-sqlite-shim.mjs";

const PRICE_STARTER = "price_startertest";
const PRICE_PRO = "price_protest";
const LIVE_PRICE_STARTER = "price_starterlive";
const LIVE_PRICE_PRO = "price_prolive";
const CHECKOUT_RESERVATION_MIGRATION = readFileSync(new URL("../migrations/0043_stripe_checkout_reservations.sql", import.meta.url), "utf8");
const LIVE_CHECKOUT_RESERVATION_MIGRATION = readFileSync(new URL("../migrations/0047_stripe_live_checkout_reservations.sql", import.meta.url), "utf8");
const env = {
  STRIPE_BILLING_MODE: "test",
  STRIPE_SECRET_KEY: "sk_test_nodehub",
  STRIPE_WEBHOOK_SECRET: "whsec_test_nodehub",
  STRIPE_PRICE_STARTER: PRICE_STARTER,
  STRIPE_PRICE_PRO: PRICE_PRO,
  STRIPE_PORTAL_CONFIGURATION_ID: "bpc_nodehubtest",
};
const liveEnv = {
  STRIPE_BILLING_MODE: "live",
  STRIPE_SECRET_KEY: "sk_live_synthetic",
  STRIPE_WEBHOOK_SECRET: "whsec_live_synthetic",
  STRIPE_WEBHOOK_ENDPOINT_ID: "we_nodehublive",
  STRIPE_LIVE_SETUP_VERIFIED: "1",
  STRIPE_LIVE_BILLING_ACCEPTED: "1",
  STRIPE_PRICE_STARTER: LIVE_PRICE_STARTER,
  STRIPE_PRICE_PRO: LIVE_PRICE_PRO,
  STRIPE_PORTAL_CONFIGURATION_ID: "bpc_nodehublive",
  NODE_ENV: "production",
  NODEHUB_DEPLOYMENT: "cloudflare-workers",
  UNETWORK_ALLOWED_ORIGINS: "https://manage.unetworknodes.io",
};
const walletAddress = `0x${"a".repeat(40)}`;

function fixture() {
  const tenantDirectory = createTenantDirectory({ now: () => Date.parse("2026-10-18T12:00:00.000Z") });
  const tenant = tenantDirectory.provisionForIdentity({ subjectId: "billing-test-subject", walletAddress });
  const session = { tenantId: tenant.accountId, organizationId: tenant.organizationId, subjectId: tenant.owner.subjectId, walletAddress: tenant.owner.walletAddress };
  return { tenantDirectory, tenant, session };
}

function price(id, amount, livemode = false) {
  return { id, livemode, active: true, type: "recurring", billing_scheme: "per_unit", currency: "usd", unit_amount: amount, recurring: { interval: "month", interval_count: 1 } };
}

function amountForPrice(id) { return id === PRICE_STARTER ? 900 : 1900; }

function portalConfiguration(overrides = {}, billingEnv = env) {
  return {
    id: billingEnv.STRIPE_PORTAL_CONFIGURATION_ID,
    active: true,
    livemode: billingEnv.STRIPE_BILLING_MODE === "live",
    features: {
      payment_method_update: { enabled: true },
      invoice_history: { enabled: true },
      subscription_cancel: { enabled: true, mode: "at_period_end", proration_behavior: "none" },
      subscription_update: { enabled: true, default_allowed_updates: ["price"], proration_behavior: "none", products: [{ product: "prod_nodehub", prices: [billingEnv.STRIPE_PRICE_STARTER, billingEnv.STRIPE_PRICE_PRO] }] },
    },
    ...overrides,
  };
}

function liveProviderFetch(calls, overrides = {}) {
  const endpoint = {
    id: liveEnv.STRIPE_WEBHOOK_ENDPOINT_ID,
    status: "enabled",
    livemode: true,
    url: "https://manage.unetworknodes.io/api/billing/webhook",
    enabled_events: ["customer.subscription.deleted", "customer.subscription.updated", "customer.subscription.created"],
    ...overrides.endpoint,
  };
  const account = { charges_enabled: true, payouts_enabled: true, details_submitted: true, ...overrides.account };
  return async (input, init) => {
    const url = new URL(input);
    const call = { path: url.pathname, method: init.method, headers: init.headers, body: init.body };
    calls.push(call);
    if (url.pathname === "/v1/account") return Response.json(account);
    if (url.pathname === `/v1/webhook_endpoints/${liveEnv.STRIPE_WEBHOOK_ENDPOINT_ID}`) return Response.json(endpoint);
    if (url.pathname.startsWith("/v1/prices/")) {
      const id = url.pathname.split("/").at(-1);
      const prices = overrides.prices ?? {};
      return Response.json(prices[id] ?? price(id, id === LIVE_PRICE_STARTER ? 900 : 1900, true));
    }
    if (url.pathname === `/v1/billing_portal/configurations/${liveEnv.STRIPE_PORTAL_CONFIGURATION_ID}`) {
      return Response.json(overrides.portal ?? portalConfiguration({}, liveEnv));
    }
    if (url.pathname === "/v1/checkout/sessions") {
      return Response.json({ id: "cs_live_nodehub", url: "https://checkout.stripe.com/c/pay/cs_live_nodehub" });
    }
    if (url.pathname === "/v1/billing_portal/sessions") {
      return Response.json({ url: "https://billing.stripe.com/p/session/live" });
    }
    if (url.pathname === "/v1/invoices") return Response.json({ data: [] });
    throw new Error(`unexpected Stripe path: ${url.pathname}`);
  };
}

test("billing stays closed unless test key, webhook secret, and test mode agree", async () => {
  const { tenantDirectory, session } = fixture();
  let calls = 0;
  const billing = createStripeBilling({ tenantDirectory, stripeFetch: async () => { calls += 1; throw new Error("unexpected Stripe call"); } });
  const status = await billing.status(session);
  assert.equal(status.configured, false);
  assert.equal(status.checkoutAvailable, false);
  assert.equal(status.portalAvailable, false);
  assert.deepEqual(status.availablePlans, []);
  assert.equal(calls, 0);

  const live = createStripeBilling({ env: { ...liveEnv, STRIPE_LIVE_SETUP_VERIFIED: "0" }, tenantDirectory, stripeFetch: async () => { calls += 1; throw new Error("must remain closed"); } });
  await assert.rejects(live.checkout(session, { origin: "https://manage.unetworknodes.io", planId: "starter", idempotencyKey: "a".repeat(20) }), { code: "LIVE_BILLING_NOT_ACCEPTED", status: 503 });
  assert.equal(live.configuration.active, false);
  assert.equal(calls, 0);

  const testWithLiveFlags = createStripeBilling({ env: { ...env, STRIPE_LIVE_SETUP_VERIFIED: "1" }, tenantDirectory, stripeFetch: async () => { calls += 1; throw new Error("test mode must remain closed"); } });
  assert.equal((await testWithLiveFlags.status(session)).configured, false);
  await assert.rejects(testWithLiveFlags.checkout(session, { origin: "https://manage.unetworknodes.io", planId: "starter", idempotencyKey: "b".repeat(20) }), { code: "BILLING_NOT_CONFIGURED", status: 503 });
  assert.equal(calls, 0);
});

test("live activation requires every explicit environment acknowledgment and production binding", async () => {
  const { tenantDirectory, session } = fixture();
  const invalidConfigs = [
    { ...liveEnv, STRIPE_LIVE_SETUP_VERIFIED: "0" },
    { ...liveEnv, STRIPE_LIVE_BILLING_ACCEPTED: "0" },
    { ...liveEnv, STRIPE_SECRET_KEY: "sk_test_wrong_mode" },
    { ...liveEnv, STRIPE_WEBHOOK_ENDPOINT_ID: undefined },
    { ...liveEnv, STRIPE_PRICE_STARTER: undefined },
    { ...liveEnv, STRIPE_PORTAL_CONFIGURATION_ID: undefined },
    { ...liveEnv, NODE_ENV: "development" },
    { ...liveEnv, NODEHUB_DEPLOYMENT: "single-process" },
    { ...liveEnv, UNETWORK_ALLOWED_ORIGINS: "https://other.example" },
  ];
  for (const config of invalidConfigs) {
    let calls = 0;
    const billing = createStripeBilling({ env: config, tenantDirectory, stripeFetch: async () => { calls += 1; throw new Error("closed activation must not call Stripe"); } });
    assert.equal(billing.configuration.active, false);
    assert.equal((await billing.status(session)).checkoutAvailable, false);
    await assert.rejects(billing.checkout(session, { origin: "https://manage.unetworknodes.io", planId: "starter", idempotencyKey: "g".repeat(32) }), { code: "LIVE_BILLING_NOT_ACCEPTED", status: 503 });
    assert.equal(calls, 0);
  }
});

test("live billing verifies account, exact webhook, live Prices, and live portal before Checkout and portal sessions", async () => {
  const { tenantDirectory, tenant, session } = fixture();
  const calls = [];
  const reservations = createMemoryStripeCheckoutReservationStore();
  const billing = createStripeBilling({ env: liveEnv, tenantDirectory, checkoutReservationStore: reservations, stripeFetch: liveProviderFetch(calls) });

  const status = await billing.status(session);
  assert.equal(status.configured, true);
  assert.equal(status.liveBillingBlocked, false);
  assert.equal(status.checkoutAvailable, true);
  assert.equal(status.portalAvailable, false);
  assert.deepEqual(status.availablePlans.map(({ planId, amount, currency }) => ({ planId, amount, currency })), [
    { planId: "starter", amount: 900, currency: "USD" },
    { planId: "pro", amount: 1900, currency: "USD" },
  ]);
  assert.deepEqual(calls.map(call => call.method), Array(calls.length).fill("GET"));

  const checkout = await billing.checkout(session, { origin: "https://manage.unetworknodes.io", planId: "starter", idempotencyKey: "l".repeat(32) });
  assert.equal(checkout.url, "https://checkout.stripe.com/c/pay/cs_live_nodehub");
  const checkoutWrite = calls.find(call => call.path === "/v1/checkout/sessions");
  assert.equal(checkoutWrite.method, "POST");
  assert.equal(checkoutWrite.headers["idempotency-key"], `nodehub:checkout:live:${tenant.accountId}:${"l".repeat(32)}`);
  assert.equal(new URLSearchParams(checkoutWrite.body).get("line_items[0][price]"), LIVE_PRICE_STARTER);

  tenantDirectory.applySubscriptionEvent({ eventId: "evt_live_portal_fixture", accountId: tenant.accountId, planId: "starter", status: "active", customerId: "cus_livefixture", subscriptionId: "sub_livefixture" });
  const portal = await billing.portal(session, { origin: "https://manage.unetworknodes.io", idempotencyKey: "m".repeat(32) });
  assert.equal(portal.url, "https://billing.stripe.com/p/session/live");
  const portalWrite = calls.find(call => call.path === "/v1/billing_portal/sessions");
  assert.equal(portalWrite.method, "POST");
  assert.equal(new URLSearchParams(portalWrite.body).get("customer"), "cus_livefixture");
  assert.equal(new URLSearchParams(portalWrite.body).get("configuration"), liveEnv.STRIPE_PORTAL_CONFIGURATION_ID);
  assert.equal(portalWrite.headers["idempotency-key"], `nodehub:portal:live:${tenant.accountId}:${"m".repeat(32)}`);
  assert.equal(calls.filter(call => call.method === "POST").length, 2);
  assert.equal(calls.every(call => call.headers.authorization === `Bearer ${liveEnv.STRIPE_SECRET_KEY}`), true);
});

test("Checkout reservation release makes provider and D1 cleanup failures retryable", async () => {
  const { tenantDirectory, tenant } = fixture();
  const subscriptionId = "sub_releasefailure";
  const sessionId = "cs_test_releasefailure";
  const unavailable = { claim: async () => null, complete: async () => true, ready: async () => true };
  const makeReservationStore = overrides => ({
    ...unavailable,
    get: async () => ({ sessionId }),
    release: async () => true,
    ...overrides,
  });
  const makeBilling = ({ reservationStore, stripeFetch }) => createStripeBilling({
    env,
    tenantDirectory,
    checkoutReservationStore: reservationStore,
    stripeFetch,
  });
  const releaseInput = { accountId: tenant.accountId, subscriptionId };

  const failedD1Read = makeBilling({
    reservationStore: makeReservationStore({ get: async () => { throw new Error("synthetic D1 read failure"); } }),
    stripeFetch: async () => { throw new Error("Stripe must not be called after D1 read fails"); },
  });
  await assert.rejects(failedD1Read.releaseCheckoutReservationForSubscription(releaseInput), {
    code: "BILLING_CHECKOUT_RESERVATION_RELEASE_UNAVAILABLE", status: 503,
  });

  const failedStripeRead = makeBilling({
    reservationStore: makeReservationStore(),
    stripeFetch: async () => { throw new Error("synthetic Stripe read failure"); },
  });
  await assert.rejects(failedStripeRead.releaseCheckoutReservationForSubscription(releaseInput), {
    code: "BILLING_CHECKOUT_RESERVATION_RELEASE_UNAVAILABLE", status: 503,
  });

  const notFoundReleases = [];
  const notFound = makeBilling({
    reservationStore: makeReservationStore({ release: async input => { notFoundReleases.push(input); return true; } }),
    stripeFetch: async () => Response.json({ error: { message: "No such checkout session" } }, { status: 404 }),
  });
  assert.equal(await notFound.releaseCheckoutReservationForSubscription(releaseInput), true);
  assert.deepEqual(notFoundReleases, [{ accountId: tenant.accountId, sessionId }], "a permanently missing session clears only its exact account reservation");

  const failedD1Release = makeBilling({
    reservationStore: makeReservationStore({ release: async () => { throw new Error("synthetic D1 delete failure"); } }),
    stripeFetch: async () => Response.json({ id: sessionId, status: "complete", subscription: subscriptionId }),
  });
  await assert.rejects(failedD1Release.releaseCheckoutReservationForSubscription(releaseInput), {
    code: "BILLING_CHECKOUT_RESERVATION_RELEASE_UNAVAILABLE", status: 503,
  });

  const noReservation = makeBilling({
    reservationStore: makeReservationStore({ get: async () => null }),
    stripeFetch: async () => { throw new Error("Stripe must not be called when there is no reservation"); },
  });
  assert.equal(await noReservation.releaseCheckoutReservationForSubscription(releaseInput), false);

  const mismatchedSession = makeBilling({
    reservationStore: makeReservationStore(),
    stripeFetch: async () => Response.json({ id: sessionId, status: "open", subscription: subscriptionId }),
  });
  assert.equal(await mismatchedSession.releaseCheckoutReservationForSubscription(releaseInput), false);
});

test("live reservation release discards stale test sessions without crossing Stripe modes", async () => {
  const { tenantDirectory, tenant } = fixture();
  const reservations = createMemoryStripeCheckoutReservationStore();
  const testClaim = await reservations.claim({ accountId: tenant.accountId, planId: "starter", idempotencyKey: "legacycheckoutkey_123456", nowSeconds: Math.floor(Date.now() / 1000) });
  await reservations.complete({ accountId: tenant.accountId, idempotencyKey: testClaim.reservation.idempotencyKey, sessionId: "cs_test_legacy_webhook" });
  const liveCalls = [];
  const liveBilling = createStripeBilling({ env: liveEnv, tenantDirectory, checkoutReservationStore: reservations, stripeFetch: async (input, init) => {
    liveCalls.push({ path: new URL(input).pathname, method: init.method });
    throw new Error("live Stripe must not be queried with a test session ID");
  } });

  assert.equal(await liveBilling.releaseCheckoutReservationForSubscription({ accountId: tenant.accountId, subscriptionId: "sub_staletestres" }), true);
  assert.equal(await reservations.get({ accountId: tenant.accountId }), null);
  assert.deepEqual(liveCalls, []);

  const liveClaim = await reservations.claim({ accountId: tenant.accountId, planId: "starter", idempotencyKey: "newlivecheckoutkey_123456", nowSeconds: Math.floor(Date.now() / 1000) });
  await reservations.complete({ accountId: tenant.accountId, idempotencyKey: liveClaim.reservation.idempotencyKey, sessionId: "cs_live_keep_in_test" });
  const testCalls = [];
  const testBilling = createStripeBilling({ env, tenantDirectory, checkoutReservationStore: reservations, stripeFetch: async input => {
    testCalls.push(new URL(input).pathname);
    throw new Error("test Stripe must not be queried with a live session ID");
  } });
  assert.equal(await testBilling.releaseCheckoutReservationForSubscription({ accountId: tenant.accountId, subscriptionId: "sub_staletestres" }), false);
  assert.equal((await reservations.get({ accountId: tenant.accountId })).sessionId, "cs_live_keep_in_test");
  assert.deepEqual(testCalls, []);
});

test("live readiness fails closed for unready account, wrong webhook, test Price, or test portal", async () => {
  const invalidResponses = [
    { account: { charges_enabled: false } },
    { account: { payouts_enabled: false } },
    { endpoint: { url: "https://attacker.example/api/billing/webhook" } },
    { endpoint: { enabled_events: ["customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted", "invoice.paid"] } },
    { prices: { [LIVE_PRICE_STARTER]: price(LIVE_PRICE_STARTER, 900, false) } },
    { portal: portalConfiguration({ livemode: false }, liveEnv) },
  ];
  for (const responses of invalidResponses) {
    const { tenantDirectory, session } = fixture();
    const calls = [];
    const billing = createStripeBilling({ env: liveEnv, tenantDirectory, stripeFetch: liveProviderFetch(calls, responses) });
    const status = await billing.status(session);
    assert.equal(status.configured, false);
    assert.equal(status.liveBillingBlocked, true);
    assert.equal(status.checkoutAvailable, false);
    assert.equal(status.portalAvailable, false);
    await assert.rejects(billing.checkout(session, { origin: "https://manage.unetworknodes.io", planId: "starter", idempotencyKey: "f".repeat(32) }), { code: "LIVE_BILLING_NOT_ACCEPTED", status: 503 });
    assert.equal(calls.some(call => call.method === "POST"), false);
  }
});

test("Checkout reservations cannot cross between test and live Stripe session IDs", async () => {
  const { tenantDirectory, session } = fixture();
  const reservations = createMemoryStripeCheckoutReservationStore();
  const liveCalls = [];
  const liveBilling = createStripeBilling({ env: liveEnv, tenantDirectory, checkoutReservationStore: reservations, stripeFetch: liveProviderFetch(liveCalls) });
  await liveBilling.checkout(session, { origin: "https://manage.unetworknodes.io", planId: "starter", idempotencyKey: "v".repeat(32) });

  const testCalls = [];
  const testBilling = createStripeBilling({ env, tenantDirectory, checkoutReservationStore: reservations, stripeFetch: async (input, init) => {
    const url = new URL(input);
    testCalls.push({ path: url.pathname, method: init.method });
    if (url.pathname.startsWith("/v1/prices/")) return Response.json(price(url.pathname.split("/").at(-1), amountForPrice(url.pathname.split("/").at(-1))));
    throw new Error(`unexpected test Stripe path: ${url.pathname}`);
  } });
  await assert.rejects(testBilling.checkout(session, { origin: "https://manage.unetworknodes.io", planId: "starter", idempotencyKey: "w".repeat(32) }), { code: "BILLING_CHECKOUT_SESSION_MODE_MISMATCH", status: 409 });
  assert.equal(testCalls.some(call => call.path === "/v1/checkout/sessions"), false);
});

test("live Checkout discards a retained sandbox session without querying live Stripe for it", async () => {
  const { tenantDirectory, session, tenant } = fixture();
  const reservations = createMemoryStripeCheckoutReservationStore();
  const old = await reservations.claim({ accountId: tenant.accountId, planId: "starter", idempotencyKey: "legacycheckoutkey_123456", nowSeconds: Math.floor(Date.now() / 1000) });
  await reservations.complete({ accountId: tenant.accountId, idempotencyKey: old.reservation.idempotencyKey, sessionId: "cs_test_legacy_session" });
  const calls = [];
  const billing = createStripeBilling({ env: liveEnv, tenantDirectory, checkoutReservationStore: reservations, stripeFetch: liveProviderFetch(calls) });

  const result = await billing.checkout(session, { origin: "https://manage.unetworknodes.io", planId: "starter", idempotencyKey: "newlivecheckoutkey_123456" });
  assert.equal(result.url, "https://checkout.stripe.com/c/pay/cs_live_nodehub");
  assert.equal(calls.some(call => call.path.includes("cs_test_legacy_session")), false);
  assert.equal((await reservations.get({ accountId: tenant.accountId })).sessionId, "cs_live_nodehub");
});

test("live Checkout persists its session through the migrated D1 reservation store", async t => {
  const { tenantDirectory, session, tenant } = fixture();
  const db = createSqliteD1();
  t.after(() => db.close());
  db.exec("CREATE TABLE accounts (id TEXT PRIMARY KEY) STRICT;");
  await db.prepare("INSERT INTO accounts (id) VALUES (?)").bind(tenant.accountId).run();
  db.exec(CHECKOUT_RESERVATION_MIGRATION);
  db.exec(LIVE_CHECKOUT_RESERVATION_MIGRATION);
  const reservations = createD1StripeCheckoutReservationStore({ db });
  const priorTestReservation = await reservations.claim({ accountId: tenant.accountId, planId: "starter", idempotencyKey: "legacyd1checkoutkey_123456", nowSeconds: Math.floor(Date.now() / 1000) });
  await reservations.complete({ accountId: tenant.accountId, idempotencyKey: priorTestReservation.reservation.idempotencyKey, sessionId: "cs_test_legacyd1session" });
  const calls = [];
  const billing = createStripeBilling({ env: liveEnv, tenantDirectory, checkoutReservationStore: reservations, stripeFetch: liveProviderFetch(calls) });

  const result = await billing.checkout(session, { origin: "https://manage.unetworknodes.io", planId: "pro", idempotencyKey: "d1livecheckoutkey_123456" });
  assert.equal(result.url, "https://checkout.stripe.com/c/pay/cs_live_nodehub");
  const row = await db.prepare("SELECT plan_id, stripe_session_id, stripe_live_session_id FROM stripe_checkout_reservations WHERE account_id = ?").bind(tenant.accountId).first();
  assert.equal(row.plan_id, "pro");
  assert.equal(row.stripe_session_id, null);
  assert.equal(row.stripe_live_session_id, "cs_live_nodehub");
  assert.equal(calls.some(call => call.path.includes("cs_test_legacyd1session")), false);
});

test("billing rollback to disabled keeps new actions closed without blocking the legacy read-only webhook bridge", async () => {
  const { tenantDirectory, tenant, session } = fixture();
  const rollbackEnv = { ...liveEnv, STRIPE_BILLING_MODE: "disabled", STRIPE_LIVE_SETUP_VERIFIED: "0", STRIPE_LIVE_BILLING_ACCEPTED: "0" };
  const calls = [];
  const billing = createStripeBilling({ env: rollbackEnv, tenantDirectory, stripeFetch: async (input, init) => {
    const url = new URL(input);
    calls.push({ path: url.pathname, method: init.method });
    return Response.json({
      id: "sub_rollbackfixture",
      livemode: true,
      customer: "cus_rollbackfixture",
      status: "canceled",
      current_period_end: 1_800_000_000,
      metadata: { nodehubAccountId: tenant.accountId },
      items: { data: [{ quantity: 1, price: { id: LIVE_PRICE_STARTER } }] },
    });
  } });
  const status = await billing.status(session);
  assert.equal(status.configured, false);
  assert.equal(status.checkoutAvailable, false);
  assert.equal(status.portalAvailable, false);
  assert.equal((await billing.invoices(session)).available, false);
  await assert.rejects(billing.checkout(session, { origin: "https://manage.unetworknodes.io", planId: "starter", idempotencyKey: "r".repeat(32) }), { code: "BILLING_NOT_CONFIGURED", status: 503 });
  await assert.rejects(billing.portal(session, { origin: "https://manage.unetworknodes.io", idempotencyKey: "s".repeat(32) }), { code: "BILLING_NOT_CONFIGURED", status: 503 });
  assert.deepEqual(calls, []);
  const reconciled = await billing.reconcileLegacyLiveWebhook({ livemode: true, data: { object: { id: "sub_rollbackfixture", metadata: { nodehubAccountId: tenant.accountId } } } });
  assert.equal(reconciled.status, "canceled");
  assert.deepEqual(calls, [{ path: "/v1/subscriptions/sub_rollbackfixture", method: "GET" }]);
});

test("status returns only configured recurring Prices and server-owned plan details", async () => {
  const { tenantDirectory, session } = fixture();
  const calls = [];
  const billing = createStripeBilling({ env, tenantDirectory, stripeFetch: async (input, init) => {
    const url = new URL(input);
    calls.push({ url, init });
    const id = url.pathname.split("/").at(-1);
    if (url.pathname.startsWith("/v1/prices/")) return Response.json(price(id, id === PRICE_STARTER ? 900 : 1900));
    throw new Error(`unexpected Stripe path: ${url.pathname}`);
  } });
  const status = await billing.status(session);
  assert.equal(status.configured, true);
  assert.equal(status.checkoutAvailable, true);
  assert.equal(status.currentPlan.id, "free");
  assert.equal(status.currentPlan.monthlyAiRuns, 10);
  assert.equal(status.currentPlan.monthlyPrice.unitAmount, 0);
  assert.deepEqual(status.availablePlans.map(({ planId, amount, currency, interval, monthlyAiRuns, recommendedFor }) => ({ planId, amount, currency, interval, monthlyAiRuns, recommendedFor })), [
    { planId: "starter", amount: 900, currency: "USD", interval: "month", monthlyAiRuns: 50, recommendedFor: "3–7 nodes" },
    { planId: "pro", amount: 1900, currency: "USD", interval: "month", monthlyAiRuns: 125, recommendedFor: "8+ nodes or a larger ULO" },
  ]);
  assert.equal(calls.every(({ init }) => init.headers.authorization === "Bearer sk_test_nodehub"), true);
});

test("billing status presents paid cancellation and delinquency as Free while retaining customer portal access", async () => {
  const { tenantDirectory, tenant, session } = fixture();
  tenantDirectory.applySubscriptionEvent({
    eventId: "evt_status_cancel_scheduled",
    accountId: tenant.accountId,
    planId: "operator",
    status: "active",
    customerId: "cus_status_transition",
    subscriptionId: "sub_status_transition",
    cancelAtPeriodEnd: true,
  });
  const billing = createStripeBilling({ env, tenantDirectory, stripeFetch: async input => {
    const url = new URL(input);
    if (url.pathname.startsWith("/v1/prices/")) {
      const id = url.pathname.split("/").at(-1);
      return Response.json(price(id, amountForPrice(id)));
    }
    if (url.pathname === "/v1/billing_portal/configurations/bpc_nodehubtest") return Response.json(portalConfiguration());
    throw new Error(`unexpected Stripe path: ${url.pathname}`);
  } });

  const scheduled = await billing.status(session);
  assert.equal(scheduled.currentPlan.id, "starter");
  assert.equal(scheduled.currentPlan.monthlyAiRuns, 50);
  assert.equal(scheduled.subscription.cancelAtPeriodEnd, true);

  tenantDirectory.applySubscriptionEvent({
    eventId: "evt_status_canceled",
    accountId: tenant.accountId,
    planId: "operator",
    status: "canceled",
    customerId: "cus_status_transition",
    subscriptionId: "sub_status_transition",
    cancelAtPeriodEnd: false,
  });
  const canceled = await billing.status(session);
  assert.equal(canceled.currentPlan.id, "free");
  assert.equal(canceled.currentPlan.monthlyAiRuns, 10);
  assert.equal(canceled.subscription.customerLinked, true);
  assert.equal(canceled.portalAvailable, true);
  assert.equal(canceled.invoiceHistoryAvailable, true);
});

test("status and Checkout reject Stripe Prices that do not match the approved monthly catalog amount", async () => {
  const { tenantDirectory, session } = fixture();
  const billing = createStripeBilling({ env, tenantDirectory, stripeFetch: async input => {
    const url = new URL(input);
    if (url.pathname.startsWith("/v1/prices/")) {
      const id = url.pathname.split("/").at(-1);
      return Response.json(price(id, id === PRICE_STARTER ? 800 : 1900));
    }
    throw new Error(`unexpected Stripe path: ${url.pathname}`);
  } });
  const status = await billing.status(session);
  assert.deepEqual(status.availablePlans.map(plan => plan.planId), ["pro"]);
  await assert.rejects(billing.checkout(session, { origin: "https://manage.unetworknodes.io", planId: "starter", idempotencyKey: "p".repeat(32) }), { code: "BILLING_PRICE_NOT_READY", status: 503 });
});

test("status explains when the durable Checkout reservation migration is missing", async () => {
  const { tenantDirectory, session } = fixture();
  let stripeCalls = 0;
  const checkoutReservationStore = {
    claim: async () => ({ state: "conflict" }), complete: async () => true, release: async () => true,
    get: async () => null, ready: async () => false,
  };
  const billing = createStripeBilling({ env, tenantDirectory, checkoutReservationStore, stripeFetch: async input => {
    stripeCalls += 1;
    const url = new URL(input);
    if (url.pathname.startsWith("/v1/prices/")) return Response.json(price(url.pathname.split("/").at(-1), amountForPrice(url.pathname.split("/").at(-1))));
    if (url.pathname.endsWith("/billing_portal/configurations/bpc_nodehubtest")) return Response.json(portalConfiguration());
    throw new Error(`unexpected Stripe path: ${url.pathname}`);
  } });
  const status = await billing.status(session);
  assert.equal(status.checkoutAvailable, false);
  assert.match(status.checkoutUnavailableReason, /Apply the billing database migration/);
  const callsBeforeCheckout = stripeCalls;
  await assert.rejects(billing.checkout(session, { origin: "https://manage.unetworknodes.io", planId: "starter", idempotencyKey: "z".repeat(32) }), { code: "BILLING_CHECKOUT_RESERVATION_UNAVAILABLE", status: 503 });
  assert.equal(stripeCalls, callsBeforeCheckout, "a missing additive reservation schema prevents Stripe egress and Checkout creation");
});

test("Checkout accepts only a configured plan, uses safe return URLs, and is idempotent", async () => {
  const { tenantDirectory, tenant, session } = fixture();
  const captured = [];
  const billing = createStripeBilling({ env, tenantDirectory, stripeFetch: async (input, init) => {
    const url = new URL(input);
    captured.push({ url, init });
    if (url.pathname.startsWith("/v1/prices/")) return Response.json(price(url.pathname.split("/").at(-1), amountForPrice(url.pathname.split("/").at(-1))));
    return Response.json({ id: "cs_test_nodehub", url: "https://checkout.stripe.com/c/pay/cs_test_nodehub" });
  } });
  const result = await billing.checkout(session, { origin: "https://manage.unetworknodes.io", planId: "starter", idempotencyKey: "c".repeat(32) });
  assert.equal(result.url, "https://checkout.stripe.com/c/pay/cs_test_nodehub");
  assert.equal(captured[0].url.pathname, `/v1/prices/${PRICE_STARTER}`);
  assert.equal(captured[1].url.pathname, "/v1/checkout/sessions");
  assert.equal(captured[1].init.headers["idempotency-key"], `nodehub:checkout:${tenant.accountId}:${"c".repeat(32)}`);
  const params = new URLSearchParams(captured[1].init.body);
  assert.equal(params.get("mode"), "subscription");
  assert.equal(params.get("line_items[0][price]"), PRICE_STARTER);
  assert.equal(params.get("client_reference_id"), tenant.accountId);
  assert.equal(params.get("subscription_data[metadata][nodehubAccountId]"), tenant.accountId);
  assert.equal(params.get("subscription_data[metadata][nodehubPlanId]"), "starter");
  assert.equal(params.get("success_url"), "https://manage.unetworknodes.io/#/billing");
  assert.ok(Number(params.get("expires_at")) > Math.floor(Date.now() / 1000));
  const retry = await billing.checkout(session, { origin: "https://manage.unetworknodes.io", planId: "starter", idempotencyKey: "r".repeat(32) });
  assert.equal(retry.url, result.url);
  assert.equal(captured[3].init.headers["idempotency-key"], captured[1].init.headers["idempotency-key"], "another tab reuses the server-owned account reservation key");
  await assert.rejects(billing.checkout(session, { origin: "https://manage.unetworknodes.io", planId: "pro", idempotencyKey: "s".repeat(32) }), { code: "BILLING_CHECKOUT_IN_PROGRESS", status: 409 });
  await assert.rejects(billing.checkout(session, { origin: "https://manage.unetworknodes.io", planId: "pilot", idempotencyKey: "d".repeat(32) }), { code: "BILLING_PLAN_NOT_AVAILABLE", status: 400 });
  await assert.rejects(billing.checkout(session, { origin: "https://manage.unetworknodes.io", planId: "operator", idempotencyKey: "x".repeat(32) }), { code: "BILLING_PLAN_NOT_AVAILABLE", status: 400 });
  await assert.rejects(billing.checkout(session, { origin: "https://attacker.example/path", planId: "starter", idempotencyKey: "e".repeat(32) }), { code: "BILLING_ORIGIN_INVALID", status: 403 });
});

test("a retry reuses the pre-existing test-mode Stripe idempotency key", async () => {
  const { tenantDirectory, tenant, session } = fixture();
  const reservations = createMemoryStripeCheckoutReservationStore();
  const oldKey = "oldreservationkey_123456";
  await reservations.claim({ accountId: tenant.accountId, planId: "starter", idempotencyKey: oldKey, nowSeconds: Math.floor(Date.now() / 1000) });
  let checkoutRequest;
  const billing = createStripeBilling({ env, tenantDirectory, checkoutReservationStore: reservations, stripeFetch: async (input, init) => {
    const url = new URL(input);
    if (url.pathname.startsWith("/v1/prices/")) return Response.json(price(url.pathname.split("/").at(-1), amountForPrice(url.pathname.split("/").at(-1))));
    if (url.pathname === "/v1/checkout/sessions") {
      checkoutRequest = init;
      return Response.json({ id: "cs_test_retrycompat", url: "https://checkout.stripe.com/c/pay/cs_test_retrycompat" });
    }
    throw new Error(`unexpected Stripe path: ${url.pathname}`);
  } });

  await billing.checkout(session, { origin: "https://manage.unetworknodes.io", planId: "starter", idempotencyKey: "newrequestkey_123456" });
  assert.equal(checkoutRequest.headers["idempotency-key"], `nodehub:checkout:${tenant.accountId}:${oldKey}`);
});

test("expired Checkout is replaced only after Stripe confirms the old session expired", async () => {
  const { tenantDirectory, session, tenant } = fixture();
  let clock = Date.parse("2026-10-18T12:00:00.000Z");
  const calls = [];
  let createdSessions = 0;
  const billing = createStripeBilling({ env, tenantDirectory, now: () => clock, stripeFetch: async (input, init) => {
    const url = new URL(input);
    calls.push({ url, init });
    if (url.pathname.startsWith("/v1/prices/")) return Response.json(price(url.pathname.split("/").at(-1), amountForPrice(url.pathname.split("/").at(-1))));
    if (url.pathname.endsWith("/checkout/sessions/cs_test_session1")) return Response.json({ id: "cs_test_session1", status: "expired" });
    if (url.pathname === "/v1/checkout/sessions") {
      createdSessions += 1;
      return Response.json({ id: `cs_test_session${createdSessions}`, url: `https://checkout.stripe.com/c/pay/cs_test_session${createdSessions}` });
    }
    throw new Error(`unexpected Stripe path: ${url.pathname}`);
  } });
  await billing.checkout(session, { origin: "https://manage.unetworknodes.io", planId: "starter", idempotencyKey: "a".repeat(32) });
  clock += 24 * 60 * 60 * 1000 + 1000;
  const next = await billing.checkout(session, { origin: "https://manage.unetworknodes.io", planId: "pro", idempotencyKey: "b".repeat(32) });
  assert.equal(next.url, "https://checkout.stripe.com/c/pay/cs_test_session2");
  assert.deepEqual(calls.map(({ url }) => url.pathname), [
    `/v1/prices/${PRICE_STARTER}`,
    "/v1/checkout/sessions",
    `/v1/prices/${PRICE_PRO}`,
    "/v1/checkout/sessions/cs_test_session1",
    "/v1/checkout/sessions",
  ]);
  assert.ok(calls[1].init.headers["idempotency-key"].startsWith(`nodehub:checkout:${tenant.accountId}:`));
  assert.notEqual(calls[1].init.headers["idempotency-key"], calls[4].init.headers["idempotency-key"]);
});

test("a completed expired Checkout stays blocked until its subscription webhook is applied", async () => {
  const { tenantDirectory, session } = fixture();
  let clock = Date.parse("2026-10-18T12:00:00.000Z");
  const calls = [];
  const billing = createStripeBilling({ env, tenantDirectory, now: () => clock, stripeFetch: async (input, init) => {
    const url = new URL(input);
    calls.push({ url, init });
    if (url.pathname.startsWith("/v1/prices/")) return Response.json(price(url.pathname.split("/").at(-1), amountForPrice(url.pathname.split("/").at(-1))));
    if (url.pathname === "/v1/checkout/sessions") return Response.json({ id: "cs_test_completed", url: "https://checkout.stripe.com/c/pay/cs_test_completed" });
    return Response.json({ id: "cs_test_completed", status: "complete", subscription: "sub_testcompleted" });
  } });
  await billing.checkout(session, { origin: "https://manage.unetworknodes.io", planId: "starter", idempotencyKey: "c".repeat(32) });
  clock += 24 * 60 * 60 * 1000 + 1000;
  await assert.rejects(billing.checkout(session, { origin: "https://manage.unetworknodes.io", planId: "starter", idempotencyKey: "d".repeat(32) }), { code: "BILLING_CHECKOUT_SESSION_PENDING", status: 409 });
  assert.equal(calls.filter(({ url }) => url.pathname === "/v1/checkout/sessions").length, 1);
});

test("portal and invoice calls are scoped to the stored Stripe customer", async () => {
  const { tenantDirectory, tenant, session } = fixture();
  tenantDirectory.applySubscriptionEvent({ eventId: "evt_test_link", accountId: tenant.accountId, planId: "operator", status: "active", customerId: "cus_accounttest", subscriptionId: "sub_accounttest", currentPeriodEnd: "2027-01-15T00:00:00.000Z", cancelAtPeriodEnd: true });
  const calls = [];
  const billing = createStripeBilling({ env, tenantDirectory, stripeFetch: async (input, init) => {
    const url = new URL(input);
    calls.push({ url, init });
    if (url.pathname.endsWith("/billing_portal/configurations/bpc_nodehubtest")) return Response.json(portalConfiguration());
    if (url.pathname.endsWith("/billing_portal/sessions")) return Response.json({ url: "https://billing.stripe.com/p/session/test" });
    if (url.pathname.endsWith("/invoices")) return Response.json({ data: [
      { id: "in_test_1", number: "INV-1", status: "paid", currency: "usd", amount_due: 4900, amount_paid: 4900, created: 1790000000, hosted_invoice_url: "https://invoice.stripe.com/i/test", invoice_pdf: "https://pay.stripe.com/invoice/test/pdf" },
      { id: "in_test_2", status: "open", currency: "usd", amount_due: 4900, amount_paid: 0, created: 1790000001, hosted_invoice_url: "https://attacker.example/invoice", invoice_pdf: null },
    ] });
    throw new Error("unexpected Stripe path");
  } });
  const portal = await billing.portal(session, { origin: "https://manage.unetworknodes.io", idempotencyKey: "p".repeat(32) });
  assert.equal(portal.url, "https://billing.stripe.com/p/session/test");
  const portalParams = new URLSearchParams(calls[1].init.body);
  assert.equal(portalParams.get("customer"), "cus_accounttest");
  assert.equal(portalParams.get("configuration"), "bpc_nodehubtest");
  assert.equal(portalParams.get("return_url"), "https://manage.unetworknodes.io/#/billing");
  assert.equal(calls[1].init.headers["idempotency-key"], `nodehub:portal:${tenant.accountId}:${"p".repeat(32)}`);
  const invoices = await billing.invoices(session);
  assert.equal(calls[2].url.searchParams.get("customer"), "cus_accounttest");
  assert.equal(invoices.invoices.length, 2);
  assert.equal(invoices.invoices[0].hostedInvoiceUrl, "https://invoice.stripe.com/i/test");
  assert.equal(invoices.invoices[1].hostedInvoiceUrl, null);
  assert.equal(billing.configuration.livemode, false);
});

test("portal stays unavailable unless test configuration verifies plan changes and end-of-period cancellation", async () => {
  const { tenantDirectory, tenant, session } = fixture();
  tenantDirectory.applySubscriptionEvent({ eventId: "evt_test_link", accountId: tenant.accountId, planId: "operator", status: "active", customerId: "cus_accounttest", subscriptionId: "sub_accounttest", currentPeriodEnd: "2027-01-15T00:00:00.000Z" });
  let sessionCalls = 0;
  const billing = createStripeBilling({ env, tenantDirectory, stripeFetch: async input => {
    const url = new URL(input);
    if (url.pathname.startsWith("/v1/prices/")) return Response.json(price(url.pathname.split("/").at(-1), amountForPrice(url.pathname.split("/").at(-1))));
    if (url.pathname.endsWith("/billing_portal/configurations/bpc_nodehubtest")) return Response.json(portalConfiguration({ features: { invoice_history: { enabled: true } } }));
    if (url.pathname.endsWith("/billing_portal/sessions")) { sessionCalls += 1; return Response.json({ url: "https://billing.stripe.com/p/session/test" }); }
    throw new Error(`unexpected Stripe path: ${url.pathname}`);
  } });
  const status = await billing.status(session);
  assert.equal(status.portalAvailable, false);
  assert.match(status.portalUnavailableReason, /Configure Stripe portal/);
  await assert.rejects(billing.portal(session, { origin: "https://manage.unetworknodes.io", idempotencyKey: "p".repeat(32) }), { code: "BILLING_PORTAL_FEATURES_NOT_READY", status: 503 });
  assert.equal(sessionCalls, 0);
});

test("portal cannot introduce unconfigured Prices or unapproved quantity changes", async () => {
  const base = portalConfiguration().features;
  const invalidFeatures = [
    {
      ...base,
      subscription_update: {
        ...base.subscription_update,
        products: [...base.subscription_update.products, { product: "prod_other", prices: ["price_unmapped"] }],
      },
    },
    {
      ...base,
      subscription_update: {
        ...base.subscription_update,
        default_allowed_updates: ["price", "quantity"],
      },
    },
    {
      ...base,
      subscription_update: {
        ...base.subscription_update,
        proration_behavior: "create_prorations",
      },
    },
  ];
  for (const features of invalidFeatures) {
    const { tenantDirectory, tenant, session } = fixture();
    tenantDirectory.applySubscriptionEvent({ eventId: "evt_test_link", accountId: tenant.accountId, planId: "operator", status: "active", customerId: "cus_accounttest", subscriptionId: "sub_accounttest" });
    let sessionCalls = 0;
    const billing = createStripeBilling({ env, tenantDirectory, stripeFetch: async input => {
      const url = new URL(input);
    if (url.pathname.startsWith("/v1/prices/")) return Response.json(price(url.pathname.split("/").at(-1), amountForPrice(url.pathname.split("/").at(-1))));
      if (url.pathname.endsWith("/billing_portal/configurations/bpc_nodehubtest")) return Response.json(portalConfiguration({ features }));
      if (url.pathname.endsWith("/billing_portal/sessions")) { sessionCalls += 1; return Response.json({ url: "https://billing.stripe.com/p/session/test" }); }
      throw new Error(`unexpected Stripe path: ${url.pathname}`);
    } });
    assert.equal((await billing.status(session)).portalAvailable, false);
    await assert.rejects(billing.portal(session, { origin: "https://manage.unetworknodes.io", idempotencyKey: "p".repeat(32) }), { code: "BILLING_PORTAL_FEATURES_NOT_READY", status: 503 });
    assert.equal(sessionCalls, 0);
  }
});

test("webhook reconciliation maps the retrieved Stripe Price, not metadata", async () => {
  const { tenantDirectory } = fixture();
  let read = 0;
  const billing = createStripeBilling({ env, tenantDirectory, stripeFetch: async input => {
    read += 1;
    assert.equal(new URL(input).pathname, "/v1/subscriptions/sub_testcurrent");
    return Response.json({
      id: "sub_testcurrent",
      customer: "cus_testcurrent",
      status: "active",
      current_period_end: 1_800_000_000,
      cancel_at_period_end: true,
      metadata: { nodehubAccountId: "acct_" + "a".repeat(32), nodehubPlanId: "pro" },
      items: { data: [{ quantity: 1, price: { id: PRICE_STARTER } }] },
    });
  } });
  const subscription = await billing.receiveWebhook({
    id: "evt_test_current",
    type: "customer.subscription.updated",
    livemode: false,
    data: { object: { id: "sub_testcurrent" } },
  });
  assert.equal(subscription.planId, "starter");
  assert.equal(subscription.accountId, "acct_" + "a".repeat(32));
  assert.equal(subscription.cancelAtPeriodEnd, true);
  assert.equal(read, 1);
  await assert.rejects(billing.receiveWebhook({ id: "evt_live", type: "customer.subscription.updated", livemode: true, data: { object: { id: "sub_testcurrent" } } }), { code: "BILLING_LIVEMODE_MISMATCH", status: 400 });
  assert.equal(read, 1);
});

test("legacy Operator Price remains webhook-compatible but cannot be selected for new Checkout", async () => {
  const { tenantDirectory, session } = fixture();
  const legacyPrice = "price_legacyoperator";
  const legacyEnv = { ...env, STRIPE_PRICE_OPERATOR: legacyPrice };
  delete legacyEnv.STRIPE_PRICE_STARTER;
  const billing = createStripeBilling({ env: legacyEnv, tenantDirectory, stripeFetch: async input => {
    const url = new URL(input);
    if (url.pathname === `/v1/prices/${PRICE_PRO}`) return Response.json(price(PRICE_PRO, 1900));
    if (url.pathname === "/v1/subscriptions/sub_legacycurrent") return Response.json({
      id: "sub_legacycurrent",
      customer: "cus_legacycurrent",
      status: "active",
      current_period_end: 1_800_000_000,
      metadata: { nodehubAccountId: `acct_${"a".repeat(32)}`, nodehubPlanId: "pro" },
      items: { data: [{ quantity: 1, price: { id: legacyPrice } }] },
    });
    throw new Error(`unexpected Stripe path: ${url.pathname}`);
  } });

  const status = await billing.status(session);
  assert.deepEqual(status.availablePlans.map(plan => plan.planId), ["pro"]);
  await assert.rejects(billing.checkout(session, { origin: "https://manage.unetworknodes.io", planId: "starter", idempotencyKey: "l".repeat(32) }), { code: "BILLING_PLAN_NOT_AVAILABLE", status: 400 });
  const mapped = await billing.receiveWebhook({ id: "evt_legacy_price", type: "customer.subscription.updated", livemode: false, data: { object: { id: "sub_legacycurrent" } } });
  assert.equal(mapped.planId, "starter");
});

test("legacy live webhook reconciliation uses one read-only current Stripe GET while billing stays disabled", async () => {
  const tenantDirectory = createTenantDirectory();
  const tenant = tenantDirectory.provisionForIdentity({ subjectId: "legacy-live-reconcile", walletAddress });
  const calls = [];
  const env = {
    STRIPE_BILLING_MODE: "disabled",
    STRIPE_SECRET_KEY: "sk_live_synthetic_only",
    STRIPE_PRICE_OPERATOR: "price_liveoperator",
    STRIPE_PRICE_PRO: "price_livepro",
  };
  const current = {
    id: "sub_livecurrent",
    livemode: true,
    customer: "cus_livecustomer",
    status: "canceled",
    current_period_end: Date.parse("2027-01-15T00:00:00.000Z") / 1000,
    cancel_at_period_end: false,
    metadata: { nodehubAccountId: tenant.accountId, nodehubPlanId: "pro" },
    items: { data: [{ quantity: 1, price: { id: "price_liveoperator" } }] },
  };
  const billing = createStripeBilling({ env, tenantDirectory, stripeFetch: async (input, init) => {
    const url = new URL(input);
    calls.push({ method: init.method, path: url.pathname, authorization: init.headers.authorization });
    return Response.json(current);
  } });
  const signedEvent = {
    id: "evt_live_old_active",
    type: "customer.subscription.updated",
    livemode: true,
    created: 1_800_000_000,
    data: { object: {
      id: current.id,
      customer: current.customer,
      status: "active",
      metadata: { nodehubAccountId: tenant.accountId, nodehubPlanId: "pro" },
    } },
  };

  const state = await billing.reconcileLegacyLiveWebhook(signedEvent);
  assert.deepEqual(state, {
    accountId: tenant.accountId,
    planId: "starter",
    status: "canceled",
    provider: "stripe",
    customerId: "cus_livecustomer",
    subscriptionId: "sub_livecurrent",
    currentPeriodEnd: "2027-01-15T00:00:00.000Z",
    cancelAtPeriodEnd: false,
  });
  assert.deepEqual(calls.map(({ method, path }) => ({ method, path })), [{ method: "GET", path: "/v1/subscriptions/sub_livecurrent" }]);
  assert.equal(calls[0].authorization, "Bearer sk_live_synthetic_only");
  assert.equal(billing.configuration.mode, "disabled");
  assert.equal(billing.configuration.active, false);
  assert.equal(billing.configuration.livemode, false);
});

test("legacy live reconciliation refuses missing live credentials without making a request", async () => {
  const tenantDirectory = createTenantDirectory();
  const tenant = tenantDirectory.provisionForIdentity({ subjectId: "legacy-live-no-key", walletAddress });
  let calls = 0;
  const billing = createStripeBilling({
    env: { STRIPE_BILLING_MODE: "disabled", STRIPE_SECRET_KEY: "sk_test_synthetic", STRIPE_PRICE_OPERATOR: "price_testop" },
    tenantDirectory,
    stripeFetch: async () => { calls += 1; throw new Error("unexpected request"); },
  });
  await assert.rejects(billing.reconcileLegacyLiveWebhook({
    livemode: true,
    data: { object: { id: "sub_livecurrent", metadata: { nodehubAccountId: tenant.accountId } } },
  }), { code: "BILLING_LIVE_RECONCILIATION_NOT_CONFIGURED", status: 503 });
  assert.equal(calls, 0);
});

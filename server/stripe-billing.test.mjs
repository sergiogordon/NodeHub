import assert from "node:assert/strict";
import test from "node:test";
import { createStripeBilling } from "./stripe-billing.mjs";
import { createTenantDirectory } from "./tenant-directory.mjs";

const PRICE_STARTER = "price_startertest";
const PRICE_PRO = "price_protest";
const env = {
  STRIPE_BILLING_MODE: "test",
  STRIPE_SECRET_KEY: "sk_test_nodehub",
  STRIPE_WEBHOOK_SECRET: "whsec_test_nodehub",
  STRIPE_PRICE_STARTER: PRICE_STARTER,
  STRIPE_PRICE_PRO: PRICE_PRO,
  STRIPE_PORTAL_CONFIGURATION_ID: "bpc_nodehubtest",
};
const walletAddress = `0x${"a".repeat(40)}`;

function fixture() {
  const tenantDirectory = createTenantDirectory({ now: () => Date.parse("2026-10-18T12:00:00.000Z") });
  const tenant = tenantDirectory.provisionForIdentity({ subjectId: "billing-test-subject", walletAddress });
  const session = { tenantId: tenant.accountId, organizationId: tenant.organizationId, subjectId: tenant.owner.subjectId, walletAddress: tenant.owner.walletAddress };
  return { tenantDirectory, tenant, session };
}

function price(id, amount) {
  return { id, active: true, type: "recurring", billing_scheme: "per_unit", currency: "usd", unit_amount: amount, recurring: { interval: "month", interval_count: 1 } };
}

function amountForPrice(id) { return id === PRICE_STARTER ? 900 : 1900; }

function portalConfiguration(overrides = {}) {
  return {
    id: env.STRIPE_PORTAL_CONFIGURATION_ID,
    active: true,
    livemode: false,
    features: {
      payment_method_update: { enabled: true },
      invoice_history: { enabled: true },
      subscription_cancel: { enabled: true, mode: "at_period_end", proration_behavior: "none" },
      subscription_update: { enabled: true, default_allowed_updates: ["price"], proration_behavior: "none", products: [{ product: "prod_nodehub", prices: [PRICE_STARTER, PRICE_PRO] }] },
    },
    ...overrides,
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

  const live = createStripeBilling({ env: { ...env, STRIPE_BILLING_MODE: "live", STRIPE_SECRET_KEY: "sk_live_secret" }, tenantDirectory, stripeFetch: async () => { calls += 1; throw new Error("must remain closed"); } });
  await assert.rejects(live.checkout(session, { origin: "https://manage.unetworknodes.io", planId: "starter", idempotencyKey: "a".repeat(20) }), { code: "LIVE_BILLING_NOT_ACCEPTED", status: 503 });
  assert.equal(live.configuration.active, false);
  assert.equal(calls, 0);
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
  const checkoutReservationStore = {
    claim: async () => ({ state: "conflict" }), complete: async () => true, release: async () => true,
    get: async () => null, ready: async () => false,
  };
  const billing = createStripeBilling({ env, tenantDirectory, checkoutReservationStore, stripeFetch: async input => {
    const url = new URL(input);
    if (url.pathname.startsWith("/v1/prices/")) return Response.json(price(url.pathname.split("/").at(-1), amountForPrice(url.pathname.split("/").at(-1))));
    if (url.pathname.endsWith("/billing_portal/configurations/bpc_nodehubtest")) return Response.json(portalConfiguration());
    throw new Error(`unexpected Stripe path: ${url.pathname}`);
  } });
  const status = await billing.status(session);
  assert.equal(status.checkoutAvailable, false);
  assert.match(status.checkoutUnavailableReason, /Apply the billing database migration/);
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

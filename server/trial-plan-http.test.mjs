import assert from "node:assert/strict";
import test from "node:test";
import { request as httpRequest } from "node:http";
import { createHmac } from "node:crypto";
import { privateKeyToAccount } from "viem/accounts";
import { createBffServer, createBffRequestHandler } from "./bff.mjs";
import { createMemoryPlanStore, TRIAL_MS } from "./trial-plans.mjs";
import { mockUnslRpc } from "./fixtures/unsl-rpc.mjs";
const origin = "http://localhost:5173";
const account = privateKeyToAccount(`0x${"12".repeat(32)}`);
const secret = "whsec_synthetic_plan_test_only";
const request = (url, options = {}) => new Promise((resolve, reject) => {
  const req = httpRequest(url, { method: options.method ?? "GET", headers: { host: "localhost:5173", origin, ...options.headers } }, res => {
    const chunks = []; res.on("data", c => chunks.push(c)); res.on("error", reject);
    res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: JSON.parse(Buffer.concat(chunks).toString()) }));
  }); req.on("error", reject); req.end(options.body);
});
async function fixture(t, nodeOwnership = null, settingsEnabled = false) {
  let clock = Date.now(); const admittedAt = clock; const store = createMemoryPlanStore(); const calls = [];
  let billingSnapshot;
  const readTestBillingSnapshot = Object.assign(async () => ({ ...structuredClone(billingSnapshot), observedAt: new Date(Math.max(clock, Date.now())).toISOString() }), { testOnly: true });
  const upstreamFetch = async url => {
    calls.push(new URL(url).pathname);
    if (new URL(url).searchParams.has("grant_type")) return Response.json({ access_token: "synthetic-access", refresh_token: "synthetic-refresh", expires_in: 3600, token_type: "bearer", user: { id: "synthetic-plan-subject" } });
    if (new URL(url).pathname.endsWith("/user")) {
      const id = `web3:ethereum:${account.address.toLowerCase()}`;
      return Response.json({ id: "synthetic-plan-subject", identities: [{ id, provider: "web3", user_id: "synthetic-plan-subject", identity_data: { sub: id } }], user: { id: "synthetic-plan-subject" } });
    }
    throw new Error(`Unapproved fixture network path ${url}`);
  };
  const server = createBffServer({ env: { NODE_ENV: "test", NODEHUB_ACCOUNT_SETTINGS_ENABLED: settingsEnabled ? "1" : "0", NODEHUB_PLANS_TEST_MODE: "1", STRIPE_WEBHOOK_SECRET: secret }, config: { mode: "live", allowedOrigins: [origin], accountSettingsEnabled: settingsEnabled }, upstreamFetch, planTest: { store, now: () => Math.max(clock, Date.now()), admissionAfter: admittedAt, readTestBillingSnapshot, ...(nodeOwnership ? { nodeOwnership } : {}) } });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve)); t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const challenge = await request(`${base}/api/auth/challenge`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address: account.address, chainId: 8453 }) });
  assert.equal(challenge.status, 200);
  const challengeCookie = challenge.headers["set-cookie"].map(value => value.split(";")[0]).join("; ");
  const verified = await request(`${base}/api/auth/verify`, { method: "POST", headers: { cookie: challengeCookie, "content-type": "application/json" }, body: JSON.stringify({ message: challenge.body.message, signature: await account.signMessage({ message: challenge.body.message }) }) });
  assert.equal(verified.status, 200, JSON.stringify(verified.body));
  const cookie = verified.headers["set-cookie"].find(v => v.startsWith("nodehub_session=")).split(";")[0];
  const get = path => request(`${base}${path}`, { headers: { cookie } });
  const post = (path, body) => request(`${base}${path}`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body) });
  clock = Date.now();
  const session = await get("/api/session"); assert.equal(session.status, 200, JSON.stringify(session.body));
  return { base, store, calls, get, post, setBilling: value => { billingSnapshot = value; }, session: session.body.data, expire: () => { clock = Date.parse(session.body.data.planFoundation.trialEndsAt); }, setClock: value => { clock = value; }, webhook: event => {
    const body = JSON.stringify(event); const seconds = Math.floor(Date.now() / 1000); const sig = createHmac("sha256", secret).update(`${seconds}.${body}`).digest("hex");
    return request(`${base}/api/billing/webhook`, { method: "POST", headers: { "stripe-signature": `t=${seconds},v1=${sig}`, "content-type": "application/json" }, body });
  } };
}
test("signed HTTP boundary preserves status/context/evidence reads while denying expired API bypasses", async t => {
  const f = await fixture(t); assert.equal(f.session.planFoundation.state, "trial"); f.expire();
  const status = await f.get("/api/account/plan"); assert.equal(status.body.data.state, "evidence_required");
  for (const path of ["/api/licenses/messaging/assist/draft?licenseId=synthetic&page=1", "/api/licenses/messaging/support-brain/draft?licenseId=synthetic&page=1"]) assert.equal((await f.get(path)).status, 402);
  for (const path of ["/api/licenses/messaging/confirm", "/api/licenses/messaging/scan", "/api/automation/run"]) assert.equal((await f.post(path, {})).status, 402);
  assert.equal((await f.get("/api/session")).body.data.authenticated, true);
  assert.equal((await f.get("/api/licenses/messaging/support-brain/context?threadId=synthetic")).status, 200);
  assert.equal((await f.post("/api/account/plan/refresh-evidence", {})).body.data.evidenceRefresh, "provider_contract_unverified");
  assert.ok(f.calls.every(path => path.endsWith("/token") || path.endsWith("/user")), "No provider account work starts after denial");
  assert.equal((await f.get(`/api/account/plan?accountId=acct_${"b".repeat(32)}`)).status, 400);
  assert.equal((await f.post("/api/account/plan/checkout-preview", { consent: true, accountId: `acct_${"b".repeat(32)}` })).status, 400);
  assert.equal((await request(`${f.base}/api/account/plan`)).status, 401);
});
test("official UNSL adapter is wired to the signed HTTP evidence refresh and expired API gate", async t => {
  let mock = mockUnslRpc({ wallet: account.address, clock: Date.now(), bad: "ethereum-down" });
  const f = await fixture(t, { enabled: true, rpcFetch: (...args) => mock.fetch(...args) });
  assert.equal(mock.calls.length, 0, "No RPC before explicit evidence refresh");
  const refresh = await f.post("/api/account/plan/refresh-evidence", {});
  assert.equal(refresh.status, 200); assert.equal(refresh.body.data.verifiedMinimumNodeCount, 3);
  assert.equal(refresh.body.data.verifiedNodeCount, null); f.expire();
  // Reobserve at the server fixture deadline, rather than qualifying stale proof.
  mock = mockUnslRpc({ wallet: account.address, clock: Date.parse(f.session.planFoundation.trialEndsAt), bad: "ethereum-down" });
  assert.equal((await f.post("/api/account/plan/refresh-evidence", {})).status, 200);
  assert.equal((await f.get("/api/account/plan")).body.data.state, "upgrade_required");
  assert.equal((await f.get("/api/licenses/messaging/assist/draft?licenseId=synthetic&page=1")).status, 402);
  assert.ok(mock.calls.length > 0);
});

test("signed existing webhook handles only explicitly consented test prices; failures and replays are durable", async t => {
  const f = await fixture(t); const id = f.session.accountId;
  const record = await f.store.read(id); const owner = record.state.owner;
  const date = new Date(); date.setUTCDate(1); date.setUTCMonth(date.getUTCMonth() - 1);
  const period = date.toISOString().slice(0, 7);
  record.state.rewardSnapshots[period] = { snapshotId: "synthetic-http-snapshot", ownerSubject: owner.subjectId, ownerWallet: owner.walletAddress, period, asset: "UNO", beneficiary: "owner", currency: "USD", complete: true, verified: true, valuationVerified: true, valuation: "synthetic settled USD", usdCents: 22000 };
  record.state.latestRewardPeriod = period; await f.store.compareAndSwap(id, record.revision, record.state);
  const [a, b] = await Promise.all([f.post("/api/account/plan/checkout-preview", { consent: true }), f.post("/api/account/plan/checkout-preview", { consent: true })]);
  assert.equal(a.status, 200); assert.equal(a.body.data.intentId, b.body.data.intentId); assert.equal(a.body.data.chargeCreated, false);
  const event = { id: "evt_http_plan", created: 100, livemode: false, type: "customer.subscription.updated", data: { object: { id: "sub_http_synthetic", customer: "cus_http_synthetic", status: "active", current_period_end: Math.ceil(Date.parse(f.session.planFoundation.trialEndsAt) / 1000) + 200, metadata: { nodehubAccountId: id, nodehubPlanId: "nodehub_paid_v1", nodehubIntentId: a.body.data.intentId }, items: { data: [{ quantity: 1, price: { id: "price_nodehub_test", unit_amount: 1000, currency: "usd", recurring: { interval: "month" } } }] } } } };
  assert.equal((await f.webhook({ ...event, livemode: true })).status, 503);
  assert.equal((await f.webhook(event)).status, 200);
  assert.equal((await f.webhook(event)).body.data.state, "duplicate");
  assert.equal((await f.get("/api/account/plan")).body.data.paid, false);
  const meter = (await f.post("/api/account/plan/renewal-preview", {})).body.data;
  f.setBilling({ testOnly: true, snapshotId: "synthetic-http-current-invoice", accountId: id, intentId: a.body.data.intentId, meterId: meter.id, servicePeriod: meter.servicePeriod, customerId: event.data.object.customer, subscriptionId: event.data.object.id, invoiceId: "in_http", latestInvoiceId: "in_http", currency: "usd", amountDueCents: 1000, amountPaidCents: 1000, invoiceStatus: "paid", subscriptionStatus: "active", paidThrough: new Date(event.data.object.current_period_end * 1000).toISOString() });
  const invoice = { id: "evt_http_invoice_paid", type: "invoice.paid", livemode: false, data: { object: { id: "in_http", metadata: { ...event.data.object.metadata, nodehubMeterId: meter.id } } } };
  assert.equal((await f.webhook({ ...invoice, livemode: true })).status, 503);
  assert.equal((await f.webhook(invoice)).body.data.state, "reconciled");
  assert.equal((await f.webhook(invoice)).body.data.state, "duplicate");
  f.expire(); assert.equal((await f.get("/api/account/plan")).body.data.state, "paid");
  assert.equal((await f.webhook({ ...event, id: "evt_http_failed", created: 101, data: { object: { ...event.data.object, status: "past_due" } } })).status, 200);
  assert.equal((await f.get("/api/account/plan")).body.data.paid, false);
  assert.equal((await f.get("/api/licenses/messaging/assist/draft?licenseId=synthetic&page=1")).status, 402);
});
test("runtime rejects production plan activation and unmocked test configuration", () => {
  assert.throws(() => createBffRequestHandler({ env: { NODEHUB_PLAN_ACTIVATION: "on" }, config: { mode: "disabled", allowedOrigins: [origin] } }), /PRODUCTION_PLAN_ACTIVATION_UNAPPROVED/);
  assert.throws(() => createBffRequestHandler({ env: { NODEHUB_PLANS_TEST_MODE: "1" }, config: { mode: "disabled", allowedOrigins: [origin] } }), /PLAN_TEST_REQUIRES_LOCAL_MOCK_PROVIDER/);
  assert.throws(() => createBffRequestHandler({ env: { NODEHUB_PLANS_TEST_MODE: "1" }, config: { mode: "live", allowedOrigins: [origin] }, upstreamFetch: async () => { throw new Error("synthetic only"); } }), /PLAN_ADMISSION_CONFIG_REQUIRED/);
});


test("admitted test owners cannot configure native Luna or reach a model provider", async t => {
  const f = await fixture(t);
  assert.equal((await f.post("/api/settings/luna", { action: "enable", revision: null })).status, 503);
  assert.equal((await f.post("/api/licenses/messaging/support-brain/runs", {})).status, 503);
  assert.ok(f.calls.every(path => path.endsWith("/token") || path.endsWith("/user")));
  for (const body of [null, [], "bad"]) assert.equal((await f.post("/api/account/plan/cancel", body)).status, 400);
});


test("expired and upgrade-required owners cannot bypass the plan through account-settings saves", async t => {
  const f = await fixture(t, null, true); f.expire();
  assert.equal((await f.post("/api/account/settings", {})).status, 402);
  const record = await f.store.read(f.session.accountId);
  record.state.nodeEvidence = { ownerSubject: record.state.owner.subjectId, ownerWallet: record.state.owner.walletAddress, unit: "provider-owned-node", unitVerified: true, verified: true, complete: false, detailsComplete: true, source: "synthetic-HTTP-proof", observedAt: f.session.planFoundation.trialEndsAt, nodes: [1,2,3].map(id => ({ id: String(id), ownerSubject: record.state.owner.subjectId })) };
  await f.store.compareAndSwap(f.session.accountId, record.revision, record.state);
  assert.equal((await f.get("/api/account/plan")).body.data.state, "upgrade_required");
  assert.equal((await f.post("/api/account/settings", {})).status, 402);
  assert.ok(f.calls.every(path => path.endsWith("/token") || path.endsWith("/user")), "No provider settings write or read starts after denial");
});

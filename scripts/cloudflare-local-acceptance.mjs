#!/usr/bin/env node
/**
 * Local Cloudflare acceptance for the real NodeHub Worker entrypoint.
 *
 * All Worker requests are dispatched by Miniflare at a logical loopback origin.
 * D1 is a unique in-memory binding populated from every committed migration.
 * The outbound service answers only explicit synthetic Unetwork-auth and
 * Stripe-test fixtures; every other destination fails closed. This harness
 * does not read Wrangler secrets, .dev.vars, or .env files.
 */
import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { chmodSync, closeSync, fchmodSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { privateKeyToAccount } from "viem/accounts";
import { recoverMessageAddress } from "viem";
import { acceptanceBaseUrl, LOCAL_ACCEPTANCE_BASE_URL } from "./local-acceptance-target.mjs";
import { readMigrationSql, runMigrationStatements } from "../server/storage/migration-fixtures.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const LOCAL_SUBJECT = "subject_local_acceptance_0001";
const LOCAL_ACCESS_TOKEN = "synthetic-local-access-token";
const LOCAL_REFRESH_TOKEN = "synthetic-local-refresh-token";
const LOCAL_STRIPE_KEY = "sk_test_local_fixture_only";
const LOCAL_STRIPE_WEBHOOK_SECRET = "whsec_local_fixture_only";
const STARTER_PRICE_ID = "price_localstarter1";
const PRO_PRICE_ID = "price_localpro1";
const CHECKOUT_SESSION_ID = "cs_test_localacceptance01";
const SUBSCRIPTION_ID = "sub_localacceptance01";
const CUSTOMER_ID = "cus_localacceptance01";
const PORTAL_CONFIGURATION_ID = "bpc_localacceptance1";
const PORTAL_SESSION_URL = "https://billing.stripe.com/p/session/local-acceptance";
const CHAIN_ID = 8453;
export const LOCAL_ACCEPTANCE_ROUTES = Object.freeze([
  "/",
  "/api/health",
  "/api/session",
  "/api/auth/challenge",
  "/api/auth/verify",
  "/api/auth/logout",
  "/api/billing/status",
  "/api/billing/invoices",
  "/api/billing/checkout",
  "/api/billing/webhook",
  "/api/billing/portal",
  "/api/dashboard-layouts",
  "/api/automation/status",
  "/api/automation/preferences",
  "/api/reward-review/summary",
  "/api/licenses/messaging/support-brain/runs",
]);

function assertLoopbackBase(baseUrl) {
  const resolved = acceptanceBaseUrl(baseUrl, undefined);
  assert.equal(resolved, baseUrl, "local harness accepts only a validated root loopback origin");
  return resolved;
}

function cookiesFrom(response) {
  if (typeof response.headers.getSetCookie === "function") return response.headers.getSetCookie();
  const combined = response.headers.get("set-cookie") ?? "";
  return combined ? combined.split(/, (?=[^;,]+=)/) : [];
}

function applyCookies(jar, headers) {
  for (const header of headers) {
    const pair = header.split(";", 1)[0];
    const separator = pair.indexOf("=");
    if (separator < 1) continue;
    const name = pair.slice(0, separator).trim();
    const value = pair.slice(separator + 1).trim();
    if (value) jar.set(name, value);
    else jar.delete(name);
  }
}

function cookieHeader(jar) {
  return [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
}

function fixturePrice(id, unitAmount) {
  return Response.json({
    id,
    livemode: false,
    active: true,
    type: "recurring",
    billing_scheme: "per_unit",
    unit_amount: unitAmount,
    currency: "usd",
    recurring: { interval: "month", interval_count: 1 },
  });
}

function fixturePortalConfiguration() {
  return {
    id: PORTAL_CONFIGURATION_ID,
    active: true,
    livemode: false,
    features: {
      payment_method_update: { enabled: true },
      invoice_history: { enabled: true },
      subscription_cancel: { enabled: true, mode: "at_period_end", proration_behavior: "none" },
      subscription_update: {
        enabled: true,
        default_allowed_updates: ["price"],
        proration_behavior: "none",
        products: [{ product: "prod_localacceptance1", prices: [STARTER_PRICE_ID, PRO_PRICE_ID] }],
      },
    },
  };
}

function fixtureSubscription(accountId, overrides = {}) {
  return {
    id: SUBSCRIPTION_ID,
    customer: CUSTOMER_ID,
    status: "active",
    current_period_end: 1_900_000_000,
    cancel_at_period_end: false,
    metadata: { nodehubAccountId: accountId, nodehubPlanId: "starter" },
    items: { data: [{ quantity: 1, price: { id: STARTER_PRICE_ID } }] },
    ...overrides,
  };
}

function fixtureSubscriptionForPlan(accountId, planId, overrides = {}) {
  const priceId = planId === "pro" ? PRO_PRICE_ID : STARTER_PRICE_ID;
  return fixtureSubscription(accountId, {
    metadata: { nodehubAccountId: accountId, nodehubPlanId: planId },
    items: { data: [{ quantity: 1, price: { id: priceId } }] },
    ...overrides,
  });
}

function createLocalAssetService(directory) {
  const root = resolve(directory);
  const contentTypes = new Map([
    [".css", "text/css; charset=utf-8"],
    [".html", "text/html; charset=utf-8"],
    [".js", "text/javascript; charset=utf-8"],
    [".json", "application/json; charset=utf-8"],
    [".svg", "image/svg+xml"],
    [".woff2", "font/woff2"],
  ]);
  return async request => {
    let pathname;
    try { pathname = decodeURIComponent(new URL(request.url).pathname); }
    catch { return new Response(null, { status: 400 }); }
    if (pathname === "/") pathname = "/index.html";
    const path = resolve(root, `.${pathname}`);
    if (path !== root && !path.startsWith(`${root}${sep}`)) return new Response(null, { status: 404 });
    let body;
    try { body = readFileSync(path); }
    catch { return new Response(null, { status: 404 }); }
    const type = contentTypes.get(extname(path).toLowerCase()) ?? "application/octet-stream";
    return new Response(body, { headers: { "content-type": type } });
  };
}

function signedStripeEvent(type, id, subscription, timestampSeconds = Math.floor(Date.now() / 1000)) {
  const rawBody = JSON.stringify({ id, type, livemode: false, data: { object: subscription } });
  const digest = createHmac("sha256", LOCAL_STRIPE_WEBHOOK_SECRET).update(`${timestampSeconds}.${rawBody}`, "utf8").digest("hex");
  return { rawBody, signature: `t=${timestampSeconds},v1=${digest}` };
}

function createProviderEgress({ account, calls, blocked, stripeState }) {
  const recordCall = (provider, url, request) => calls.push({ provider, method: request.method, path: url.pathname });
  const deny = request => {
    const url = new URL(request.url);
    blocked.push(`${request.method} ${url.origin}${url.pathname}`);
    throw new Error("LOCAL_ACCEPTANCE_EGRESS_BLOCKED");
  };

  return async request => {
    const url = new URL(request.url);

    if (url.origin === "https://api.unityedge.io") {
      if (url.pathname === "/auth/v1/token" && url.search === "?grant_type=web3" && request.method === "POST") {
        const body = await request.json();
        assert.equal(body.chain, "ethereum");
        assert.equal(typeof body.message, "string");
        const recovered = await recoverMessageAddress({ message: body.message, signature: body.signature });
        assert.equal(recovered.toLowerCase(), account.address.toLowerCase(), "synthetic auth fixture received the generated wallet's real SIWE signature");
        recordCall("unetwork-auth", url, request);
        return Response.json({
          access_token: LOCAL_ACCESS_TOKEN,
          refresh_token: LOCAL_REFRESH_TOKEN,
          token_type: "bearer",
          expires_in: 3600,
          user: { id: LOCAL_SUBJECT },
        });
      }
      if (url.pathname === "/auth/v1/user" && request.method === "GET") {
        if (request.headers.get("authorization") !== `Bearer ${LOCAL_ACCESS_TOKEN}`) return new Response(null, { status: 401 });
        recordCall("unetwork-auth", url, request);
        const walletSubject = `web3:ethereum:${account.address.toLowerCase()}`;
        return Response.json({
          id: LOCAL_SUBJECT,
          identities: [{ id: walletSubject, user_id: LOCAL_SUBJECT, provider: "web3", identity_data: { sub: walletSubject } }],
        });
      }
      if (url.pathname === "/auth/v1/logout" && url.search === "?scope=local" && request.method === "POST") {
        if (request.headers.get("authorization") !== `Bearer ${LOCAL_ACCESS_TOKEN}`) return new Response(null, { status: 401 });
        recordCall("unetwork-auth", url, request);
        return new Response(null, { status: 204 });
      }
      return deny(request);
    }

    if (url.origin === "https://api.stripe.com") {
      if (request.headers.get("authorization") !== `Bearer ${LOCAL_STRIPE_KEY}`) return new Response(null, { status: 401 });
      if (request.method === "GET" && url.pathname === `/v1/prices/${STARTER_PRICE_ID}`) {
        recordCall("stripe-test-fixture", url, request);
        return fixturePrice(STARTER_PRICE_ID, 900);
      }
      if (request.method === "GET" && url.pathname === `/v1/prices/${PRO_PRICE_ID}`) {
        recordCall("stripe-test-fixture", url, request);
        return fixturePrice(PRO_PRICE_ID, 1900);
      }
      if (request.method === "POST" && url.pathname === "/v1/checkout/sessions") {
        const form = new URLSearchParams(await request.text());
        assert.equal(form.get("mode"), "subscription");
        assert.equal(form.get("line_items[0][price]"), STARTER_PRICE_ID);
        assert.equal(form.get("line_items[0][quantity]"), "1");
        recordCall("stripe-test-fixture", url, request);
        return Response.json({ id: CHECKOUT_SESSION_ID, url: `https://checkout.stripe.com/c/pay/${CHECKOUT_SESSION_ID}` });
      }
      if (request.method === "GET" && url.pathname === `/v1/checkout/sessions/${CHECKOUT_SESSION_ID}`) {
        recordCall("stripe-test-fixture", url, request);
        return Response.json({ id: CHECKOUT_SESSION_ID, status: "complete", subscription: SUBSCRIPTION_ID });
      }
      if (request.method === "GET" && url.pathname === `/v1/subscriptions/${SUBSCRIPTION_ID}`) {
        recordCall("stripe-test-fixture", url, request);
        if (!stripeState.currentSubscription) return new Response(null, { status: 404 });
        return Response.json(stripeState.currentSubscription);
      }
      if (request.method === "GET" && url.pathname === `/v1/billing_portal/configurations/${PORTAL_CONFIGURATION_ID}`) {
        recordCall("stripe-test-fixture", url, request);
        return Response.json(fixturePortalConfiguration());
      }
      if (request.method === "POST" && url.pathname === "/v1/billing_portal/sessions") {
        const form = new URLSearchParams(await request.text());
        stripeState.portalSession = {
          customer: form.get("customer"),
          configuration: form.get("configuration"),
          returnUrl: form.get("return_url"),
          idempotencyKey: request.headers.get("idempotency-key"),
        };
        recordCall("stripe-test-fixture", url, request);
        return Response.json({ url: PORTAL_SESSION_URL });
      }
      return deny(request);
    }

    return deny(request);
  };
}

/** Run the local Worker acceptance suite and return its sanitized results. */
export async function runLocalAcceptance({ baseUrl = LOCAL_ACCEPTANCE_BASE_URL, log = console.log } = {}) {
  const base = assertLoopbackBase(baseUrl);
  const origin = new URL(base).origin;
  const privateKey = `0x${randomBytes(32).toString("hex")}`;
  const account = privateKeyToAccount(privateKey);
  const storageKey = randomBytes(32).toString("hex");
  const tempDir = mkdtempSync(join(tmpdir(), "nodehub-cf-local-accept-"));
  chmodSync(tempDir, 0o700);
  const authStatePath = join(tempDir, "auth-state.json");
  const results = [];
  const blockedEgress = [];
  const providerCalls = [];
  const stripeState = { currentSubscription: null, portalSession: null };
  let miniflare;

  const record = (name, ok, detail = "") => {
    const item = { name, ok, detail: String(detail) };
    results.push(item);
    log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` - ${detail}` : ""}`);
    return item;
  };
  const requireCheck = (name, condition, detail = "") => {
    record(name, Boolean(condition), detail);
    assert.ok(condition, `${name}${detail ? `: ${detail}` : ""}`);
  };

  const call = async (path, { method = "GET", cookie, body, rawBody, headers = {}, requestOrigin = origin, baseUrl = base } = {}) => {
    const requestHeaders = { ...headers };
    if (requestOrigin) requestHeaders.origin = requestOrigin;
    if (cookie) requestHeaders.cookie = cookie;
    if (body !== undefined || rawBody !== undefined) requestHeaders["content-type"] ??= "application/json";
    const response = await miniflare.dispatchFetch(`${baseUrl}${path}`, {
      method,
      headers: requestHeaders,
      body: rawBody ?? (body === undefined ? undefined : JSON.stringify(body)),
      redirect: "manual",
    });
    const text = await response.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* non-JSON static assets are allowed */ }
    return { response, status: response.status, headers: response.headers, text, json };
  };

  try {
    const wranglerConfig = readFileSync(join(ROOT, "wrangler.jsonc"), "utf8");
    const compatibilityDate = wranglerConfig.match(/"compatibility_date"\s*:\s*"([0-9-]+)"/)?.[1];
    const compatibilityFlags = JSON.parse(wranglerConfig.match(/"compatibility_flags"\s*:\s*(\[[^\]]*\])/)?.[1] ?? "[]");
    assert.ok(compatibilityDate, "wrangler.jsonc must declare a compatibility date");
    const bundled = await build({
      entryPoints: [join(ROOT, "server/cloudflare-worker.mjs")],
      bundle: true,
      write: false,
      format: "esm",
      platform: "node",
      external: ["node:*", "cloudflare:workers"],
    });
    const outboundService = createProviderEgress({ account, calls: providerCalls, blocked: blockedEgress, stripeState });
    const logicalPort = Number(new URL(base).port);
    miniflare = new Miniflare(convertV4MiniflareOptions({
      name: `nodehub-local-acceptance-${randomUUID()}`,
      script: bundled.outputFiles[0].text,
      modules: true,
      host: "127.0.0.1",
      port: logicalPort,
      compatibilityDate,
      compatibilityFlags,
      serviceBindings: { ASSETS: createLocalAssetService(join(ROOT, "dist")) },
      d1Databases: { DB: `nodehub-local-acceptance-${randomUUID()}` },
      d1Persist: false,
      bindings: {
        NODE_ENV: "development",
        NODEHUB_DEPLOYMENT: "cloudflare-workers",
        NODEHUB_STORAGE_KEY: storageKey,
        BFF_MODE: "live",
        UNETWORK_ALLOWED_ORIGINS: origin,
        SUPPORT_KNOWLEDGE_TEXT_ONLY: "1",
        STRIPE_BILLING_MODE: "test",
        STRIPE_SECRET_KEY: LOCAL_STRIPE_KEY,
        STRIPE_WEBHOOK_SECRET: LOCAL_STRIPE_WEBHOOK_SECRET,
        STRIPE_PRICE_STARTER: STARTER_PRICE_ID,
        STRIPE_PRICE_PRO: PRO_PRICE_ID,
        STRIPE_PORTAL_CONFIGURATION_ID: PORTAL_CONFIGURATION_ID,
      },
      outboundService,
    }));

    const db = await miniflare.getD1Database("DB");
    await runMigrationStatements(db, { sql: readMigrationSql() });
    const schema = await db.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table'").first();
    requireCheck("full committed D1 migration schema is applied to an isolated database", Number(schema?.count) >= 35, `tables=${schema?.count ?? 0}`);
    const aiLedgerTable = await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'ai_run_reservations'").first();
    requireCheck("the current AI reservation migration is present", aiLedgerTable?.name === "ai_run_reservations");
    let liveSessionColumn = false;
    try { await db.prepare("SELECT stripe_live_session_id FROM stripe_checkout_reservations LIMIT 0").first(); liveSessionColumn = true; } catch { /* Migration check below reports the missing column. */ }
    requireCheck("the live Checkout reservation migration is present", liveSessionColumn);

    const shell = await call("/");
    const csp = shell.headers.get("content-security-policy") ?? "";
    requireCheck("GET / serves the built app from the local ASSETS binding", shell.status === 200 && /text\/html/.test(shell.headers.get("content-type") ?? ""), `status=${shell.status}`);
    requireCheck("GET / carries Worker static security headers", csp.includes("frame-ancestors 'none'") && shell.headers.get("x-frame-options") === "DENY" && Boolean(shell.headers.get("strict-transport-security")), `csp=${csp ? "present" : "missing"}`);

    const health = await call("/api/health");
    requireCheck("GET /api/health reports live BFF mode", health.status === 200 && health.json?.mode === "live", `status=${health.status}`);
    const wrongHost = await call("/api/health", { baseUrl: base.replace("127.0.0.1", "localhost"), requestOrigin: null });
    requireCheck("canonical host enforcement rejects a second loopback hostname", wrongHost.status === 421, `status=${wrongHost.status}`);

    const anonymous = await call("/api/session");
    requireCheck("GET /api/session starts anonymous", anonymous.status === 200 && anonymous.json?.data?.authenticated === false, `status=${anonymous.status} code=${anonymous.json?.error?.code ?? "missing"}`);
    const foreignOrigin = await call("/api/auth/challenge", {
      method: "POST",
      requestOrigin: "https://evil.example",
      body: { address: account.address, chainId: CHAIN_ID },
    });
    requireCheck("POST /api/auth/challenge refuses a foreign Origin", foreignOrigin.status === 403, `status=${foreignOrigin.status}`);

    const browserCookies = new Map();
    const challenge = await call("/api/auth/challenge", {
      method: "POST",
      body: { address: account.address, chainId: CHAIN_ID },
    });
    applyCookies(browserCookies, cookiesFrom(challenge.response));
    const message = challenge.json?.message;
    requireCheck("POST /api/auth/challenge issues a loopback-bound SIWE message", challenge.status === 200 && typeof message === "string" && message.includes(`Sign in to NodeHub at ${origin}`) && message.includes(`Chain ID: ${CHAIN_ID}`), `status=${challenge.status}`);
    requireCheck("the challenge cookie is HttpOnly and SameSite=Strict", cookiesFrom(challenge.response).some(value => /nodehub_challenge=/.test(value) && /HttpOnly/i.test(value) && /SameSite=Strict/i.test(value)));

    const signature = await account.signMessage({ message });
    const verify = await call("/api/auth/verify", {
      method: "POST",
      cookie: cookieHeader(browserCookies),
      body: { message, signature },
    });
    applyCookies(browserCookies, cookiesFrom(verify.response));
    requireCheck("POST /api/auth/verify provisions a synthetic wallet into D1", verify.status === 200 && verify.json?.authenticated === true && typeof verify.json?.accountId === "string", `status=${verify.status}`);
    const accountId = verify.json?.accountId;

    const authState = {
      baseUrl: base,
      walletAddress: account.address,
      cookies: Object.fromEntries(browserCookies),
    };
    const authStateFd = openSync(authStatePath, "wx", 0o600);
    try {
      fchmodSync(authStateFd, 0o600);
      writeSync(authStateFd, JSON.stringify(authState));
    } finally {
      closeSync(authStateFd);
    }
    chmodSync(authStatePath, 0o600);
    const authStateMode = statSync(authStatePath).mode & 0o777;
    requireCheck("temporary synthetic auth state is stored with mode 0600", authStateMode === 0o600, `mode=${authStateMode.toString(8)}`);
    const persistedAuthState = JSON.parse(readFileSync(authStatePath, "utf8"));
    const persistedCookies = new Map(Object.entries(persistedAuthState.cookies));
    const persistedCookieHeader = cookieHeader(persistedCookies);

    const authenticated = await call("/api/session", { cookie: persistedCookieHeader });
    requireCheck("GET /api/session validates the synthetic upstream identity and Free AI allowance", authenticated.status === 200 && authenticated.json?.data?.authenticated === true && authenticated.json?.data?.walletAddress?.toLowerCase() === account.address.toLowerCase() && authenticated.json?.data?.aiRunUsage?.limit === 10 && authenticated.json?.data?.aiRunUsage?.used === 0 && authenticated.json?.data?.aiRunUsage?.remaining === 10, `status=${authenticated.status} AI limit=${authenticated.json?.data?.aiRunUsage?.limit ?? "missing"}`);

    const billing = await call("/api/billing/status", { cookie: persistedCookieHeader });
    requireCheck("GET /api/billing/status reads Free and both verified synthetic monthly prices", billing.status === 200 && billing.json?.data?.mode === "test" && billing.json?.data?.currentPlan?.id === "free" && billing.json?.data?.currentPlan?.monthlyAiRuns === 10 && billing.json?.data?.availablePlans?.length === 2 && billing.json.data.availablePlans.some(plan => plan.planId === "starter" && plan.amount === 900) && billing.json.data.availablePlans.some(plan => plan.planId === "pro" && plan.amount === 1900), `status=${billing.status}`);
    const invoices = await call("/api/billing/invoices", { cookie: persistedCookieHeader });
    requireCheck("GET /api/billing/invoices stays empty without a synthetic customer", invoices.status === 200 && invoices.json?.data?.available === false && invoices.json?.data?.invoices?.length === 0, `status=${invoices.status}`);
    const checkout = await call("/api/billing/checkout", {
      method: "POST",
      cookie: persistedCookieHeader,
      headers: { "idempotency-key": "local-checkout-acceptance-0001" },
      body: { planId: "starter" },
    });
    requireCheck("POST /api/billing/checkout returns only the synthetic test-mode Checkout URL", checkout.status === 200 && checkout.json?.data?.url === `https://checkout.stripe.com/c/pay/${CHECKOUT_SESSION_ID}`, `status=${checkout.status}`);
    const reservation = await db.prepare("SELECT plan_id, stripe_session_id FROM stripe_checkout_reservations LIMIT 1").first();
    requireCheck("synthetic Checkout creates one durable D1 reservation", reservation?.plan_id === "operator" && reservation?.stripe_session_id === CHECKOUT_SESSION_ID, `storedPlan=${reservation?.plan_id ?? "missing"}`);

    const deliverSubscriptionEvent = async (type, eventId, subscription) => {
      stripeState.currentSubscription = subscription;
      const signed = signedStripeEvent(type, eventId, subscription);
      return call("/api/billing/webhook", {
        method: "POST",
        requestOrigin: null,
        headers: { "stripe-signature": signed.signature },
        rawBody: signed.rawBody,
      });
    };

    const createdWebhook = await deliverSubscriptionEvent(
      "customer.subscription.created",
      "evt_localacceptance_created",
      fixtureSubscriptionForPlan(accountId, "starter"),
    );
    requireCheck("POST /api/billing/webhook verifies and applies a signed synthetic subscription.created event", createdWebhook.status === 200 && createdWebhook.json?.data?.state === "applied", `status=${createdWebhook.status} state=${createdWebhook.json?.data?.state ?? "missing"}`);
    const createdSession = await call("/api/session", { cookie: persistedCookieHeader });
    requireCheck("created subscription is reconciled through Stripe GET and grants Starter with its AI limit", createdSession.status === 200 && createdSession.json?.data?.planId === "starter" && createdSession.json?.data?.subscriptionStatus === "active" && createdSession.json?.data?.aiRunUsage?.limit === 50 && createdSession.json?.data?.aiRunUsage?.remaining === 50, `plan=${createdSession.json?.data?.planId ?? "missing"} status=${createdSession.json?.data?.subscriptionStatus ?? "missing"} AI limit=${createdSession.json?.data?.aiRunUsage?.limit ?? "missing"}`);
    const releasedReservation = await db.prepare("SELECT COUNT(*) AS count FROM stripe_checkout_reservations").first();
    requireCheck("the verified subscription releases its matching Checkout reservation", Number(releasedReservation?.count) === 0, `reservations=${releasedReservation?.count ?? "?"}`);

    const upgradedWebhook = await deliverSubscriptionEvent("customer.subscription.updated", "evt_localacceptance_upgraded", fixtureSubscriptionForPlan(accountId, "pro"));
    const upgradedSession = await call("/api/session", { cookie: persistedCookieHeader });
    requireCheck("signed subscription upgrade reconciles the Pro price and raises its AI allowance", upgradedWebhook.status === 200 && upgradedWebhook.json?.data?.state === "applied" && upgradedSession.status === 200 && upgradedSession.json?.data?.planId === "pro" && upgradedSession.json?.data?.aiRunUsage?.limit === 125, `event=${upgradedWebhook.status} plan=${upgradedSession.json?.data?.planId ?? "missing"} AI limit=${upgradedSession.json?.data?.aiRunUsage?.limit ?? "missing"}`);

    const downgradedWebhook = await deliverSubscriptionEvent("customer.subscription.updated", "evt_localacceptance_downgraded", fixtureSubscriptionForPlan(accountId, "starter"));
    const downgradedSession = await call("/api/session", { cookie: persistedCookieHeader });
    requireCheck("signed subscription downgrade reconciles the Starter price and allowance", downgradedWebhook.status === 200 && downgradedWebhook.json?.data?.state === "applied" && downgradedSession.status === 200 && downgradedSession.json?.data?.planId === "starter" && downgradedSession.json?.data?.aiRunUsage?.limit === 50, `event=${downgradedWebhook.status} plan=${downgradedSession.json?.data?.planId ?? "missing"} AI limit=${downgradedSession.json?.data?.aiRunUsage?.limit ?? "missing"}`);

    const pastDue = fixtureSubscriptionForPlan(accountId, "starter", { status: "past_due" });
    const pastDueWebhook = await deliverSubscriptionEvent("customer.subscription.updated", "evt_localacceptance_pastdue", pastDue);
    const pastDueBilling = await call("/api/billing/status", { cookie: persistedCookieHeader });
    const pastDueSession = await call("/api/session", { cookie: persistedCookieHeader });
    requireCheck("failed-payment state falls back to Free, keeps customer recovery access, and applies the Free AI cap", pastDueWebhook.status === 200 && pastDueWebhook.json?.data?.state === "applied" && pastDueBilling.status === 200 && pastDueBilling.json?.data?.currentPlan?.id === "free" && pastDueBilling.json?.data?.subscription?.status === "past_due" && pastDueBilling.json?.data?.subscription?.customerLinked === true && pastDueBilling.json?.data?.portalAvailable === true && pastDueSession.json?.data?.aiRunUsage?.limit === 10, `event=${pastDueWebhook.status} plan=${pastDueBilling.json?.data?.currentPlan?.id ?? "missing"} portal=${pastDueBilling.json?.data?.portalAvailable ?? "missing"}`);

    const recoveredWebhook = await deliverSubscriptionEvent("customer.subscription.updated", "evt_localacceptance_recovered", fixtureSubscriptionForPlan(accountId, "starter"));
    const recoveredSession = await call("/api/session", { cookie: persistedCookieHeader });
    requireCheck("active subscription recovery restores Starter and its AI allowance", recoveredWebhook.status === 200 && recoveredWebhook.json?.data?.state === "applied" && recoveredSession.status === 200 && recoveredSession.json?.data?.planId === "starter" && recoveredSession.json?.data?.aiRunUsage?.limit === 50, `event=${recoveredWebhook.status} plan=${recoveredSession.json?.data?.planId ?? "missing"} AI limit=${recoveredSession.json?.data?.aiRunUsage?.limit ?? "missing"}`);

    const pendingCancellation = fixtureSubscriptionForPlan(accountId, "starter", { cancel_at_period_end: true });
    const updatedWebhook = await deliverSubscriptionEvent("customer.subscription.updated", "evt_localacceptance_updated", pendingCancellation);
    requireCheck("POST /api/billing/webhook applies a signed subscription.updated cancellation", updatedWebhook.status === 200 && updatedWebhook.json?.data?.state === "applied", `status=${updatedWebhook.status} state=${updatedWebhook.json?.data?.state ?? "missing"}`);
    const scheduledBilling = await call("/api/billing/status", { cookie: persistedCookieHeader });
    const scheduledSubscription = scheduledBilling.json?.data?.subscription;
    requireCheck("GET /api/billing/status preserves end-of-period cancellation after Stripe reconciliation", scheduledBilling.status === 200 && scheduledBilling.json?.data?.currentPlan?.id === "starter" && scheduledSubscription?.cancelAtPeriodEnd === true && scheduledSubscription?.currentPeriodEnd === new Date(pendingCancellation.current_period_end * 1000).toISOString(), `status=${scheduledBilling.status} cancelAtPeriodEnd=${scheduledSubscription?.cancelAtPeriodEnd ?? "missing"}`);
    requireCheck("GET /api/billing/status enables the portal only after the synthetic test configuration is verified", scheduledBilling.json?.data?.portalAvailable === true, `portalAvailable=${scheduledBilling.json?.data?.portalAvailable ?? "missing"}`);
    const portal = await call("/api/billing/portal", {
      method: "POST",
      cookie: persistedCookieHeader,
      headers: { "idempotency-key": "local-portal-acceptance-0001" },
      body: {},
    });
    requireCheck("POST /api/billing/portal creates a synthetic session for the linked customer", portal.status === 200 && portal.json?.data?.url === PORTAL_SESSION_URL && stripeState.portalSession?.customer === CUSTOMER_ID && stripeState.portalSession?.configuration === PORTAL_CONFIGURATION_ID && stripeState.portalSession?.returnUrl === `${origin}/#/billing`, `status=${portal.status}`);

    const deletedState = fixtureSubscriptionForPlan(accountId, "starter", { status: "canceled", cancel_at_period_end: false });
    const deletedWebhook = await deliverSubscriptionEvent("customer.subscription.deleted", "evt_localacceptance_deleted", deletedState);
    requireCheck("POST /api/billing/webhook applies a signed subscription.deleted event", deletedWebhook.status === 200 && deletedWebhook.json?.data?.state === "applied", `status=${deletedWebhook.status} state=${deletedWebhook.json?.data?.state ?? "missing"}`);
    const canceledBilling = await call("/api/billing/status", { cookie: persistedCookieHeader });
    requireCheck("deleted subscription returns the account to Free while retaining its linked customer", canceledBilling.status === 200 && canceledBilling.json?.data?.currentPlan?.id === "free" && canceledBilling.json?.data?.subscription?.status === "canceled" && canceledBilling.json?.data?.subscription?.customerLinked === true, `status=${canceledBilling.status} plan=${canceledBilling.json?.data?.currentPlan?.id ?? "missing"}`);

    const layoutRead = await call("/api/dashboard-layouts", { cookie: persistedCookieHeader });
    requireCheck("GET /api/dashboard-layouts reads the D1-backed account layout", layoutRead.status === 200 && Number.isSafeInteger(layoutRead.json?.data?.revision) && layoutRead.json?.data?.revision === 0, `status=${layoutRead.status}`);
    const layoutWrite = await call("/api/dashboard-layouts", {
      method: "POST",
      cookie: persistedCookieHeader,
      body: { expectedRevision: 0, mutationId: "local-layout-acceptance-0001", config: layoutRead.json?.data?.config },
    });
    requireCheck("POST /api/dashboard-layouts commits the synthetic preference to D1", layoutWrite.status === 200 && layoutWrite.json?.data?.revision === 1, `status=${layoutWrite.status}`);

    for (const path of ["/api/automation/status", "/api/automation/preferences", "/api/reward-review/summary"]) {
      const response = await call(path, { cookie: persistedCookieHeader });
      requireCheck(`GET ${path} reads the migrated automation schema`, response.status === 200 && response.json?.state === "ok", `status=${response.status}`);
    }

    const deniedAiRun = await call("/api/licenses/messaging/support-brain/runs", {
      method: "POST",
      cookie: persistedCookieHeader,
      body: {
        licenseId: "synthetic-license",
        conversationId: "synthetic-conversation",
        idempotencyKey: "local-ai-run-acceptance-0001",
      },
    });
    requireCheck("POST support-brain runs is denied while platform AI is not explicitly enabled", deniedAiRun.status === 503 && deniedAiRun.json?.error?.code === "SUPPORT_ASSIST_DISABLED", `status=${deniedAiRun.status} code=${deniedAiRun.json?.error?.code ?? "missing"}`);
    const aiReservations = await db.prepare("SELECT COUNT(*) AS count FROM ai_run_reservations").first();
    requireCheck("a disabled platform AI run creates no reservation and dispatches no model request", Number(aiReservations?.count) === 0 && !providerCalls.some(item => item.provider === "openai"), `reservations=${aiReservations?.count ?? "?"}`);

    const logout = await call("/api/auth/logout", { method: "POST", cookie: persistedCookieHeader, body: {} });
    applyCookies(persistedCookies, cookiesFrom(logout.response));
    requireCheck("POST /api/auth/logout revokes only the synthetic upstream session", logout.status === 200 && logout.json?.upstreamRevoked === true, `status=${logout.status}`);
    const signedOut = await call("/api/session", { cookie: cookieHeader(persistedCookies) });
    requireCheck("GET /api/session is anonymous after local sign-out", signedOut.status === 200 && signedOut.json?.data?.authenticated === false, `status=${signedOut.status}`);

    requireCheck("provider egress stayed inside the synthetic auth and Stripe allowlist", blockedEgress.length === 0, `blocked=${blockedEgress.length}`);
    const authCalls = providerCalls.filter(item => item.provider === "unetwork-auth");
    const stripeCalls = providerCalls.filter(item => item.provider === "stripe-test-fixture");
    requireCheck("provider request totals match the explicit synthetic fixtures", authCalls.length >= 4 && stripeCalls.some(item => item.method === "POST" && item.path === "/v1/checkout/sessions"), `auth=${authCalls.length} stripe=${stripeCalls.length}`);

    log(`\n${results.filter(item => item.ok).length}/${results.length} checks passed.`);
    return {
      failures: results.filter(item => !item.ok).length,
      checks: results,
      blockedEgressCount: blockedEgress.length,
      providerCalls: {
        auth: authCalls.length,
        stripe: stripeCalls.length,
        stripeRoutes: stripeCalls.map(item => `${item.method} ${item.path}`),
      },
      authStateMode,
      baseUrl: base,
      routes: [...LOCAL_ACCEPTANCE_ROUTES],
    };
  } finally {
    await miniflare?.dispose();
    rmSync(tempDir, { recursive: true, force: true });
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const baseUrl = acceptanceBaseUrl(process.env.ACCEPT_BASE_URL, process.argv.slice(2)[0]);
    const result = await runLocalAcceptance({ baseUrl });
    process.exitCode = result.failures === 0 ? 0 : 1;
  } catch (error) {
    console.error(`FAIL  local Cloudflare acceptance - ${error instanceof Error ? error.message : "unknown failure"}`);
    process.exitCode = 1;
  }
}

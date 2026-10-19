import assert from "node:assert/strict";
import test from "node:test";
import { LOCAL_ACCEPTANCE_ROUTES, runLocalAcceptance } from "./cloudflare-local-acceptance.mjs";

test("local Cloudflare acceptance runs the Worker, full D1 schema and synthetic auth/Stripe transitions", { timeout: 120_000 }, async () => {
  const result = await runLocalAcceptance({ log: () => {} });

  assert.equal(result.failures, 0, JSON.stringify(result.checks.filter(check => !check.ok)));
  assert.equal(result.baseUrl, "http://127.0.0.1:8787");
  assert.equal(result.blockedEgressCount, 0);
  assert.equal(result.authStateMode, 0o600);
  assert.ok(result.providerCalls.auth >= 4);
  assert.ok(result.providerCalls.stripe >= 4);
  const checkNames = new Set(result.checks.map(check => check.name));
  for (const name of [
    "the live Checkout reservation migration is present",
    "POST /api/billing/webhook verifies and applies a signed synthetic subscription.created event",
    "created subscription is reconciled through Stripe GET and grants Starter with its AI limit",
    "POST /api/billing/webhook applies a signed subscription.updated cancellation",
    "GET /api/billing/status preserves end-of-period cancellation after Stripe reconciliation",
    "GET /api/billing/status enables the portal only after the synthetic test configuration is verified",
    "POST /api/billing/portal creates a synthetic session for the linked customer",
    "POST /api/billing/webhook applies a signed subscription.deleted event",
    "deleted subscription returns the account to Free while retaining its linked customer",
  ]) assert.ok(checkNames.has(name), `missing acceptance check: ${name}`);
  assert.equal(result.providerCalls.stripeRoutes.filter(route => route === "GET /v1/subscriptions/sub_localacceptance01").length, 7);
  assert.ok(result.providerCalls.stripeRoutes.includes("GET /v1/checkout/sessions/cs_test_localacceptance01"));
  assert.ok(result.providerCalls.stripeRoutes.includes("GET /v1/billing_portal/configurations/bpc_localacceptance1"));
  assert.ok(result.providerCalls.stripeRoutes.includes("POST /v1/billing_portal/sessions"));
  assert.deepEqual(result.routes, [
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
  assert.deepEqual(result.routes, [...LOCAL_ACCEPTANCE_ROUTES]);
});

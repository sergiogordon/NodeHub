import assert from "node:assert/strict";
import test from "node:test";
import { createBillingWebhookBoundary, normalizeBillingEvent } from "./billing-boundary.mjs";
import { createTenantDirectory } from "./tenant-directory.mjs";

const wallet = `0x${"a".repeat(40)}`;

test("deletion always cancels access and invalid timestamp is a controlled error", () => {
  const input = event("acct_" + "a".repeat(32));
  assert.equal(normalizeBillingEvent({ ...input, type: "customer.subscription.deleted" }).status, "canceled");
  assert.throws(() => normalizeBillingEvent(event("acct_" + "a".repeat(32), { current_period_end: Number.MAX_SAFE_INTEGER })), { code: "BILLING_PERIOD_INVALID" });
});

function event(accountId, overrides = {}) {
  return {
    id: "evt_subscription_1",
    type: "customer.subscription.updated",
    data: {
      object: {
        id: "sub_123",
        customer: "cus_123",
        status: "active",
        current_period_end: 1799971200,
        metadata: { nodehubAccountId: accountId, nodehubPlanId: "operator" },
        ...overrides,
      },
    },
  };
}

test("billing boundary normalizes only supported subscription events", () => {
  const normalized = normalizeBillingEvent(event("acct_" + "a".repeat(32)));
  assert.deepEqual(normalized, {
    eventId: "evt_subscription_1",
    type: "customer.subscription.updated",
    accountId: "acct_" + "a".repeat(32),
    planId: "operator",
    status: "active",
    provider: "stripe",
    customerId: "cus_123",
    subscriptionId: "sub_123",
    currentPeriodEnd: "2027-01-15T00:00:00.000Z",
  });
  assert.throws(() => normalizeBillingEvent({ ...event("acct_" + "a".repeat(32)), type: "invoice.paid" }), { code: "BILLING_EVENT_TYPE_UNSUPPORTED" });
  assert.throws(() => normalizeBillingEvent(event("acct_" + "a".repeat(32), { metadata: null })), { code: "BILLING_METADATA_REQUIRED" });
  assert.throws(() => normalizeBillingEvent(event("acct_" + "a".repeat(32), { metadata: { nodehubAccountId: "acct_" + "a".repeat(32), nodehubPlanId: "unknown" } })), { code: "BILLING_PLAN_UNSUPPORTED" });
});

test("billing webhook application is idempotent and updates only the addressed tenant", async () => {
  const directory = createTenantDirectory();
  const tenant = directory.provisionForIdentity({ subjectId: "provider-a", walletAddress: wallet });
  const boundary = createBillingWebhookBoundary({
    tenantDirectory: directory,
    verifySignature: async (_body, signature) => {
      assert.equal(signature, "test-signature");
      return event(tenant.accountId);
    },
  });
  const first = await boundary.receive({ rawBody: "{}", signature: "test-signature" });
  const duplicate = await boundary.receive({ rawBody: "{}", signature: "test-signature" });
  assert.equal(first.state, "applied");
  assert.equal(duplicate.state, "duplicate");
  assert.equal(directory.getTenant(tenant.accountId).plan, "operator");
  assert.equal(directory.getTenant(tenant.accountId).subscription.subscriptionId, "sub_123");
});

test("billing boundary stays disabled without an explicitly supplied signature verifier", async () => {
  const directory = createTenantDirectory();
  const boundary = createBillingWebhookBoundary({ tenantDirectory: directory });
  await assert.rejects(boundary.receive({ rawBody: "{}", signature: "ignored" }), { code: "BILLING_SIGNATURE_VERIFIER_NOT_CONFIGURED", status: 503 });
});

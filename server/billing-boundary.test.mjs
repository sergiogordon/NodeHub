import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createBillingWebhookBoundary, normalizeBillingEvent } from "./billing-boundary.mjs";
import { createTenantDirectory } from "./tenant-directory.mjs";
import { createMemoryBillingReconciliationLockStore } from "./storage/stripe-checkout-reservation-store.mjs";

const wallet = `0x${"a".repeat(40)}`;

function event(accountId, overrides = {}) {
  return {
    id: "evt_subscription_1",
    type: "customer.subscription.updated",
    livemode: false,
    data: { object: { id: "sub_123", metadata: { nodehubAccountId: accountId, nodehubPlanId: "operator" }, ...overrides } },
  };
}

function reconciled(accountId, overrides = {}) {
  return {
    accountId,
    planId: "operator",
    status: "active",
    customerId: "cus_123",
    subscriptionId: "sub_123",
    currentPeriodEnd: "2027-01-15T00:00:00.000Z",
    cancelAtPeriodEnd: true,
    ...overrides,
  };
}

test("normalization uses server-reconciled plan and period data", () => {
  const accountId = "acct_" + "a".repeat(32);
  const normalized = normalizeBillingEvent(event(accountId), reconciled(accountId));
  assert.deepEqual(normalized, {
    eventId: "evt_subscription_1",
    type: "customer.subscription.updated",
    eventType: "customer.subscription.updated",
    accountId,
    planId: "operator",
    status: "active",
    provider: "stripe",
    customerId: "cus_123",
    subscriptionId: "sub_123",
    currentPeriodEnd: "2027-01-15T00:00:00.000Z",
    cancelAtPeriodEnd: true,
  });
  assert.throws(() => normalizeBillingEvent(event(accountId), reconciled(accountId, { currentPeriodEnd: Number.MAX_SAFE_INTEGER })), { code: "BILLING_PERIOD_INVALID" });
  assert.throws(() => normalizeBillingEvent({ ...event(accountId), livemode: true }, reconciled(accountId)), { code: "BILLING_LIVEMODE_MISMATCH" });
  assert.throws(() => normalizeBillingEvent({ ...event(accountId), type: "invoice.paid" }, reconciled(accountId)), { code: "BILLING_EVENT_TYPE_UNSUPPORTED" });
  assert.throws(() => normalizeBillingEvent(event(accountId), { accountId, id: "sub_no_metadata", status: "active" }), { code: "BILLING_PLAN_INVALID", status: 400 });
});
test("verified current Stripe state applies idempotently only to the addressed tenant", async () => {
  const directory = createTenantDirectory();
  const tenant = directory.provisionForIdentity({ subjectId: "provider-a", walletAddress: wallet });
  let reconciliations = 0;
  let currentState = reconciled(tenant.accountId);
  const boundary = createBillingWebhookBoundary({
    tenantDirectory: directory,
    verifySignature: async (_body, signature) => {
      assert.equal(signature, "test-signature");
      return event(tenant.accountId);
    },
    reconcileEvent: async signedEvent => {
      reconciliations += 1;
      assert.equal(signedEvent.data.object.id, "sub_123");
      return currentState;
    },
  });
  const first = await boundary.receive({ rawBody: "{}", signature: "test-signature" });
  currentState = reconciled(tenant.accountId, { status: "canceled", cancelAtPeriodEnd: false });
  const duplicate = await boundary.receive({ rawBody: "{}", signature: "test-signature" });
  assert.equal(first.state, "applied");
  assert.equal(duplicate.state, "duplicate");
  assert.equal(duplicate.accountId, tenant.accountId);
  assert.equal(directory.findBillingEvent("evt_subscription_1").digest, createHash("sha256").update("{}", "utf8").digest("hex"));
  assert.equal(reconciliations, 1, "a signed replay is recognized before current Stripe state is fetched");
  await assert.rejects(boundary.receive({ rawBody: "{\"changed\":true}", signature: "test-signature" }), { code: "BILLING_EVENT_CONFLICT", status: 409 });
  assert.equal(reconciliations, 1, "a changed body with the same event id conflicts before reconciliation");
  assert.equal(directory.getTenant(tenant.accountId).plan, "operator");
  assert.equal(directory.getTenant(tenant.accountId).subscription.subscriptionId, "sub_123");
  assert.equal(directory.getTenant(tenant.accountId).subscription.cancelAtPeriodEnd, true);
});

test("a replay from origin/main digest rows is recognized before Stripe reconciliation", async () => {
  const billingEvents = new Map();
  const directory = createTenantDirectory({ billingEvents });
  const tenant = directory.provisionForIdentity({ subjectId: "provider-legacy", walletAddress: wallet });
  const eventId = "evt_legacy_subscription";
  const currentPeriodEnd = "2027-01-15T00:00:00.000Z";
  const signedEvent = {
    id: eventId,
    type: "customer.subscription.updated",
    livemode: false,
    data: { object: {
      id: "sub_legacy",
      customer: "cus_legacy",
      status: "active",
      current_period_end: Date.parse(currentPeriodEnd) / 1000,
      metadata: { nodehubAccountId: tenant.accountId, nodehubPlanId: "operator" },
    } },
  };
  const oldDigest = createHash("sha256").update(JSON.stringify([
    tenant.accountId, "stripe", "active", "operator", "cus_legacy", "sub_legacy", currentPeriodEnd,
  ])).digest("hex");
  billingEvents.set(eventId, { accountId: tenant.accountId, eventType: signedEvent.type, processedAt: "2026-10-18T00:00:00.000Z", digest: oldDigest });
  const rawBody = JSON.stringify(signedEvent);
  let reconciliations = 0;
  const boundary = createBillingWebhookBoundary({
    tenantDirectory: directory,
    verifySignature: async () => signedEvent,
    reconcileEvent: async () => { reconciliations += 1; throw new Error("legacy replay must not reconcile"); },
  });

  assert.deepEqual(await boundary.receive({ rawBody, signature: "valid" }), { state: "duplicate", eventId, accountId: tenant.accountId });
  assert.equal(reconciliations, 0);
});

test("signature, live-mode, and reconciliation gates fail closed", async () => {
  const directory = createTenantDirectory();
  const tenant = directory.provisionForIdentity({ subjectId: "provider-a", walletAddress: wallet });
  const missingVerifier = createBillingWebhookBoundary({ tenantDirectory: directory });
  await assert.rejects(missingVerifier.receive({ rawBody: "{}", signature: "ignored" }), { code: "BILLING_SIGNATURE_VERIFIER_NOT_CONFIGURED", status: 503 });

  const noReconciliation = createBillingWebhookBoundary({
    tenantDirectory: directory,
    verifySignature: async () => event(tenant.accountId),
  });
  await assert.rejects(noReconciliation.receive({ rawBody: "{}", signature: "signed" }), { code: "BILLING_RECONCILIATION_NOT_CONFIGURED", status: 503 });

  const liveEvent = createBillingWebhookBoundary({
    tenantDirectory: directory,
    verifySignature: async () => ({ ...event(tenant.accountId), livemode: true }),
    reconcileEvent: async () => { throw new Error("must not reconcile a live event"); },
  });
  await assert.rejects(liveEvent.receive({ rawBody: "{}", signature: "signed" }), { code: "BILLING_LIVEMODE_MISMATCH", status: 400 });
});

test("legacy signed live webhook reconciles current Stripe state and keeps test mode separate", async () => {
  const directory = createTenantDirectory();
  const tenant = directory.provisionForIdentity({ subjectId: "provider-live-legacy", walletAddress: wallet });
  const signedLiveEvent = {
    ...event(tenant.accountId, {
      id: "sub_123",
      customer: "cus_123",
      status: "active",
      current_period_end: Date.parse("2027-01-15T00:00:00.000Z") / 1000,
      cancel_at_period_end: true,
      metadata: { nodehubAccountId: tenant.accountId, nodehubPlanId: "operator" },
    }),
    livemode: true,
  };
  const rawBody = JSON.stringify(signedLiveEvent);
  let reconciliations = 0;
  const boundary = createBillingWebhookBoundary({
    tenantDirectory: directory,
    verifySignature: async () => signedLiveEvent,
    reconcileLegacyLiveEvent: async received => {
      reconciliations += 1;
      assert.equal(received.livemode, true);
      return reconciled(tenant.accountId, { cancelAtPeriodEnd: true });
    },
    legacyLiveCompatibility: true,
  });
  const first = await boundary.receive({ rawBody, signature: "valid-live-signature" });
  const retry = await boundary.receive({ rawBody, signature: "valid-live-signature" });
  assert.equal(first.state, "applied");
  assert.equal(retry.state, "duplicate");
  assert.equal(directory.getTenant(tenant.accountId).subscription.status, "active");
  assert.equal(directory.getTenant(tenant.accountId).subscription.cancelAtPeriodEnd, true);
  assert.equal(reconciliations, 1, "an identical signed replay is rejected before another Stripe read");

  const testOnlyBoundary = createBillingWebhookBoundary({ tenantDirectory: directory, verifySignature: async () => signedLiveEvent });
  await assert.rejects(testOnlyBoundary.receive({ rawBody: JSON.stringify({ ...signedLiveEvent, id: "evt_live_blocked" }), signature: "valid-live-signature" }), { code: "BILLING_LIVEMODE_MISMATCH", status: 400 });
});

test("legacy live events never apply signed snapshots and serialize out-of-order retries", async () => {
  const directory = createTenantDirectory();
  const tenant = directory.provisionForIdentity({ subjectId: "provider-live-ordering", walletAddress: wallet });
  const activeSnapshot = event(tenant.accountId, {
    id: "sub_123",
    customer: "cus_123",
    status: "active",
    current_period_end: Date.parse("2027-01-15T00:00:00.000Z") / 1000,
    metadata: { nodehubAccountId: tenant.accountId, nodehubPlanId: "operator" },
  });
  const staleActiveEvent = { ...activeSnapshot, id: "evt_old_active", created: 1_800_000_000, livemode: true };
  const cancellationEvent = {
    ...event(tenant.accountId, { ...activeSnapshot.data.object, status: "canceled", cancel_at_period_end: false }),
    id: "evt_new_canceled",
    created: 1_800_000_001,
    livemode: true,
  };
  let currentStripeState = reconciled(tenant.accountId, { status: "active" });
  let startFirstRead;
  let releaseFirstRead;
  const firstReadStarted = new Promise(resolve => { startFirstRead = resolve; });
  const firstReadGate = new Promise(resolve => { releaseFirstRead = resolve; });
  let reconciliations = 0;
  const lockStore = createMemoryBillingReconciliationLockStore();
  const makeBoundary = () => createBillingWebhookBoundary({
    tenantDirectory: directory,
    verifySignature: async raw => JSON.parse(raw),
    reconcileLegacyLiveEvent: async signedEvent => {
      reconciliations += 1;
      if (signedEvent.id === staleActiveEvent.id) {
        startFirstRead();
        await firstReadGate;
      }
      return currentStripeState;
    },
    legacyLiveCompatibility: true,
    reconciliationLockStore: lockStore,
  });
  const firstIsolate = makeBoundary();
  const secondIsolate = makeBoundary();
  const staleBody = JSON.stringify(staleActiveEvent);
  const cancelBody = JSON.stringify(cancellationEvent);
  const delayedOldDelivery = firstIsolate.receive({ rawBody: staleBody, signature: "synthetic-live-signature" });
  await firstReadStarted;

  // A later event cannot race the in-flight Stripe read in a second Worker
  // isolate. It receives a retryable response while the durable lease is held.
  currentStripeState = reconciled(tenant.accountId, { status: "canceled", cancelAtPeriodEnd: false });
  await assert.rejects(secondIsolate.receive({ rawBody: cancelBody, signature: "synthetic-live-signature" }), { code: "BILLING_RECONCILIATION_BUSY", status: 503 });
  releaseFirstRead();

  const appliedFromCurrentState = await delayedOldDelivery;
  assert.equal(appliedFromCurrentState.subscriptionStatus, "canceled", "an older active event stores Stripe's current canceled state");
  const retriedCancellation = await secondIsolate.receive({ rawBody: cancelBody, signature: "synthetic-live-signature" });
  assert.equal(retriedCancellation.subscriptionStatus, "canceled");
  assert.equal(directory.getTenant(tenant.accountId).subscription.status, "canceled");
  assert.equal(reconciliations, 2, "the busy event was not reconciled until its retry");

  const replay = await firstIsolate.receive({ rawBody: staleBody, signature: "synthetic-live-signature" });
  assert.equal(replay.state, "duplicate");
  assert.equal(directory.getTenant(tenant.accountId).subscription.status, "canceled", "replaying the old active body cannot restore access");
  assert.equal(reconciliations, 2, "replay protection avoids an unnecessary live Stripe request");
});

test("legacy live compatibility has no snapshot-only fallback when the read-only reconciler is missing", async () => {
  const directory = createTenantDirectory();
  const tenant = directory.provisionForIdentity({ subjectId: "provider-live-missing-reconciler", walletAddress: wallet });
  const signedLiveEvent = { ...event(tenant.accountId), livemode: true };
  const boundary = createBillingWebhookBoundary({
    tenantDirectory: directory,
    verifySignature: async () => signedLiveEvent,
    legacyLiveCompatibility: true,
  });
  await assert.rejects(boundary.receive({ rawBody: JSON.stringify(signedLiveEvent), signature: "valid-live-signature" }), { code: "BILLING_LIVE_RECONCILIATION_NOT_CONFIGURED", status: 503 });
  assert.equal(directory.getTenant(tenant.accountId).plan, "pilot");
  assert.equal(directory.getTenant(tenant.accountId).subscription.status, "not_configured");
});

test("reconciliation is serialized per tenant until the subscription snapshot is durable", async () => {
  const directory = createTenantDirectory();
  const tenant = directory.provisionForIdentity({ subjectId: "provider-serialized", walletAddress: wallet });
  let snapshot = reconciled(tenant.accountId, { status: "active" });
  let releaseFirstRead;
  let firstReadStarted;
  const started = new Promise(resolve => { firstReadStarted = resolve; });
  const firstReadGate = new Promise(resolve => { releaseFirstRead = resolve; });
  const boundary = createBillingWebhookBoundary({
    tenantDirectory: directory,
    verifySignature: async raw => JSON.parse(raw),
    reconcileEvent: async () => {
      const observed = snapshot;
      if (observed.status === "active") { firstReadStarted(); await firstReadGate; }
      return observed;
    },
  });
  const firstEvent = { ...event(tenant.accountId), id: "evt_snapshot_old" };
  const newerEvent = { ...event(tenant.accountId), id: "evt_snapshot_new" };
  const firstRequest = boundary.receive({ rawBody: JSON.stringify(firstEvent), signature: "valid" });
  await started;
  snapshot = reconciled(tenant.accountId, { status: "canceled", cancelAtPeriodEnd: false });
  await assert.rejects(boundary.receive({ rawBody: JSON.stringify(newerEvent), signature: "valid" }), { code: "BILLING_RECONCILIATION_BUSY", status: 503 });
  releaseFirstRead();
  assert.equal((await firstRequest).subscriptionStatus, "active");
  const retriedNewer = await boundary.receive({ rawBody: JSON.stringify(newerEvent), signature: "valid" });
  assert.equal(retriedNewer.subscriptionStatus, "canceled");
  assert.equal(directory.getTenant(tenant.accountId).subscription.status, "canceled");
});

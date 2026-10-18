import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createBillingWebhookBoundary } from "./billing-boundary.mjs";
import { createD1TenantDirectory } from "./storage/d1-tenant-store.mjs";
import { createD1BillingReconciliationLockStore } from "./storage/stripe-checkout-reservation-store.mjs";
import { readMigrationSql } from "./storage/migration-fixtures.mjs";

let createSqliteD1 = null;
let sqliteUnavailable = false;
try { ({ createSqliteD1 } = await import("./storage/d1-sqlite-shim.mjs")); }
catch (error) {
  const missing = error?.code === "ERR_UNKNOWN_BUILTIN_MODULE" && /node:sqlite\b/.test(String(error?.message));
  if (!missing) throw error;
  sqliteUnavailable = true;
}

const STORAGE_KEY = "d4".repeat(32);

test("a warm D1 isolate preserves a newer subscription and recognizes a durable webhook replay", { skip: sqliteUnavailable ? "node:sqlite unavailable" : false }, async t => {
  const db = createSqliteD1();
  db.exec(readMigrationSql());
  t.after(() => db.close());

  const writer = createD1TenantDirectory({ db, storageKey: STORAGE_KEY });
  await writer.hydrate();
  const tenant = writer.provisionForIdentity({ subjectId: "billing-owner", walletAddress: `0x${"ab".repeat(20)}` });
  await writer.flush();
  writer.applySubscriptionEvent({
    eventId: "evt_current_subscription",
    eventType: "customer.subscription.created",
    accountId: tenant.accountId,
    provider: "stripe",
    status: "active",
    planId: "operator",
    customerId: "cus_synthetic",
    subscriptionId: "sub_current",
  });
  await writer.flush();

  // Both isolates hydrate before the delayed event is committed. C retains a
  // stale event ledger and subscription snapshot throughout the writer's work.
  const delayedIsolate = createD1TenantDirectory({ db, storageKey: STORAGE_KEY });
  const replayIsolate = createD1TenantDirectory({ db, storageKey: STORAGE_KEY });
  await delayedIsolate.hydrate();
  await replayIsolate.hydrate();

  const signedEvent = {
    id: "evt_delayed_old_subscription",
    type: "customer.subscription.deleted",
    livemode: false,
    data: { object: {
      id: "sub_old",
      customer: "cus_synthetic",
      status: "canceled",
      metadata: { nodehubAccountId: tenant.accountId, nodehubPlanId: "pilot" },
    } },
  };
  const rawBody = JSON.stringify(signedEvent);
  const digest = createHash("sha256").update(rawBody, "utf8").digest("hex");
  const lockStore = createD1BillingReconciliationLockStore({ db });
  let reconciliations = 0;
  const makeBoundary = directory => createBillingWebhookBoundary({
    tenantDirectory: directory,
    verifySignature: async body => JSON.parse(body),
    reconcileEvent: async event => {
      reconciliations += 1;
      assert.equal(event.data.object.id, "sub_old");
      return {
        accountId: tenant.accountId,
        planId: "pilot",
        status: "canceled",
        customerId: "cus_synthetic",
        subscriptionId: "sub_old",
        currentPeriodEnd: null,
        cancelAtPeriodEnd: false,
      };
    },
    reconciliationLockStore: lockStore,
    refreshBillingState: async accountId => {
      await directory.flush();
      return directory.refreshBillingState(accountId);
    },
    persistSubscriptionChanges: () => directory.flush(),
  });

  const applied = await makeBoundary(delayedIsolate).receive({ rawBody, signature: "synthetic-valid-signature" });
  assert.equal(applied.state, "stale", "a replaced subscription's delayed event is stored for replay safety without replacing the newer subscription");
  assert.equal(reconciliations, 1);
  const storedSubscription = await db.prepare("SELECT provider_subscription_id, plan_id, status FROM subscriptions WHERE account_id = ?").bind(tenant.accountId).first();
  assert.deepEqual({ ...storedSubscription }, { provider_subscription_id: "sub_current", plan_id: "operator", status: "active" });
  assert.equal((await db.prepare("SELECT payload_hash FROM billing_events WHERE event_id = ?").bind(signedEvent.id).first()).payload_hash, digest);

  const replay = await makeBoundary(replayIsolate).receive({ rawBody, signature: "synthetic-valid-signature" });
  assert.deepEqual(replay, { state: "duplicate", eventId: signedEvent.id, accountId: tenant.accountId });
  assert.equal(reconciliations, 1, "an isolate with a stale in-memory ledger reads the durable D1 event before reconciling");
  const replaySubscription = await db.prepare("SELECT provider_subscription_id, plan_id, status FROM subscriptions WHERE account_id = ?").bind(tenant.accountId).first();
  assert.deepEqual({ ...replaySubscription }, { ...storedSubscription });
});

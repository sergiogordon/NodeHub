import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createSqliteD1 } from "./d1-sqlite-shim.mjs";
import { createD1BillingReconciliationLockStore, createD1StripeCheckoutReservationStore } from "./stripe-checkout-reservation-store.mjs";

const accountId = `acct_${"a".repeat(32)}`;
const migration = readFileSync(new URL("../../migrations/0043_stripe_checkout_reservations.sql", import.meta.url), "utf8");
const liveSessionMigration = readFileSync(new URL("../../migrations/0047_stripe_live_checkout_reservations.sql", import.meta.url), "utf8");

function fixture(t) {
  const db = createSqliteD1();
  t.after(() => db.close());
  db.exec("CREATE TABLE accounts (id TEXT PRIMARY KEY) STRICT;");
  db.prepare("INSERT INTO accounts (id) VALUES (?)").bind(accountId).run();
  db.exec(migration);
  db.exec(liveSessionMigration);
  return { db, store: createD1StripeCheckoutReservationStore({ db }) };
}

test("D1 checkout reservation serializes a single account and reuses its first Stripe idempotency key", async t => {
  const { db, store } = fixture(t);
  const claim = await store.claim({ accountId, planId: "starter", idempotencyKey: "a".repeat(32), nowSeconds: 1_800_000_000 });
  const retry = await store.claim({ accountId, planId: "starter", idempotencyKey: "b".repeat(32), nowSeconds: 1_800_000_001 });
  const otherPlan = await store.claim({ accountId, planId: "pro", idempotencyKey: "c".repeat(32), nowSeconds: 1_800_000_001 });
  assert.equal(claim.state, "claimed");
  assert.equal(retry.state, "claimed");
  assert.equal(retry.reservation.idempotencyKey, "a".repeat(32));
  assert.deepEqual(otherPlan, { state: "conflict" });

  await store.complete({ accountId, idempotencyKey: "a".repeat(32), sessionId: "cs_test_nodehub" });
  assert.equal((await store.get({ accountId })).sessionId, "cs_test_nodehub");
  await assert.rejects(store.complete({ accountId, idempotencyKey: "b".repeat(32), sessionId: "cs_test_other" }), /STRIPE_CHECKOUT_RESERVATION_STALE/);
  await store.release({ accountId, sessionId: "cs_test_nodehub" });
  assert.equal(await store.get({ accountId }), null);
  assert.equal((await store.claim({ accountId, planId: "pro", idempotencyKey: "d".repeat(32), nowSeconds: 1_800_000_002 })).state, "claimed");
  assert.equal((await db.prepare("SELECT COUNT(*) AS count FROM stripe_checkout_reservations").first()).count, 1);
});

test("an uncompleted Checkout reservation is reclaimed only after the expiry grace period", async t => {
  const { store } = fixture(t);
  const first = await store.claim({ accountId, planId: "starter", idempotencyKey: "a".repeat(32), nowSeconds: 1_800_000_000 });
  assert.equal(first.reservation.sessionExpiresAt, 1_800_000_000 + 24 * 60 * 60);
  assert.equal(first.reservation.expiresAt, first.reservation.sessionExpiresAt + 120);
  const beforeExpiry = await store.claim({ accountId, planId: "pro", idempotencyKey: "b".repeat(32), nowSeconds: first.reservation.expiresAt - 1 });
  const afterExpiry = await store.claim({ accountId, planId: "pro", idempotencyKey: "b".repeat(32), nowSeconds: first.reservation.expiresAt });
  assert.deepEqual(beforeExpiry, { state: "conflict" });
  assert.equal(afterExpiry.state, "claimed");
  assert.equal(afterExpiry.reservation.planId, "pro");
  assert.equal(afterExpiry.reservation.idempotencyKey, "b".repeat(32));
});

test("a stored Checkout session remains reserved past its session expiry until Stripe expiry is confirmed", async t => {
  const { store } = fixture(t);
  const first = await store.claim({ accountId, planId: "starter", idempotencyKey: "a".repeat(32), nowSeconds: 1_800_000_000 });
  await store.complete({ accountId, idempotencyKey: "a".repeat(32), sessionId: "cs_test_nodehub" });
  const otherPlan = await store.claim({ accountId, planId: "pro", idempotencyKey: "b".repeat(32), nowSeconds: first.reservation.sessionExpiresAt });
  assert.deepEqual(otherPlan, { state: "conflict" });
  await store.release({ accountId, sessionId: "cs_test_nodehub" });
  const afterConfirmation = await store.claim({ accountId, planId: "pro", idempotencyKey: "b".repeat(32), nowSeconds: first.reservation.sessionExpiresAt });
  assert.equal(afterConfirmation.state, "claimed");
  assert.equal(afterConfirmation.reservation.planId, "pro");
});

test("a legacy Operator reservation remains readable and reuses the same Starter reservation", async t => {
  const { db, store } = fixture(t);
  await db.prepare(`INSERT INTO stripe_checkout_reservations
    (account_id, plan_id, idempotency_key, stripe_session_id, session_expires_at, expires_at, created_at)
    VALUES (?, 'operator', ?, ?, ?, ?, ?)`)
    .bind(accountId, "legacycheckoutkey_123456", "cs_test_legacyoperator", 1_800_100_000, 1_800_100_120, 1_800_000_000).run();

  const existing = await store.get({ accountId });
  assert.equal(existing.planId, "starter");
  assert.equal(existing.sessionId, "cs_test_legacyoperator");
  const retry = await store.claim({ accountId, planId: "starter", idempotencyKey: "newcheckoutkey_123456", nowSeconds: 1_800_000_001 });
  assert.equal(retry.state, "claimed");
  assert.equal(retry.reservation.planId, "starter");
  assert.equal(retry.reservation.idempotencyKey, "legacycheckoutkey_123456");
  assert.equal(retry.reservation.sessionId, "cs_test_legacyoperator");
  await assert.rejects(store.claim({ accountId, planId: "operator", idempotencyKey: "oldcheckoutkey_123456", nowSeconds: 1_800_000_001 }), /STRIPE_CHECKOUT_RESERVATION_INVALID/);
});

test("live Checkout reservations use the additive live-session column and preserve the test-only constraint", async t => {
  const { db, store } = fixture(t);
  const claim = await store.claim({ accountId, planId: "starter", idempotencyKey: "livecheckoutkey_123456", nowSeconds: 1_800_000_000 });
  await store.complete({ accountId, idempotencyKey: claim.reservation.idempotencyKey, sessionId: "cs_live_nodehub" });
  assert.equal((await store.get({ accountId })).sessionId, "cs_live_nodehub");
  const row = await db.prepare("SELECT stripe_session_id, stripe_live_session_id FROM stripe_checkout_reservations WHERE account_id = ?").bind(accountId).first();
  assert.equal(row.stripe_session_id, null);
  assert.equal(row.stripe_live_session_id, "cs_live_nodehub");
  await assert.rejects(db.prepare("UPDATE stripe_checkout_reservations SET stripe_session_id = ? WHERE account_id = ?").bind("cs_live_invalid", accountId).run(), /stripe_checkout_reservation_session/);
  await store.release({ accountId, sessionId: "cs_live_nodehub" });
  assert.equal(await store.get({ accountId }), null);
});

test("D1 serializes reconciliation per account until the matching event releases its lease", async t => {
  const { db } = fixture(t);
  const locks = createD1BillingReconciliationLockStore({ db });
  assert.equal(await locks.ready(), true);
  assert.equal(await locks.claim({ accountId, eventId: "evt_first", nowSeconds: 1_800_000_000 }), true);
  assert.equal(await locks.claim({ accountId, eventId: "evt_second", nowSeconds: 1_800_000_001 }), false);
  await locks.release({ accountId, eventId: "evt_wrong" });
  assert.equal(await locks.claim({ accountId, eventId: "evt_second", nowSeconds: 1_800_000_002 }), false);
  await locks.release({ accountId, eventId: "evt_first" });
  assert.equal(await locks.claim({ accountId, eventId: "evt_second", nowSeconds: 1_800_000_003 }), true);
  assert.equal(await locks.claim({ accountId, eventId: "evt_third", nowSeconds: 1_800_000_064 }), true, "an abandoned Worker lock eventually expires");
});

import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createSqliteD1 } from "./storage/d1-sqlite-shim.mjs";
import { createD1PlanStore } from "./storage/d1-plan-store.mjs";
import { createPlanFoundation } from "./trial-plans.mjs";

const start = Date.parse("2026-01-01T00:00:00Z");
const owner = { tenantId: `acct_${"a".repeat(32)}`, organizationId: `org_${"a".repeat(32)}`, subjectId: "synthetic-billing-owner", walletAddress: `0x${"a".repeat(40)}` };
const reward = (period, usdCents = 22000) => ({ snapshotId: `synthetic-${period}`, ownerSubject: owner.subjectId, ownerWallet: owner.walletAddress, period, currency: "USD", asset: "UNO", beneficiary: "owner", complete: true, verified: true, valuationVerified: true, valuation: "synthetic USD only", usdCents });
async function harness(t) {
  const db = createSqliteD1(); db.exec(readFileSync(new URL("../migrations/0019_trial_plans.sql", import.meta.url), "utf8")); t.after(() => db.close());
  let clock = start, truth, readHook; let reads = 0;
  const reader = Object.assign(async () => { reads++; if (readHook) await readHook(); return structuredClone(truth); }, { testOnly: true });
  const plans = createPlanFoundation({ store: createD1PlanStore({ db }), testMode: true, admissionAfter: start, now: () => clock, readTestBillingSnapshot: reader, resolveTenant: async session => {
    if (session.tenantId !== owner.tenantId || session.subjectId !== owner.subjectId) throw new Error("WRONG_OWNER");
    return { accountId: owner.tenantId, organizationId: owner.organizationId, owner: { subjectId: owner.subjectId, walletAddress: owner.walletAddress }, createdAt: new Date(start).toISOString() };
  } });
  await plans.status(owner); await plans.recordRewardEvidence(owner, reward("2025-12"));
  const intent = await plans.checkoutPreview(owner, { consent: true });
  const meter = await plans.recurringMeterPreview(owner);
  const subscription = { eventId: "evt_subscription", created: 10, livemode: false, accountId: owner.tenantId, intentId: intent.intentId, meterId: meter.id, planId: "nodehub_paid_v1", priceId: "price_nodehub_test", amountCents: meter.amountCents, currency: "usd", interval: "month", customerId: "cus_synthetic", subscriptionId: "sub_synthetic", status: "active", paidThrough: "2026-02-01T00:00:00.000Z" };
  const invoice = { eventId: "evt_invoice", type: "invoice.paid", livemode: false, accountId: owner.tenantId, intentId: intent.intentId, meterId: meter.id, planId: "nodehub_paid_v1", invoiceId: "in_synthetic" };
  const snapshot = patch => ({ testOnly: true, snapshotId: "synthetic-current-read", observedAt: new Date(clock).toISOString(), accountId: owner.tenantId, intentId: intent.intentId, meterId: meter.id, servicePeriod: meter.servicePeriod, customerId: subscription.customerId, subscriptionId: subscription.subscriptionId, invoiceId: invoice.invoiceId, latestInvoiceId: invoice.invoiceId, currency: "usd", amountDueCents: meter.amountCents, amountPaidCents: meter.amountCents, invoiceStatus: "paid", subscriptionStatus: "active", paidThrough: subscription.paidThrough, ...patch });
  truth = snapshot();
  return { plans, db, intent, meter, subscription, invoice, snapshot, setClock: value => { clock = value; }, setTruth: value => { truth = value; }, setReadHook: value => { readHook = value; }, reads: () => reads };
}

test("invoice wakeups require consent, subscription binding and current paid evidence; replay is idempotent", async t => {
  const h = await harness(t);
  assert.equal((await h.plans.reconcileTestPayment(h.invoice)).state, "awaiting_subscription");
  assert.equal(h.reads(), 0);
  await h.plans.applyTestEvent(h.subscription);
  assert.equal((await h.plans.status(owner)).paid, false);
  await assert.rejects(h.plans.reconcileTestPayment({ ...h.invoice, meterId: "test_meter_foreign" }), /PLAN_METER_BINDING_MISMATCH/);
  await h.plans.reconcileTestPayment(h.invoice);
  assert.equal((await h.plans.status(owner)).paid, true);
  const reads = h.reads(); assert.equal((await h.plans.reconcileTestPayment(h.invoice)).state, "duplicate"); assert.equal(h.reads(), reads);
  await assert.rejects(h.plans.reconcileTestPayment({ ...h.invoice, type: "invoice.payment_failed" }), /BILLING_EVENT_CONFLICT/);
  await assert.rejects(h.plans.reconcileTestPayment({ ...h.invoice, livemode: true }), /LIVE_BILLING_DISABLED/);
});

test("event type/order cannot override current invoice truth; superseded failures cannot revoke a newer receipt", async t => {
  const h = await harness(t); await h.plans.applyTestEvent(h.subscription);
  await h.plans.reconcileTestPayment({ ...h.invoice, type: "invoice.payment_failed" });
  assert.equal((await h.plans.status(owner)).paid, true, "wake-up type is not authoritative settlement");
  h.setTruth(h.snapshot({ latestInvoiceId: "in_newer" }));
  assert.equal((await h.plans.reconcileTestPayment({ ...h.invoice, eventId: "evt_old_failure", type: "invoice.payment_failed" })).reason, "superseded_invoice");
  assert.equal((await h.plans.status(owner)).paid, true);
  h.setTruth(h.snapshot({ invoiceStatus: "open", amountPaidCents: 0, subscriptionStatus: "past_due" }));
  await h.plans.reconcileTestPayment({ ...h.invoice, eventId: "evt_paid_but_current_unpaid" });
  assert.equal((await h.plans.status(owner)).paid, false);
  h.setClock(Date.parse(h.subscription.paidThrough));
  h.setTruth(h.snapshot());
  await assert.rejects(h.plans.reconcileTestPayment({ ...h.invoice, eventId: "evt_expired" }), /PLAN_INVOICE_PERIOD_INVALID/);
});

test("monthly meter is immutable and atomic, requires new closed-month rewards and never renews access by itself", async t => {
  const h = await harness(t); await h.plans.applyTestEvent(h.subscription); await h.plans.reconcileTestPayment(h.invoice);
  const initial = await Promise.all(Array.from({ length: 12 }, () => h.plans.recurringMeterPreview(owner)));
  assert.equal(new Set(initial.map(row => row.id)).size, 1); assert.equal(initial[0].id, h.meter.id);
  h.setClock(Date.parse("2026-02-01T00:00:00Z"));
  assert.equal((await h.plans.status(owner)).paid, false);
  await assert.rejects(h.plans.recurringMeterPreview(owner), /REWARD_EVIDENCE_REQUIRED/);
  await h.plans.recordRewardEvidence(owner, reward("2026-01", 100000));
  const next = await h.plans.recurringMeterPreview(owner);
  assert.equal(next.amountCents, 2000); assert.equal(next.rewardPeriod, "2026-01"); assert.notEqual(next.id, h.meter.id); assert.equal(next.chargeCreated, false);
  assert.equal((await h.plans.status(owner)).paid, false);
  await h.plans.applyTestEvent({ ...h.subscription, eventId: "evt_renew", created: 11, meterId: next.id, amountCents: 2000, paidThrough: "2026-03-01T00:00:00.000Z" });
  assert.equal((await h.plans.status(owner)).paid, false);
  h.setTruth(h.snapshot({ invoiceId: "in_renewal", latestInvoiceId: "in_renewal", meterId: next.id, servicePeriod: next.servicePeriod, amountDueCents: 2000, amountPaidCents: 2000, paidThrough: "2026-03-01T00:00:00.000Z" }));
  await h.plans.reconcileTestPayment({ ...h.invoice, invoiceId: "in_renewal", meterId: next.id, eventId: "evt_renew_invoice" });
  assert.equal((await h.plans.status(owner)).paid, true);
  await h.plans.cancel(owner); await assert.rejects(h.plans.recurringMeterPreview(owner), /PLAN_OPT_IN_REQUIRED/);
});

test("mismatched, stale, partial and unpaid snapshots cannot grant paid access", async t => {
  const h = await harness(t); await h.plans.applyTestEvent(h.subscription);
  for (const patch of [{ testOnly: false }, { observedAt: "2025-12-31T00:00:00Z" }, { accountId: `acct_${"b".repeat(32)}` }, { customerId: "cus_foreign" }, { currency: "eur" }, { amountDueCents: 999 }, { amountPaidCents: 999 }, { paidThrough: "2027-01-01" }, { latestInvoiceId: null }]) {
    h.setTruth(h.snapshot(patch)); await assert.rejects(h.plans.reconcileTestPayment(h.invoice)); assert.equal((await h.plans.status(owner)).paid, false);
  }
  h.setTruth(h.snapshot({ invoiceStatus: "open", amountPaidCents: 0 })); await h.plans.reconcileTestPayment(h.invoice); assert.equal((await h.plans.status(owner)).paid, false);
});

test("cancellation racing a reconciliation read prevents unconfirmed paid access", async t => {
  const h = await harness(t); await h.plans.applyTestEvent(h.subscription);
  let release, announce;
  const ready = new Promise(resolve => { announce = resolve; }); const barrier = new Promise(resolve => { release = resolve; });
  h.setReadHook(async () => { announce(); await barrier; });
  const pending = h.plans.reconcileTestPayment(h.invoice);
  await ready; await h.plans.cancel(owner); release();
  await assert.rejects(pending, /PLAN_CANCELED_RENEWAL/);
  assert.equal((await h.plans.status(owner)).paid, false);
});


test("fresh wakeups cannot extend a settled invoice deadline, including after unpaid revocation", async t => {
  const h = await harness(t); await h.plans.applyTestEvent(h.subscription); await h.plans.reconcileTestPayment(h.invoice);
  const original = JSON.parse((await h.db.prepare("SELECT state_json FROM nodehub_plan_accounts WHERE account_id = ?").bind(owner.tenantId).first()).state_json).billing.receipts[h.invoice.invoiceId];
  h.setTruth(h.snapshot({ invoiceStatus: "open", amountPaidCents: 0, subscriptionStatus: "past_due" }));
  await h.plans.reconcileTestPayment({ ...h.invoice, eventId: "evt_revoked_settlement" });
  assert.equal((await h.plans.status(owner)).paid, false);
  const retained = JSON.parse((await h.db.prepare("SELECT state_json FROM nodehub_plan_accounts WHERE account_id = ?").bind(owner.tenantId).first()).state_json).billing.receipts[h.invoice.invoiceId];
  assert.deepEqual(retained, original);
  const extended = "2026-03-01T00:00:00.000Z";
  await h.plans.applyTestEvent({ ...h.subscription, eventId: "evt_later_subscription", created: 11, paidThrough: extended });
  h.setTruth(h.snapshot({ paidThrough: extended, snapshotId: "synthetic-later-current-state" }));
  await assert.rejects(h.plans.reconcileTestPayment({ ...h.invoice, eventId: "evt_extended_old_invoice" }), /PLAN_RECEIPT_IMMUTABLE/);
  h.setClock(Date.parse(h.subscription.paidThrough));
  assert.equal((await h.plans.status(owner)).paid, false);
});


test("accepted event IDs stay replay-safe even when they name an object prototype property", async t => {
  for (const type of ["subscription", "invoice"]) {
    const h = await harness(t);
    const subscription = { ...h.subscription, eventId: type === "subscription" ? "__proto__" : "constructor" };
    assert.equal((await h.plans.applyTestEvent(subscription)).state, "applied");
    assert.equal((await h.plans.applyTestEvent(subscription)).state, "duplicate");
    const invoice = { ...h.invoice, eventId: type === "invoice" ? "__proto__" : "constructor" };
    assert.equal((await h.plans.reconcileTestPayment(invoice)).state, "reconciled");
    assert.equal((await h.plans.reconcileTestPayment(invoice)).state, "duplicate");
  }
});

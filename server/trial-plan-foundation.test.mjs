import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, unlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSqliteD1 } from "./storage/d1-sqlite-shim.mjs";
import { createD1PlanStore } from "./storage/d1-plan-store.mjs";
import { createD1TenantDirectory } from "./storage/d1-tenant-store.mjs";
import { readMigrationSql } from "./storage/migration-fixtures.mjs";
import { createPlanFoundation, createMemoryPlanStore, pricePreview, verifiedNodeCount, TRIAL_MS } from "./trial-plans.mjs";

const start = Date.parse("2026-09-01T12:00:00Z");
const owner = { tenantId: `acct_${"a".repeat(32)}`, organizationId: `org_${"a".repeat(32)}`, subjectId: "verified-a", walletAddress: `0x${"a".repeat(40)}` };
const tenant = { accountId: owner.tenantId, createdAt: new Date(start).toISOString(), owner: { subjectId: owner.subjectId, walletAddress: owner.walletAddress } };
const nodes = (clock, ids = ["node-1", "node-2"]) => ({ ownerSubject: owner.subjectId, ownerWallet: owner.walletAddress, verified: true, complete: true, detailsComplete: true, unit: "provider-owned-node", unitVerified: true, observedAt: new Date(clock).toISOString(), source: "synthetic-provider-contract", nodes: ids.map(id => ({ id, ownerSubject: owner.subjectId })) });
const rewards = { snapshotId: "fixture-closed-month", ownerSubject: owner.subjectId, ownerWallet: owner.walletAddress, period: "2026-08", currency: "USD", asset: "UNO", beneficiary: "owner", complete: true, verified: true, valuationVerified: true, valuation: "fixture settled USD snapshot", usdCents: 22000 };
function harness(t) {
  const db = createSqliteD1();
  db.exec(readFileSync(new URL("../migrations/0020_trial_plans.sql", import.meta.url), "utf8"));
  t.after(() => db.close());
  let clock = start;
  let billingSnapshot;
  const readTestBillingSnapshot = Object.assign(async () => ({ ...structuredClone(billingSnapshot), observedAt: new Date(clock).toISOString() }), { testOnly: true });
  const make = () => createPlanFoundation({ store: createD1PlanStore({ db }), now: () => clock, testMode: true, admissionAfter: start, readTestBillingSnapshot, resolveTenant: async session => { assert.equal(session.tenantId, owner.tenantId); assert.equal(session.subjectId, owner.subjectId); assert.equal(session.walletAddress, owner.walletAddress); return tenant; } });
  return { db, make, setClock: value => { clock = value; }, setBilling: value => { billingSnapshot = value; } };
}
async function settle(h, plans, event) {
  const meter = await plans.recurringMeterPreview(owner);
  h.setBilling({ testOnly: true, snapshotId: "synthetic-current-invoice", accountId: owner.tenantId, intentId: event.intentId, meterId: meter.id, servicePeriod: meter.servicePeriod, customerId: event.customerId, subscriptionId: event.subscriptionId, invoiceId: "in_synthetic", latestInvoiceId: "in_synthetic", currency: "usd", amountDueCents: meter.amountCents, amountPaidCents: meter.amountCents, invoiceStatus: "paid", subscriptionStatus: "active", paidThrough: event.paidThrough });
  await plans.reconcileTestPayment({ eventId: `invoice_${event.eventId}`, type: "invoice.paid", livemode: false, accountId: owner.tenantId, intentId: event.intentId, meterId: meter.id, planId: "nodehub_paid_v1", invoiceId: "in_synthetic" });
}

test("real SQL admission survives reconnect/restart and expires at the exact day-30 boundary", async t => {
  const h = harness(t); const a = h.make();
  assert.equal((await a.status(owner)).state, "trial");
  const initial = await a.status(owner);
  h.setClock(start + TRIAL_MS - 1);
  assert.equal((await h.make().status(owner)).state, "trial");
  h.setClock(start + TRIAL_MS);
  assert.equal((await a.status(owner)).state, "evidence_required");
  assert.equal((await a.status(owner)).trialEndsAt, initial.trialEndsAt);
  await assert.rejects(a.authorize(owner, "features.paid"), /NODE_EVIDENCE_REQUIRED/);
  await a.authorize(owner, "account.read");
});

test("verified actual nodes: two vs three, duplicate identities, stale/incomplete/unknown never free", async t => {
  const h = harness(t); const a = h.make(); await a.status(owner); h.setClock(start + TRIAL_MS);
  await a.recordNodeEvidence(owner, nodes(start + TRIAL_MS));
  assert.equal((await a.status(owner)).state, "free");
  await a.recordNodeEvidence(owner, nodes(start + TRIAL_MS, ["node-1", "node-2", "node-3"]));
  assert.equal((await a.status(owner)).state, "upgrade_required");
  await assert.rejects(a.authorize(owner, "features.paid"), /PAID_PLAN_REQUIRED/);
  for (const patch of [{ complete: false }, { detailsComplete: false }, { unitVerified: false }, { observedAt: new Date(start).toISOString() }, { ownerSubject: "other" }, { nodes: null }, { nodes: [{ id: "node-1", ownerSubject: "other" }] }]) assert.equal(verifiedNodeCount({ ...nodes(start + TRIAL_MS), ...patch }, tenant.owner, start + TRIAL_MS), null);
  assert.equal(verifiedNodeCount(nodes(start, ["node-1", "node-1"]), tenant.owner, start), null);
  assert.equal((await a.recordNodeEvidence(owner, nodes(start + TRIAL_MS, ["node-1", "node-1"]))).state, "evidence_required");
  h.setClock(start + TRIAL_MS + 86400000);
  assert.equal((await h.make().status(owner)).state, "evidence_required");
});

test("a verified minimum above two restricts expired paid features without claiming an exact count", async t => {
  const h = harness(t); const a = h.make(); await a.status(owner);
  const evidence = { ...nodes(start + TRIAL_MS - 1, ["node-1", "node-2", "node-3"]), complete: false };
  h.setClock(start + TRIAL_MS - 1); await a.recordNodeEvidence(owner, evidence);
  assert.equal((await a.status(owner)).state, "trial");
  h.setClock(start + TRIAL_MS);
  const view = await h.make().status(owner);
  assert.equal(view.state, "upgrade_required"); assert.equal(view.verifiedNodeCount, null);
  assert.equal(view.verifiedMinimumNodeCount, 3); assert.equal(view.nodeCountCoverage, "verified_minimum");
  assert.equal(view.price.state, "unavailable"); assert.equal(view.paid, false);
  await assert.rejects(a.authorize(owner, "features.paid"), /PAID_PLAN_REQUIRED/);
  await assert.rejects(a.runAI(owner, 1, async () => "must not run"), /PAID_PLAN_REQUIRED/);
  await a.authorize(owner, "account.read");
  for (const ids of [[], ["one", "two"], ["one", "one", "two"]]) {
    await a.recordNodeEvidence(owner, { ...nodes(start + TRIAL_MS, ids), complete: false });
    assert.equal((await a.status(owner)).state, "evidence_required");
  }
  await a.recordNodeEvidence(owner, nodes(start + TRIAL_MS)); assert.equal((await a.status(owner)).state, "free");
});

test("stale, future, foreign or unverified minimums cannot force an upgrade or qualify for free", async t => {
  const h = harness(t); const a = h.make(); await a.status(owner); h.setClock(start + TRIAL_MS);
  const proof = { ...nodes(start + TRIAL_MS, ["one", "two", "three"]), complete: false };
  for (const patch of [{ observedAt: new Date(start).toISOString() }, { observedAt: new Date(start + TRIAL_MS + 1).toISOString() }, { ownerSubject: "foreign" }, { ownerWallet: "0x" + "b".repeat(40) }, { verified: false }, { detailsComplete: false }, { unitVerified: false }]) {
    const view = await a.recordNodeEvidence(owner, { ...proof, ...patch });
    assert.equal(view.state, "evidence_required"); assert.equal(view.verifiedMinimumNodeCount, null);
  }
});

test("safe pricing uses attributable closed-month USD cents and excludes unknown rewards", () => {
  for (const [usdCents, amountCents] of [[0, 500], [2000, 500], [12000, 500], [22000, 1000], [42000, 2000], [100000, 2000]]) assert.equal(pricePreview({ ...rewards, usdCents }, tenant.owner, start).amountCents, amountCents);
  for (const patch of [{ complete: false }, { beneficiary: "operator" }, { asset: "ULO" }, { valuationVerified: false }, { ownerSubject: "other" }, { usdCents: 2.2 }, { period: "2026-09" }, { currency: "EUR" }]) assert.equal(pricePreview({ ...rewards, ...patch }, tenant.owner, start).state, "unavailable");
});

test("test checkout requires owner opt-in/reward evidence; double clicks converge; ordered webhook/cancel lifecycle", async t => {
  const h = harness(t); const a = h.make(); await a.status(owner);
  await assert.rejects(a.checkoutPreview(owner, { consent: false }), /PLAN_OPT_IN_REQUIRED/);
  await assert.rejects(a.checkoutPreview(owner, { consent: true }), /REWARD_EVIDENCE_REQUIRED/);
  await a.recordRewardEvidence(owner, rewards);
  const [first, second] = await Promise.all([a.checkoutPreview(owner, { consent: true }), h.make().checkoutPreview(owner, { consent: true })]);
  assert.equal(first.intentId, second.intentId); assert.equal(first.amountCents, 1000);
  const event = { eventId: "evt_1", created: 100, livemode: false, accountId: owner.tenantId, intentId: first.intentId, planId: "nodehub_paid_v1", priceId: "price_nodehub_test", amountCents: 1000, currency: "usd", interval: "month", customerId: "cus_test", subscriptionId: "sub_test", status: "active", paidThrough: new Date(start + TRIAL_MS + 1000).toISOString() };
  assert.equal((await a.applyTestEvent(event)).state, "applied");
  assert.equal((await a.status(owner)).paid, false, "subscription active is not invoice settlement");
  await settle(h, a, event);
  assert.equal((await h.make().applyTestEvent(event)).state, "duplicate");
  assert.equal((await a.applyTestEvent({ ...event, eventId: "evt_old", created: 99, status: "past_due" })).state, "ignored");
  await assert.rejects(a.applyTestEvent({ ...event, eventId: "evt_wrong", created: 101, subscriptionId: "sub_other" }), /SUBSCRIPTION_BINDING_MISMATCH/);
  await assert.rejects(a.applyTestEvent({ ...event, eventId: "evt_live", created: 101, livemode: true }), /LIVE_BILLING_DISABLED/);
  h.setClock(start + TRIAL_MS); assert.equal((await h.make().status(owner)).state, "paid");
  await a.cancel(owner); await a.cancel(owner);
  assert.equal((await a.status(owner)).state, "paid_canceling");
  await a.applyTestEvent({ ...event, eventId: "evt_delayed", created: 102, paidThrough: new Date(start + TRIAL_MS + 86400000).toISOString() });
  assert.equal((await a.status(owner)).state, "paid_canceling");
  h.setClock(start + TRIAL_MS + 1000); assert.equal((await a.status(owner)).state, "evidence_required");
});

test("payment failure revokes paid features, immutable rewards prevent recalculation, and owner isolation holds", async t => {
  const h = harness(t); const a = h.make(); await a.status(owner); await a.recordRewardEvidence(owner, rewards);
  await assert.rejects(a.recordRewardEvidence(owner, { ...rewards, usdCents: 123 }), /REWARD_SNAPSHOT_IMMUTABLE/);
  const intent = await a.checkoutPreview(owner, { consent: true });
  const event = { eventId: "evt_paid", created: 1, livemode: false, accountId: owner.tenantId, intentId: intent.intentId, planId: "nodehub_paid_v1", priceId: "price_nodehub_test", amountCents: 1000, currency: "usd", interval: "month", customerId: "cus_test", subscriptionId: "sub_test", status: "active", paidThrough: new Date(start + TRIAL_MS + 1000).toISOString() };
  await a.applyTestEvent(event); await settle(h, a, event); h.setClock(start + TRIAL_MS);
  await a.applyTestEvent({ ...event, eventId: "evt_failed", created: 2, status: "past_due" });
  assert.equal((await h.make().status(owner)).paid, false);
  await assert.rejects(a.status({ ...owner, subjectId: "attacker" }));
  await a.authorize(owner, "account.read");
});

test("provider cancellation is terminal until an owner explicitly chooses a new intent", async t => {
  const h = harness(t); const a = h.make(); await a.status(owner); await a.recordRewardEvidence(owner, rewards);
  const intent = await a.checkoutPreview(owner, { consent: true });
  const event = { eventId: "evt_cancel_paid", created: 1, livemode: false, accountId: owner.tenantId, intentId: intent.intentId, planId: "nodehub_paid_v1", priceId: "price_nodehub_test", amountCents: 1000, currency: "usd", interval: "month", customerId: "cus_test", subscriptionId: "sub_test", status: "active", paidThrough: new Date(start + TRIAL_MS + 1000).toISOString() };
  await a.applyTestEvent(event);
  await settle(h, a, event);
  await a.applyTestEvent({ ...event, eventId: "evt_provider_deleted", created: 2, status: "canceled" });
  assert.equal((await a.status(owner)).paid, false);
  assert.equal((await a.applyTestEvent({ ...event, eventId: "evt_provider_deleted_ambiguous", created: 2, status: "canceled" })).state, "reconciliation_required");
  await assert.rejects(a.applyTestEvent({ ...event, eventId: "evt_after_deleted", created: 3 }), /SUBSCRIPTION_CANCELED/);
  assert.equal((await h.make().status(owner)).paid, false);
  const replacement = await a.checkoutPreview(owner, { consent: true });
  assert.notEqual(replacement.intentId, intent.intentId);
  await assert.rejects(a.applyTestEvent({ ...event, eventId: "evt_old_intent", created: 4 }), /PLAN_OPT_IN_REQUIRED/);
});

test("AI reservations are durable/atomic across isolates; trial lifetime and free cost caps; queued expiry", async t => {
  const h = harness(t); const a = h.make(); await a.status(owner);
  const b = h.make(); let calls = 0;
  const results = await Promise.allSettled(Array.from({ length: 30 }, (_, i) => (i % 2 ? a : b).runAI(owner, 1, async () => { calls++; return "mock"; })));
  assert.ok(results.some(r => r.status === "rejected")); assert.ok(calls <= 25);
  h.setClock(Date.parse("2026-10-01T00:00:00Z"));
  await assert.rejects(a.runAI(owner, 1, async () => { calls++; }), /AI_ALLOWANCE_REACHED/);
  h.setClock(start + TRIAL_MS); await assert.rejects(a.runAI(owner, 1, async () => { calls++; }), /NODE_EVIDENCE_REQUIRED/);
  await a.recordNodeEvidence(owner, nodes(start + TRIAL_MS));
  for (let i = 0; i < 5; i++) await a.runAI(owner, 1, async () => "mock");
  await assert.rejects(b.runAI(owner, 1, async () => { calls++; }), /AI_ALLOWANCE_REACHED/);
});

test("existing pilot admission is preserved with trial activation off", async t => {
  const h = harness(t);
  const legacy = createPlanFoundation({ store: createD1PlanStore({ db: h.db }), now: () => start, testMode: true, admissionAfter: start + 1, resolveTenant: async () => tenant });
  assert.equal((await legacy.status(owner)).state, "legacy_pilot");
  await legacy.authorize(owner, "features.paid");
  const off = createPlanFoundation({ testMode: false, resolveTenant: async () => tenant });
  assert.equal((await off.status(owner)).activation, "off");
});

test("immutable SQL admission ledger rejects recreated subject with same wallet", async t => {
  const h = harness(t); await h.make().status(owner);
  const otherTenant = { ...tenant, accountId: `acct_${"b".repeat(32)}`, owner: { ...tenant.owner, subjectId: "recreated-subject" } };
  const other = createPlanFoundation({ store: createD1PlanStore({ db: h.db }), now: () => start, testMode: true, admissionAfter: start, resolveTenant: async () => otherTenant });
  await assert.rejects(other.status({ ...owner, tenantId: otherTenant.accountId, subjectId: otherTenant.owner.subjectId }), /TRIAL_IDENTITY_CONFLICT/);
});

test("independent SQLite connections reserve atomically, refresh revocations, and retain immutable admission tombstones", async t => {
  const path = join(tmpdir(), `nodehub-plan-test-${randomUUID()}.sqlite`);
  const dbA = createSqliteD1({ filePath: path }); const dbB = createSqliteD1({ filePath: path });
  t.after(() => { dbA.close(); dbB.close(); unlinkSync(path); });
  dbA.exec(readFileSync(new URL("../migrations/0020_trial_plans.sql", import.meta.url), "utf8"));
  let clock = start; const make = db => createPlanFoundation({ testMode: true, store: createD1PlanStore({ db }), admissionAfter: start, now: () => clock, resolveTenant: async () => tenant });
  const a = make(dbA), b = make(dbB); await a.status(owner); let calls = 0;
  const results = await Promise.allSettled(Array.from({ length: 30 }, (_, i) => (i % 2 ? a : b).runAI(owner, 1, async () => { calls++; })));
  assert.equal(calls, 25); assert.equal(results.filter(r => r.status === "rejected").length, 5);
  assert.equal((await b.status(owner)).ai.usedCostMicros, 250000);
  clock = start + TRIAL_MS; await a.recordNodeEvidence(owner, nodes(clock)); assert.equal((await b.status(owner)).state, "free");
  await a.recordNodeEvidence(owner, { ...nodes(clock), complete: false }); assert.equal((await b.status(owner)).state, "evidence_required");
  await assert.rejects(dbA.prepare("UPDATE nodehub_plan_accounts SET trial_ends_at = ? WHERE account_id = ?").bind("2099-01-01", owner.tenantId).run(), /TRIAL_IDENTITY_IMMUTABLE/);
  await assert.rejects(dbA.prepare("DELETE FROM nodehub_plan_accounts WHERE account_id = ?").bind(owner.tenantId).run(), /TRIAL_LEDGER_RETAINED/);
});

test("ambiguous event order and wrong amount cannot preserve or grant paid features", async t => {
  const h = harness(t); const a = h.make(); await a.status(owner); await a.recordRewardEvidence(owner, rewards);
  const intent = await a.checkoutPreview(owner, { consent: true });
  const event = { eventId: "evt_order_a", created: 100, livemode: false, accountId: owner.tenantId, intentId: intent.intentId, planId: "nodehub_paid_v1", priceId: "price_nodehub_test", amountCents: 1000, currency: "usd", interval: "month", customerId: "cus_order", subscriptionId: "sub_order", status: "active", paidThrough: new Date(start + TRIAL_MS + 1000).toISOString() };
  await assert.rejects(a.applyTestEvent({ ...event, amountCents: 500 }), /PLAN_PRICE_INVALID/);
  await a.applyTestEvent(event); await settle(h, a, event); h.setClock(start + TRIAL_MS);
  assert.equal((await a.applyTestEvent({ ...event, eventId: "evt_order_b", status: "past_due" })).state, "reconciliation_required");
  assert.equal((await a.status(owner)).paid, false);
});

test("fresh tenant authorization refuses suspension and cross-tenant membership despite a warm D1 cache", async t => {
  const db = createSqliteD1(); t.after(() => db.close()); db.exec(readMigrationSql());
  const a = createD1TenantDirectory({ db, now: () => start }); await a.hydrate();
  const account = a.provisionForIdentity({ subjectId: owner.subjectId, walletAddress: owner.walletAddress }); await a.flush();
  const b = createD1TenantDirectory({ db, now: () => start }); await b.hydrate();
  const session = { ...owner, tenantId: account.accountId, organizationId: account.organizationId };
  assert.equal((await b.resolveFreshSession(session)).status, "active");
  await assert.rejects(b.resolveFreshSession({ ...session, subjectId: "attacker" }), /TENANT_SESSION_BINDING_MISMATCH/);
  await db.prepare("UPDATE accounts SET status = 'suspended' WHERE id = ?").bind(account.accountId).run();
  assert.equal(b.resolveSession(session).status, "active", "legacy working set is warm");
  await assert.rejects(b.resolveFreshSession(session), /TENANT_SESSION_BINDING_MISMATCH/);
});


test("fixed cutoff recovers interrupted admission before and after its write without renewing the deadline", async () => {
  for (const afterWrite of [false, true]) {
    const store = createMemoryPlanStore(); let interrupted = true;
    const faultStore = { ...store, async admit(state) {
      const record = afterWrite ? await store.admit(state) : null;
      if (interrupted) { interrupted = false; throw new Error("synthetic interrupted admission"); }
      return record ?? store.admit(state);
    } };
    const make = (clock, planStore) => createPlanFoundation({ testMode: true, store: planStore, admissionAfter: start, now: () => clock, resolveTenant: async () => tenant });
    await assert.rejects(make(start, faultStore).status(owner), /synthetic interrupted admission/);
    assert.equal(Boolean(await store.read(owner.tenantId)), afterWrite);
    const restored = await make(start + 86400000, store).status(owner);
    assert.equal(restored.trialStartedAt, new Date(start).toISOString());
    assert.equal(restored.trialEndsAt, new Date(start + TRIAL_MS).toISOString());
    assert.equal((await make(start + TRIAL_MS, store).status(owner)).state, "evidence_required");
  }
});

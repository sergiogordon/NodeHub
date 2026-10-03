import { randomUUID } from "node:crypto";
import { TenantDirectoryError } from "./tenant-directory.mjs";
import { prepareMonthlyMeter, validateInvoiceWakeup, verifyCurrentTestBilling } from "./plan-test-billing.mjs";

export const TRIAL_MS = 30 * 24 * 60 * 60 * 1000;
export const NODE_EVIDENCE_MAX_AGE_MS = 6 * 60 * 60 * 1000;
export const PLAN_POLICY = Object.freeze({ id: "nodehub_paid_v1", freeNodes: 2, trialDays: 30, minCents: 500, maxCents: 2000, rewardExemptionCents: 2000 });
// Conservative local evaluation allowances, awaiting commercial approval.
// Each reserved unit covers at most $0.01. Trial is lifetime, others UTC monthly.
export const AI_ALLOWANCES = Object.freeze({ trial: { units: 100, costMicros: 250000 }, free: { units: 10, costMicros: 50000 }, paid: { units: 100, costMicros: 500000 } });
export const AI_UNIT_COST_MICROS = 10000;
const accountShape = /^acct_[A-Za-z0-9_-]{32,64}$/;
const fail = (code, status = 409) => { throw new TenantDirectoryError(code, status); };
const periodAt = now => new Date(now).toISOString().slice(0, 7);
// Event IDs are opaque accepted strings, including JS prototype names. Define
// an own data key so each accepted ID survives JSON persistence and replay.
const rememberEvent = (state, id, digest) => Object.defineProperty(state.events, id, { value: digest, enumerable: true, writable: true, configurable: true });
const ownerMatches = (e, owner) => e?.ownerSubject === owner.subjectId && typeof e.ownerWallet === "string" && e.ownerWallet.toLowerCase() === owner.walletAddress.toLowerCase();

export function verifiedNodeOwnership(evidence, owner, now = Date.now()) {
  const observed = Date.parse(evidence?.observedAt);
  if (!ownerMatches(evidence, owner) || evidence.eligibilityVerified === false || evidence.verified !== true || typeof evidence.complete !== "boolean" || evidence.detailsComplete !== true || evidence.unit !== "provider-owned-node" || evidence.unitVerified !== true || typeof evidence.source !== "string" || !evidence.source || !Number.isFinite(observed) || observed > now || now - observed >= NODE_EVIDENCE_MAX_AGE_MS || !Array.isArray(evidence.nodes) || evidence.nodes.length > 100000) return { minimum: null, exact: null };
  const ids = new Set();
  for (const node of evidence.nodes) {
    if (typeof node?.id !== "string" || !node.id.trim() || node.id !== node.id.trim() || node.id.length > 256 || node.ownerSubject !== owner.subjectId) return { minimum: null, exact: null };
    if (ids.has(node.id)) return { minimum: null, exact: null };
    ids.add(node.id);
  }
  return { minimum: ids.size, exact: evidence.complete ? ids.size : null };
}

export function verifiedNodeCount(evidence, owner, now = Date.now()) {
  return verifiedNodeOwnership(evidence, owner, now).exact;
}

export function pricePreview(evidence, owner, now = Date.now()) {
  const closedMonth = new Date(now); closedMonth.setUTCDate(1); closedMonth.setUTCMonth(closedMonth.getUTCMonth() - 1);
  if (!ownerMatches(evidence, owner) || evidence.complete !== true || evidence.verified !== true || evidence.valuationVerified !== true || evidence.asset !== "UNO" || evidence.beneficiary !== "owner" || evidence.currency !== "USD" || typeof evidence.snapshotId !== "string" || !evidence.snapshotId || typeof evidence.valuation !== "string" || !evidence.valuation || !Number.isSafeInteger(evidence.usdCents) || evidence.usdCents < 0 || !/^\d{4}-(0[1-9]|1[0-2])$/.test(evidence.period ?? "") || evidence.period !== periodAt(closedMonth.getTime())) return { state: "unavailable", code: "REWARD_EVIDENCE_REQUIRED" };
  // Integer cents, half-up rounding of five percent; no float dollar arithmetic.
  const excess = BigInt(Math.max(0, evidence.usdCents - PLAN_POLICY.rewardExemptionCents));
  const share = (excess * 5n + 50n) / 100n;
  const amountCents = Number(share < 500n ? 500n : share > 2000n ? 2000n : share);
  return { state: "preview", amountCents, currency: "USD", rewardUsdCents: evidence.usdCents, rewardPeriod: evidence.period, snapshotId: evidence.snapshotId, valuation: evidence.valuation, formula: "max($5, min($20, 5% × max(0, owner rewards valued in USD − $20)))", testOnly: true };
}

export function createMemoryPlanStore() {
  const records = new Map();
  return Object.freeze({
    async read(id) { return records.has(id) ? structuredClone(records.get(id)) : null; },
    async admit(state) {
      if (!records.has(state.accountId)) {
        if ([...records.values()].some(r => r.state.owner.subjectId === state.owner.subjectId || r.state.owner.walletAddress === state.owner.walletAddress)) fail("TRIAL_IDENTITY_CONFLICT");
        records.set(state.accountId, { revision: 0, state: structuredClone(state) });
      }
      return this.read(state.accountId);
    },
    async compareAndSwap(id, revision, state) {
      if (records.get(id)?.revision !== revision) return false;
      if (state.subscription && [...records.entries()].some(([otherId, record]) => otherId !== id && record.state.subscription && (record.state.subscription.customerId === state.subscription.customerId || record.state.subscription.subscriptionId === state.subscription.subscriptionId))) fail("PLAN_BILLING_IDENTITY_CONFLICT");
      records.set(id, { revision: revision + 1, state: structuredClone(state) }); return true;
    },
  });
}

export function createPlanFoundation({ store, resolveTenant, now = Date.now, testMode = false, admissionAfter, readNodeEvidence = null, readTestBillingSnapshot = null } = {}) {
  if (typeof resolveTenant !== "function") throw new Error("PLAN_TENANT_RESOLVER_REQUIRED");
  if (testMode && (!store || !Number.isFinite(admissionAfter))) throw new Error("PLAN_ADMISSION_CONFIG_REQUIRED");
  if (readTestBillingSnapshot && (!testMode || typeof readTestBillingSnapshot !== "function" || readTestBillingSnapshot.testOnly !== true)) throw new Error("TEST_BILLING_READER_REQUIRED");
  const at = () => { const value = now(); if (!Number.isFinite(value)) fail("PLAN_TIME_INVALID", 500); return value; };
  async function recordFor(session) {
    const tenant = await resolveTenant(session);
    if (!tenant || tenant.accountId !== session.tenantId || !accountShape.test(tenant.accountId)) fail("PLAN_OWNER_BINDING_MISMATCH", 403);
    if (!testMode) return { tenant, record: null };
    if (tenant.owner.subjectId !== session.subjectId || tenant.owner.walletAddress.toLowerCase() !== session.walletAddress?.toLowerCase()) fail("PLAN_OWNER_BINDING_MISMATCH", 403);
    let record = await store.read(tenant.accountId);
    if (!record && Date.parse(tenant.createdAt) >= admissionAfter) {
      // Admission is derived from verified server provisioning, never client time.
      const created = Date.parse(tenant.createdAt);
      if (!Number.isFinite(created) || created > at()) fail("PLAN_ADMISSION_TIME_INVALID");
      record = await store.admit({ version: 1, accountId: tenant.accountId, organizationId: tenant.organizationId, owner: { ...tenant.owner, walletAddress: tenant.owner.walletAddress.toLowerCase() }, trialStartedAt: new Date(created).toISOString(), trialEndsAt: new Date(created + TRIAL_MS).toISOString(), nodeEvidence: null, rewardSnapshots: {}, latestRewardPeriod: null, intent: null, subscription: null, events: {}, aiUsage: {} });
    }
    if (record && (record.state.owner.subjectId !== session.subjectId || record.state.owner.walletAddress !== session.walletAddress.toLowerCase())) fail("TRIAL_IDENTITY_CONFLICT");
    return { tenant, record };
  }
  function decision(state) {
    const clock = at(); const ownership = verifiedNodeOwnership(state.nodeEvidence, state.owner, clock); const count = ownership.exact;
    const sub = state.subscription;
    const settled = state.billing?.settled;
    const paid = sub?.status === "active" && !sub.terminated && state.billing?.paymentBlocked === false && settled?.intentId === state.intent?.id && Number.isFinite(Date.parse(settled.paidThrough)) && clock < Date.parse(settled.paidThrough);
    const trial = clock < Date.parse(state.trialEndsAt);
    const effective = paid ? sub.cancelRequested ? "paid_canceling" : "paid" : trial ? "trial" : ownership.minimum > PLAN_POLICY.freeNodes ? "upgrade_required" : count !== null && count <= PLAN_POLICY.freeNodes ? "free" : "evidence_required";
    const allowanceId = paid ? "paid" : trial ? "trial" : effective === "free" ? "free" : null;
    const budgetKey = allowanceId === "trial" ? "trial" : `${allowanceId}:${periodAt(clock)}`;
    const used = state.aiUsage[budgetKey] ?? { units: 0, costMicros: 0 };
    const limit = AI_ALLOWANCES[allowanceId] ?? { units: 0, costMicros: 0 };
    const snapshot = state.rewardSnapshots[state.latestRewardPeriod];
    return { activation: "test_only", state: effective, paid, paidFeatures: trial || paid || effective === "free", trialStartedAt: state.trialStartedAt, trialEndsAt: state.trialEndsAt, serverNow: new Date(clock).toISOString(), verifiedNodeCount: count, verifiedMinimumNodeCount: ownership.minimum, nodeCountCoverage: count !== null ? "complete" : ownership.minimum !== null ? "verified_minimum" : "unknown", nodeEvidenceObservedAt: state.nodeEvidence?.observedAt ?? null, nodeEvidenceMaxAgeMs: NODE_EVIDENCE_MAX_AGE_MS, freeNodeThreshold: 2, subscriptionStatus: sub?.status ?? "not_configured", paymentState: state.billing?.paymentBlocked ? "unpaid" : settled ? "reconciled_test_invoice" : "invoice_required", paidThrough: settled && settled.intentId === state.intent?.id ? settled.paidThrough : null, cancelRequested: sub?.cancelRequested === true, ai: { period: budgetKey, usedUnits: used.units, limitUnits: limit.units, usedCostMicros: used.costMicros, limitCostMicros: limit.costMicros, reservationMicros: AI_UNIT_COST_MICROS }, price: pricePreview(snapshot, state.owner, clock), checkoutAvailable: testMode && !paid, checkoutIntentId: state.intent?.id ?? null, luna: "off", policyId: PLAN_POLICY.id };
  }
  const legacyView = () => ({ activation: testMode ? "test_only" : "off", state: "legacy_pilot", serverNow: new Date(at()).toISOString(), freeNodeThreshold: 2, verifiedNodeCount: null, paidFeatures: true, checkoutAvailable: false, luna: "off", policyId: PLAN_POLICY.id });
  async function status(session) { const { record } = await recordFor(session); return record ? decision(record.state) : legacyView(); }
  function assertDecision(view, capability) {
    if (capability === "account.read" || capability === "evidence.refresh") return;
    if (!["features.paid", "message.assist"].includes(capability)) fail("PLAN_CAPABILITY_UNKNOWN", 402);
    if (!view.paidFeatures) fail(view.state === "evidence_required" ? "NODE_EVIDENCE_REQUIRED" : "PAID_PLAN_REQUIRED", 402);
  }
  async function authorize(session, capability) { const view = await status(session); assertDecision(view, capability); return view; }
  async function mutate(session, work) {
    for (let attempt = 0; attempt < 64; attempt++) {
      const { record } = await recordFor(session);
      if (!record) fail("PLAN_ADMISSION_REQUIRED", 409);
      const next = structuredClone(record.state); const result = await work(next);
      if (await store.compareAndSwap(next.accountId, record.revision, next)) return result;
    }
    fail("PLAN_CONCURRENT_UPDATE", 409);
  }
  async function recordNodeEvidence(session, evidence) {
    return mutate(session, state => { state.nodeEvidence = { ...structuredClone(evidence), eligibilityVerified: verifiedNodeOwnership(evidence, state.owner, at()).minimum !== null }; return decision(state); });
  }
  async function refreshEvidence(session) {
    await authorize(session, "evidence.refresh");
    if (typeof readNodeEvidence !== "function") return { ...(await status(session)), evidenceRefresh: "provider_contract_unverified" };
    const evidence = await readNodeEvidence(session);
    return recordNodeEvidence(session, evidence);
  }
  async function recordRewardEvidence(session, evidence) {
    return mutate(session, state => {
      if (pricePreview(evidence, state.owner, at()).state !== "preview") fail("REWARD_EVIDENCE_REQUIRED", 409);
      const previous = state.rewardSnapshots[evidence.period];
      if (previous && JSON.stringify(previous) !== JSON.stringify(evidence)) fail("REWARD_SNAPSHOT_IMMUTABLE");
      state.rewardSnapshots[evidence.period] = structuredClone(evidence);
      if (!state.latestRewardPeriod || evidence.period > state.latestRewardPeriod) state.latestRewardPeriod = evidence.period;
      return pricePreview(evidence, state.owner, at());
    });
  }
  async function checkoutPreview(session, { consent } = {}) {
    if (!testMode) fail("LIVE_BILLING_DISABLED", 503);
    if (consent !== true) fail("PLAN_OPT_IN_REQUIRED", 400);
    return mutate(session, state => {
      const view = decision(state);
      if (view.paid) fail("PLAN_ALREADY_PAID");
      if (view.price.state !== "preview") fail("REWARD_EVIDENCE_REQUIRED");
      if (!state.intent || state.intent.canceled) {
        state.intent = { id: `test_intent_${randomUUID()}`, consentAt: new Date(at()).toISOString(), price: view.price, canceled: false };
        state.subscription = null;
      }
      const meter = prepareMonthlyMeter(state, view.price, at());
      return { ...view.price, amountCents: meter.amountCents, intentId: state.intent.id, meterId: meter.id, servicePeriod: meter.servicePeriod, planId: PLAN_POLICY.id, priceId: "price_nodehub_test", state: "test_checkout_preview", chargeCreated: false };
    });
  }
  async function cancel(session) {
    if (!testMode) fail("LIVE_BILLING_DISABLED", 503);
    return mutate(session, state => {
      if (state.intent) state.intent.canceled = true;
      if (state.subscription) state.subscription.cancelRequested = true;
      return decision(state);
    });
  }
  async function recurringMeterPreview(session) {
    if (!testMode) fail("LIVE_BILLING_DISABLED", 503);
    return mutate(session, state => prepareMonthlyMeter(state, decision(state).price, at()));
  }
  async function reconcileTestPayment(event) {
    if (!testMode || event?.livemode !== false) fail("LIVE_BILLING_DISABLED", 503);
    validateInvoiceWakeup(event);
    if (!readTestBillingSnapshot) fail("TEST_BILLING_RECONCILER_NOT_CONFIGURED", 503);
    const record = await store.read(event.accountId); if (!record) fail("PLAN_ADMISSION_REQUIRED");
    const session = { tenantId: event.accountId, organizationId: record.state.organizationId, subjectId: record.state.owner.subjectId, walletAddress: record.state.owner.walletAddress };
    return mutate(session, async state => {
      const digest = JSON.stringify(event);
      if (Object.hasOwn(state.events, event.eventId)) { if (state.events[event.eventId] !== digest) fail("BILLING_EVENT_CONFLICT"); return { state: "duplicate", eventId: event.eventId }; }
      if (Object.keys(state.events).length >= 10000) fail("BILLING_EVENT_CAPACITY", 503);
      if (!state.intent || state.intent.id !== event.intentId || (state.intent.canceled && !state.subscription)) fail("PLAN_OPT_IN_REQUIRED");
      // An invoice arriving first cannot grant access. Retry the wake-up after
      // the subscription binding exists; do not invent a customer binding.
      if (!state.subscription) return { state: "awaiting_subscription", eventId: event.eventId };
      if (state.subscription.terminated) fail("SUBSCRIPTION_CANCELED");
      const snapshot = await readTestBillingSnapshot({ accountId: state.accountId, invoiceId: event.invoiceId, customerId: state.subscription.customerId, subscriptionId: state.subscription.subscriptionId });
      const verified = verifyCurrentTestBilling(snapshot, state, event, at());
      if (!verified.current) { rememberEvent(state, event.eventId, digest); return { state: "ignored", eventId: event.eventId, reason: "superseded_invoice" }; }
      if (state.intent.canceled && verified.paid && (!state.billing.settled || Date.parse(verified.receipt.paidThrough) > Date.parse(state.billing.settled.paidThrough))) fail("PLAN_CANCELED_RENEWAL");
      const previous = state.billing.receipts[event.invoiceId];
      if (previous && (previous.meterId !== verified.receipt.meterId || previous.amountCents !== verified.receipt.amountCents || previous.currency !== verified.receipt.currency || previous.servicePeriod !== verified.receipt.servicePeriod || (previous.paidThrough && verified.paid && previous.paidThrough !== verified.receipt.paidThrough))) fail("PLAN_RECEIPT_IMMUTABLE");
      rememberEvent(state, event.eventId, digest);
      // A paid invoice's settlement identity is immutable. Fresh unpaid truth
      // still revokes access below, but cannot erase the recorded deadline and
      // let a later wake-up reuse that invoice for an extension.
      state.billing.receipts[event.invoiceId] = previous?.paidThrough ? previous : verified.receipt;
      state.billing.paymentBlocked = !verified.paid;
      state.subscription.status = verified.subscriptionStatus;
      if (verified.subscriptionStatus === "canceled") { state.subscription.terminated = true; state.intent.canceled = true; }
      if (verified.paid) {
        const old = state.billing.settled;
        // A reconciliation read of an old invoice never extends an expired
        // period or replaces a later confirmed receipt with an earlier one.
        if (!old || old.intentId !== state.intent.id || Date.parse(verified.receipt.paidThrough) >= Date.parse(old.paidThrough)) state.billing.settled = { ...verified.receipt, intentId: state.intent.id };
      }
      return { state: "reconciled", eventId: event.eventId, invoiceId: event.invoiceId, paymentStatus: verified.paid ? "paid" : "unpaid", testOnly: true, chargeCreated: false };
    });
  }
  async function applyTestEvent(event) {
    if (!testMode || event?.livemode !== false) fail("LIVE_BILLING_DISABLED", 503);
    if (event.planId !== PLAN_POLICY.id || event.priceId !== "price_nodehub_test" || typeof event.eventId !== "string" || !/^[A-Za-z0-9_.:-]{1,255}$/.test(event.eventId) || !Number.isSafeInteger(event.created) || event.created < 0 || !["active", "past_due", "unpaid", "canceled", "incomplete", "paused"].includes(event.status)) fail("PLAN_BILLING_EVENT_INVALID", 400);
    const record = await store.read(event.accountId); if (!record) fail("PLAN_ADMISSION_REQUIRED");
    const session = { tenantId: event.accountId, organizationId: record.state.organizationId, subjectId: record.state.owner.subjectId, walletAddress: record.state.owner.walletAddress };
    return mutate(session, state => {
      const digest = JSON.stringify(event);
      if (Object.hasOwn(state.events, event.eventId)) { if (state.events[event.eventId] !== digest) fail("BILLING_EVENT_CONFLICT"); return { state: "duplicate", eventId: event.eventId }; }
      if (Object.keys(state.events).length >= 10000) fail("BILLING_EVENT_CAPACITY", 503);
      if (!state.intent || state.intent.id !== event.intentId || (!state.subscription && state.intent.canceled)) fail("PLAN_OPT_IN_REQUIRED");
      const meter = event.meterId ? Object.values(state.billing?.meters ?? {}).find(row => row.id === event.meterId && row.intentId === state.intent.id) : null;
      if (event.meterId && !meter) fail("PLAN_METER_BINDING_MISMATCH");
      if (event.amountCents !== (meter?.amountCents ?? state.intent.price.amountCents) || event.currency !== "usd" || event.interval !== "month") fail("PLAN_PRICE_INVALID", 400);
      if (!event.customerId || !event.subscriptionId || (state.subscription && (state.subscription.customerId !== event.customerId || state.subscription.subscriptionId !== event.subscriptionId))) fail("SUBSCRIPTION_BINDING_MISMATCH");
      // Equal timestamps are ambiguous: require reconciliation, never choose by delivery order.
      if (state.subscription && event.created < state.subscription.eventCreated) { rememberEvent(state, event.eventId, digest); return { state: "ignored", reason: "older_event" }; }
      if ((state.subscription?.terminated === true || state.subscription?.status === "canceled") && event.status !== "canceled") fail("SUBSCRIPTION_CANCELED");
      if (state.subscription && event.created === state.subscription.eventCreated) {
        rememberEvent(state, event.eventId, digest); state.subscription.status = "paused";
        if (event.status === "canceled") { state.intent.canceled = true; state.subscription.terminated = true; }
        return { state: "reconciliation_required", reason: "ambiguous_event_order" };
      }
      if (event.status === "active" && (!Number.isFinite(Date.parse(event.paidThrough)) || Date.parse(event.paidThrough) <= at())) fail("PAID_THROUGH_REQUIRED");
      rememberEvent(state, event.eventId, digest);
      if (event.status === "canceled") state.intent.canceled = true;
      const cancelRequested = state.subscription?.cancelRequested === true || state.intent.canceled === true || event.cancelRequested === true;
      const paidThrough = cancelRequested && state.subscription?.paidThrough && event.status === "active" && Date.parse(event.paidThrough) > Date.parse(state.subscription.paidThrough) ? state.subscription.paidThrough : event.paidThrough ?? null;
      state.subscription = { status: event.status, customerId: event.customerId, subscriptionId: event.subscriptionId, paidThrough, eventCreated: event.created, cancelRequested, terminated: state.subscription?.terminated === true || event.status === "canceled" };
      return { state: "applied", eventId: event.eventId, accountId: state.accountId, planId: PLAN_POLICY.id, subscriptionStatus: state.subscription.status };
    });
  }
  async function runAI(session, quantity, work) {
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 100) fail("AI_QUANTITY_INVALID", 400);
    const { record } = await recordFor(session);
    if (!record) return work(); // Preserved pilot policy; production admission is off.
    await mutate(session, state => {
      const view = decision(state); assertDecision(view, "message.assist");
      const cost = quantity * AI_UNIT_COST_MICROS;
      if (view.ai.usedUnits + quantity > view.ai.limitUnits || view.ai.usedCostMicros + cost > view.ai.limitCostMicros) fail("AI_ALLOWANCE_REACHED", 429);
      state.aiUsage[view.ai.period] = { units: view.ai.usedUnits + quantity, costMicros: view.ai.usedCostMicros + cost };
      return null;
    });
    // Conservatively retain reservations on refusal/error/crash. Never refund
    // unknown spend. Recheck expiry after the durable I/O before starting work.
    await authorize(session, "message.assist");
    return work();
  }
  return Object.freeze({ status, authorize, recordNodeEvidence, refreshEvidence, recordRewardEvidence, checkoutPreview, cancel, recurringMeterPreview, reconcileTestPayment, applyTestEvent, runAI, testMode });
}

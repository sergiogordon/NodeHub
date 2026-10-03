import { randomUUID } from "node:crypto";
import { TenantDirectoryError } from "./tenant-directory.mjs";

// Internal normalized MOCK contract. This is not a claimed Stripe API schema.
// No transport, API credentials, checkout, invoice creation or scheduled charge.
const fail = code => { throw new TenantDirectoryError(code, 409); };
export const PLAN_TEST_INVOICE_EVENTS = Object.freeze(new Set(["invoice.paid", "invoice.payment_failed"]));
export function prepareMonthlyMeter(state, price, now) {
  if (!state.intent || state.intent.canceled || state.subscription?.terminated) fail("PLAN_OPT_IN_REQUIRED");
  if (price.state !== "preview") fail("REWARD_EVIDENCE_REQUIRED");
  state.billing ??= { meters: {}, receipts: {}, settled: null, paymentBlocked: false };
  const servicePeriod = new Date(now).toISOString().slice(0, 7);
  const key = `${state.intent.id}:${servicePeriod}`;
  if (!state.billing.meters[key]) state.billing.meters[key] = {
    id: `test_meter_${randomUUID()}`, accountId: state.accountId, intentId: state.intent.id,
    servicePeriod, rewardPeriod: price.rewardPeriod, snapshotId: price.snapshotId,
    amountCents: price.amountCents, currency: "usd", policyId: "nodehub_paid_v1",
    preparedAt: new Date(now).toISOString(), testOnly: true, chargeCreated: false,
  };
  return structuredClone(state.billing.meters[key]);
}

export function validateInvoiceWakeup(event) {
  if (event?.livemode !== false) fail("LIVE_BILLING_DISABLED");
  if (!PLAN_TEST_INVOICE_EVENTS.has(event.type) || !/^[A-Za-z0-9_.:-]{1,255}$/.test(event.eventId ?? "") || !/^in_[A-Za-z0-9_-]{1,240}$/.test(event.invoiceId ?? "") || event.planId !== "nodehub_paid_v1") fail("PLAN_INVOICE_EVENT_INVALID");
}

export function verifyCurrentTestBilling(snapshot, state, event, now) {
  const meter = Object.values(state.billing?.meters ?? {}).find(row => row.id === event.meterId);
  if (!meter || meter.intentId !== state.intent?.id || event.intentId !== state.intent.id) fail("PLAN_METER_BINDING_MISMATCH");
  const observed = Date.parse(snapshot?.observedAt);
  if (snapshot?.testOnly !== true || typeof snapshot.snapshotId !== "string" || !snapshot.snapshotId || !Number.isFinite(observed) || observed > now || now - observed >= 60000) fail("TEST_BILLING_SNAPSHOT_REQUIRED");
  for (const [field, value] of Object.entries({ accountId: state.accountId, intentId: state.intent.id, meterId: meter.id, invoiceId: event.invoiceId, servicePeriod: meter.servicePeriod, customerId: state.subscription?.customerId, subscriptionId: state.subscription?.subscriptionId })) {
    if (typeof value !== "string" || snapshot[field] !== value) fail("PLAN_INVOICE_BINDING_MISMATCH");
  }
  if (!/^in_[A-Za-z0-9_-]{1,240}$/.test(snapshot.latestInvoiceId ?? "")) fail("TEST_BILLING_SNAPSHOT_REQUIRED");
  if (snapshot.latestInvoiceId !== event.invoiceId) return { current: false };
  if (snapshot.currency !== "usd" || snapshot.amountDueCents !== meter.amountCents || !Number.isSafeInteger(snapshot.amountPaidCents) || snapshot.amountPaidCents < 0 || snapshot.amountPaidCents > meter.amountCents) fail("PLAN_INVOICE_AMOUNT_INVALID");
  if (!["active", "past_due", "unpaid", "canceled", "incomplete", "paused"].includes(snapshot.subscriptionStatus) || !["paid", "open", "void", "uncollectible"].includes(snapshot.invoiceStatus)) fail("PLAN_INVOICE_STATE_INVALID");
  const paid = snapshot.invoiceStatus === "paid" && snapshot.subscriptionStatus === "active" && snapshot.amountPaidCents === meter.amountCents;
  if (snapshot.invoiceStatus === "paid" && snapshot.amountPaidCents !== meter.amountCents) fail("PLAN_INVOICE_AMOUNT_INVALID");
  if (paid && (!Number.isFinite(Date.parse(snapshot.paidThrough)) || Date.parse(snapshot.paidThrough) <= now || snapshot.paidThrough !== state.subscription.paidThrough)) fail("PLAN_INVOICE_PERIOD_INVALID");
  return { current: true, meter, paid, receipt: { invoiceId: event.invoiceId, meterId: meter.id, amountCents: meter.amountCents, currency: "usd", servicePeriod: meter.servicePeriod, snapshotId: snapshot.snapshotId, invoiceStatus: snapshot.invoiceStatus, paidThrough: paid ? snapshot.paidThrough : null }, subscriptionStatus: snapshot.subscriptionStatus };
}

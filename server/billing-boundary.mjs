import { createHash } from "node:crypto";
import { TenantDirectoryError } from "./tenant-directory.mjs";
import { getPlanDefinition } from "./entitlements.mjs";
import { BILLING_MAX_BODY_BYTES } from "./billing-limits.mjs";
import { createMemoryBillingReconciliationLockStore } from "./storage/stripe-checkout-reservation-store.mjs";

export const BILLING_WEBHOOK_ROUTE = "/api/billing/webhook";
export const SUPPORTED_BILLING_EVENTS = Object.freeze(new Set([
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
]));

const EVENT_ID = /^[A-Za-z0-9_.:-]{1,255}$/;
const ACCOUNT_ID = /^acct_[A-Za-z0-9_-]{32,64}$/;
const PLAN_ID = /^[a-z][a-z0-9_-]{1,31}$/;

export class BillingBoundaryError extends Error {
  constructor(code, status = 400) {
    super(code);
    this.name = "BillingBoundaryError";
    this.code = code;
    this.status = status;
  }
}

function requiredString(value, code, pattern = null) {
  if (typeof value !== "string" || !value || (pattern && !pattern.test(value))) throw new BillingBoundaryError(code, 400);
  return value;
}

export function normalizeBillingEvent(event, subscription = event?.data?.object) {
  if (!event || typeof event !== "object" || Array.isArray(event)) throw new BillingBoundaryError("BILLING_EVENT_INVALID", 400);
  const id = requiredString(event.id, "BILLING_EVENT_ID_INVALID", EVENT_ID);
  const type = requiredString(event.type, "BILLING_EVENT_TYPE_INVALID");
  if (!SUPPORTED_BILLING_EVENTS.has(type)) throw new BillingBoundaryError("BILLING_EVENT_TYPE_UNSUPPORTED", 400);
  if (event.livemode !== false) throw new BillingBoundaryError("BILLING_LIVEMODE_MISMATCH", 400);
  const object = subscription;
  if (!object || typeof object !== "object" || Array.isArray(object)) throw new BillingBoundaryError("BILLING_SUBSCRIPTION_INVALID", 400);
  const metadata = object.metadata;
  if (metadata !== undefined && (!metadata || typeof metadata !== "object" || Array.isArray(metadata))) throw new BillingBoundaryError("BILLING_METADATA_REQUIRED", 400);
  const accountId = requiredString(object.accountId ?? metadata?.nodehubAccountId, "BILLING_TENANT_ID_INVALID", ACCOUNT_ID);
  const planId = requiredString(object.planId ?? metadata?.nodehubPlanId, "BILLING_PLAN_INVALID", PLAN_ID);
  if (!getPlanDefinition(planId)) throw new BillingBoundaryError("BILLING_PLAN_UNSUPPORTED", 400);
  const status = type.endsWith("deleted") ? "canceled" : typeof object.status === "string" && object.status ? object.status : "unknown";
  const reportedPeriodEnd = object.currentPeriodEnd ?? object.current_period_end;
  const currentPeriodEnd = reportedPeriodEnd === null || reportedPeriodEnd === undefined
    ? null
    : typeof reportedPeriodEnd === "string" && Number.isFinite(Date.parse(reportedPeriodEnd)) && new Date(reportedPeriodEnd).toISOString() === reportedPeriodEnd
      ? reportedPeriodEnd
      : Number.isSafeInteger(reportedPeriodEnd) && reportedPeriodEnd > 0
        && Number.isFinite(new Date(reportedPeriodEnd * 1000).getTime()) ? new Date(reportedPeriodEnd * 1000).toISOString()
        : (() => { throw new BillingBoundaryError("BILLING_PERIOD_INVALID", 400); })();
  return Object.freeze({
    eventId: id,
    type,
    eventType: type,
    accountId,
    planId,
    status,
    provider: "stripe",
    customerId: typeof object.customerId === "string" ? object.customerId : typeof object.customer === "string" ? object.customer : null,
    subscriptionId: typeof object.subscriptionId === "string" ? object.subscriptionId : typeof object.id === "string" ? object.id : null,
    currentPeriodEnd,
    cancelAtPeriodEnd: object.cancelAtPeriodEnd === true || object.cancel_at_period_end === true,
  });
}

function hashBillingPayload(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function legacyBillingDigest(event) {
  try {
    const normalized = normalizeBillingEvent(event?.livemode === true ? { ...event, livemode: false } : event);
    // origin/main stored this normalized state digest before scheduled-cancel
    // details were introduced. Keep it only as a migration bridge for those rows.
    return hashBillingPayload(JSON.stringify([
      normalized.accountId,
      normalized.provider,
      normalized.status,
      normalized.planId,
      normalized.customerId,
      normalized.subscriptionId,
      normalized.currentPeriodEnd,
    ]));
  } catch {
    return null;
  }
}

export function createBillingWebhookBoundary({ tenantDirectory, verifySignature, reconcileEvent, reconcileLegacyLiveEvent, expectedLivemode = false, legacyLiveCompatibility = false, reconciliationLockStore, refreshBillingState, persistSubscriptionChanges = async () => {}, now = Date.now } = {}) {
  if (!tenantDirectory || typeof tenantDirectory.applySubscriptionEvent !== "function" || typeof tenantDirectory.findBillingEvent !== "function") throw new Error("BILLING_TENANT_DIRECTORY_INVALID");
  reconciliationLockStore ??= createMemoryBillingReconciliationLockStore({ now });
  if (typeof reconciliationLockStore.claim !== "function" || typeof reconciliationLockStore.release !== "function") throw new Error("BILLING_RECONCILIATION_LOCK_STORE_INVALID");
  if (typeof persistSubscriptionChanges !== "function") throw new Error("BILLING_PERSIST_CALLBACK_INVALID");

  async function findPreviousEvent(eventId) {
    const local = tenantDirectory.findBillingEvent(eventId);
    if (local || typeof tenantDirectory.findBillingEventDurable !== "function") return local;
    try { return await tenantDirectory.findBillingEventDurable(eventId); }
    catch { throw new BillingBoundaryError("BILLING_EVENT_LEDGER_UNAVAILABLE", 503); }
  }

  function assertDuplicateMatches(previous, event, legacyLiveEvent, signedPayloadHash, legacyPayloadHash) {
    const normalized = (() => {
      try { return normalizeBillingEvent(legacyLiveEvent ? { ...event, livemode: false } : event); }
      catch { return null; }
    })();
    if ((normalized && previous.accountId !== normalized.accountId)
      || (previous.digest !== signedPayloadHash && previous.digest !== legacyPayloadHash)) {
      throw new TenantDirectoryError("BILLING_EVENT_CONFLICT", 409);
    }
    return { state: "duplicate", eventId: event.id, accountId: previous.accountId };
  }

  async function receive({ rawBody, signature } = {}) {
    if (typeof verifySignature !== "function") throw new BillingBoundaryError("BILLING_SIGNATURE_VERIFIER_NOT_CONFIGURED", 503);
    if (typeof rawBody !== "string" || rawBody.length === 0 || Buffer.byteLength(rawBody) > BILLING_MAX_BODY_BYTES) throw new BillingBoundaryError("BILLING_BODY_INVALID", 400);
    if (typeof signature !== "string" || signature.length === 0) throw new BillingBoundaryError("BILLING_SIGNATURE_REQUIRED", 400);
    let event;
    try { event = await verifySignature(rawBody, signature); }
    catch { throw new BillingBoundaryError("BILLING_SIGNATURE_INVALID", 400); }
    if (!event || typeof event !== "object" || Array.isArray(event)) throw new BillingBoundaryError("BILLING_EVENT_INVALID", 400);
    requiredString(event.id, "BILLING_EVENT_ID_INVALID", EVENT_ID);
    const eventType = requiredString(event.type, "BILLING_EVENT_TYPE_INVALID");
    if (!SUPPORTED_BILLING_EVENTS.has(eventType)) throw new BillingBoundaryError("BILLING_EVENT_TYPE_UNSUPPORTED", 400);
    const legacyLiveEvent = event.livemode === true && legacyLiveCompatibility === true;
    if (event.livemode !== false && !legacyLiveEvent) throw new BillingBoundaryError("BILLING_LIVEMODE_MISMATCH", 400);
    if (expectedLivemode !== false && !legacyLiveEvent) throw new BillingBoundaryError("BILLING_LIVEMODE_NOT_ACCEPTED", 503);
    const signedPayloadHash = hashBillingPayload(rawBody);
    const legacyPayloadHash = legacyBillingDigest(event);
    const previous = await findPreviousEvent(event.id);
    if (previous) return assertDuplicateMatches(previous, event, legacyLiveEvent, signedPayloadHash, legacyPayloadHash);
    const reconcile = legacyLiveEvent ? reconcileLegacyLiveEvent : reconcileEvent;
    if (typeof reconcile !== "function") throw new BillingBoundaryError(legacyLiveEvent ? "BILLING_LIVE_RECONCILIATION_NOT_CONFIGURED" : "BILLING_RECONCILIATION_NOT_CONFIGURED", 503);
    const eventMetadata = event.data?.object?.metadata;
    const lockAccountId = requiredString(event.data?.object?.accountId ?? eventMetadata?.nodehubAccountId, "BILLING_TENANT_ID_INVALID", ACCOUNT_ID);
    try { tenantDirectory.getTenant(lockAccountId); }
    catch (error) {
      if (error instanceof TenantDirectoryError && error.code === "TENANT_NOT_FOUND") throw new TenantDirectoryError("BILLING_TENANT_NOT_FOUND", 404);
      if (error instanceof TenantDirectoryError) throw error;
      throw new BillingBoundaryError("BILLING_TENANT_UNAVAILABLE", 503);
    }
    let acquired;
    try { acquired = await reconciliationLockStore.claim({ accountId: lockAccountId, eventId: event.id, nowSeconds: Math.floor(now() / 1000) }); }
    catch { throw new BillingBoundaryError("BILLING_RECONCILIATION_LOCK_UNAVAILABLE", 503); }
    if (!acquired) {
      const racedEvent = await findPreviousEvent(event.id);
      if (racedEvent) return assertDuplicateMatches(racedEvent, event, legacyLiveEvent, signedPayloadHash, legacyPayloadHash);
      throw new BillingBoundaryError("BILLING_RECONCILIATION_BUSY", 503);
    }
    let retainLock = false;
    try {
      // Flush this isolate's pending writes, then re-read billing state under
      // the shared account lock. D1 isolates can outlive the cache snapshot
      // another isolate used when it committed a subscription event.
      try { await persistSubscriptionChanges(); }
      catch { throw new BillingBoundaryError("BILLING_EVENT_PERSIST_FAILED", 503); }
      if (typeof refreshBillingState === "function") {
        try { await refreshBillingState(lockAccountId); }
        catch { throw new BillingBoundaryError("BILLING_STATE_REFRESH_FAILED", 503); }
      }
      const afterLock = await findPreviousEvent(event.id);
      if (afterLock) {
        return assertDuplicateMatches(afterLock, event, legacyLiveEvent, signedPayloadHash, legacyPayloadHash);
      }
    let subscription;
    try { subscription = await reconcile(event); }
    catch (error) {
      if (error instanceof BillingBoundaryError) throw error;
      throw new BillingBoundaryError("BILLING_SUBSCRIPTION_RECONCILIATION_FAILED", 502);
    }
    // Legacy live deliveries use a separate read-only Stripe GET reconciler,
    // but the same tenant lock, event ledger, atomic subscription write, and
    // durable flush as test-mode deliveries. Never apply a signed snapshot.
    const normalized = normalizeBillingEvent(legacyLiveEvent ? { ...event, livemode: false } : event, subscription);
    if (normalized.accountId !== lockAccountId) throw new BillingBoundaryError("BILLING_TENANT_MISMATCH", 409);
    try {
      const result = tenantDirectory.applySubscriptionEvent({ ...normalized, signedPayloadHash, legacyPayloadHash });
      try { await persistSubscriptionChanges(); }
      catch { retainLock = true; throw new BillingBoundaryError("BILLING_EVENT_PERSIST_FAILED", 503); }
      return result;
    } catch (error) {
      if (error instanceof TenantDirectoryError) throw error;
      if (error instanceof BillingBoundaryError) throw error;
      throw new BillingBoundaryError("BILLING_EVENT_APPLY_FAILED", 500);
    }
    } finally {
      if (!retainLock) {
        try { await reconciliationLockStore.release({ accountId: lockAccountId, eventId: event.id }); }
        catch { /* The bounded durable lease will expire and the event can retry. */ }
      }
    }
  }

  return Object.freeze({ receive });
}

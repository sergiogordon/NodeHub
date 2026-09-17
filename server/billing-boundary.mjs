import { TenantDirectoryError } from "./tenant-directory.mjs";
import { getPlanDefinition } from "./entitlements.mjs";
import { BILLING_MAX_BODY_BYTES } from "./billing-limits.mjs";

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

function subscriptionObject(event) {
  const object = event?.data?.object;
  if (!object || typeof object !== "object" || Array.isArray(object)) throw new BillingBoundaryError("BILLING_EVENT_OBJECT_INVALID", 400);
  return object;
}

export function normalizeBillingEvent(event) {
  if (!event || typeof event !== "object" || Array.isArray(event)) throw new BillingBoundaryError("BILLING_EVENT_INVALID", 400);
  const id = requiredString(event.id, "BILLING_EVENT_ID_INVALID", EVENT_ID);
  const type = requiredString(event.type, "BILLING_EVENT_TYPE_INVALID");
  if (!SUPPORTED_BILLING_EVENTS.has(type)) throw new BillingBoundaryError("BILLING_EVENT_TYPE_UNSUPPORTED", 400);
  const object = subscriptionObject(event);
  const metadata = object.metadata;
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) throw new BillingBoundaryError("BILLING_METADATA_REQUIRED", 400);
  const accountId = requiredString(metadata.nodehubAccountId, "BILLING_TENANT_ID_INVALID", ACCOUNT_ID);
  const planId = requiredString(metadata.nodehubPlanId, "BILLING_PLAN_INVALID", PLAN_ID);
  if (!getPlanDefinition(planId)) throw new BillingBoundaryError("BILLING_PLAN_UNSUPPORTED", 400);
  const status = type.endsWith("deleted") ? "canceled" : typeof object.status === "string" && object.status ? object.status : "unknown";
  const currentPeriodEnd = object.current_period_end === null || object.current_period_end === undefined
    ? null
    : Number.isSafeInteger(object.current_period_end) && object.current_period_end > 0
      && Number.isFinite(new Date(object.current_period_end * 1000).getTime()) ? new Date(object.current_period_end * 1000).toISOString()
      : (() => { throw new BillingBoundaryError("BILLING_PERIOD_INVALID", 400); })();
  return Object.freeze({
    eventId: id,
    type,
    accountId,
    planId,
    status,
    provider: "stripe",
    customerId: typeof object.customer === "string" ? object.customer : null,
    subscriptionId: typeof object.id === "string" ? object.id : null,
    currentPeriodEnd,
  });
}

export function createBillingWebhookBoundary({ tenantDirectory, verifySignature } = {}) {
  if (!tenantDirectory || typeof tenantDirectory.applySubscriptionEvent !== "function") throw new Error("BILLING_TENANT_DIRECTORY_INVALID");

  async function receive({ rawBody, signature } = {}) {
    if (typeof verifySignature !== "function") throw new BillingBoundaryError("BILLING_SIGNATURE_VERIFIER_NOT_CONFIGURED", 503);
    if (typeof rawBody !== "string" || rawBody.length === 0 || Buffer.byteLength(rawBody) > BILLING_MAX_BODY_BYTES) throw new BillingBoundaryError("BILLING_BODY_INVALID", 400);
    if (typeof signature !== "string" || signature.length === 0) throw new BillingBoundaryError("BILLING_SIGNATURE_REQUIRED", 400);
    let event;
    try { event = await verifySignature(rawBody, signature); }
    catch { throw new BillingBoundaryError("BILLING_SIGNATURE_INVALID", 400); }
    const normalized = normalizeBillingEvent(event);
    try {
      return tenantDirectory.applySubscriptionEvent(normalized);
    } catch (error) {
      if (error instanceof TenantDirectoryError) throw error;
      throw new BillingBoundaryError("BILLING_EVENT_APPLY_FAILED", 500);
    }
  }

  return Object.freeze({ receive });
}

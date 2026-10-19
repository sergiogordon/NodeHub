// Plan capabilities are deliberately expressed without relying on Stripe for
// authorization. The monthly AI quota is catalog data for the separately
// reserved AI execution path; it is not charged through the message-assist
// success meter below.
export const DEFAULT_PLAN_ID = "free";

export const PLAN_ALIASES = Object.freeze({ operator: "starter" });

function definePlan({ id, label, recommendedFor, monthlyPrice, monthlyAiRuns, monthlyMessageAssist, maxMembers, requiresActiveSubscription }) {
  return Object.freeze({
    id,
    label,
    recommendedFor,
    monthlyPrice: monthlyPrice ? Object.freeze({ ...monthlyPrice }) : null,
    requiresActiveSubscription,
    capabilities: Object.freeze(["account.read", "message.assist"]),
    limits: Object.freeze({ monthlyAiRuns, monthlyMessageAssist, maxMembers }),
  });
}

const MONTHLY_USD = amount => ({ currency: "USD", unitAmount: amount, interval: "month" });

export const PLAN_DEFINITIONS = Object.freeze({
  free: definePlan({
    id: "free",
    label: "Free",
    recommendedFor: "1–2 nodes",
    monthlyPrice: MONTHLY_USD(0),
    monthlyAiRuns: 10,
    // This existing upstream message-assist allowance is independent of the
    // new monthly AI-run quota. Keep Free reads available without inventing a
    // second cap for that separate feature.
    monthlyMessageAssist: null,
    maxMembers: 1,
    requiresActiveSubscription: false,
  }),
  trial: definePlan({
    id: "trial",
    label: "Trial",
    recommendedFor: null,
    monthlyPrice: null,
    monthlyAiRuns: 100,
    monthlyMessageAssist: 100,
    maxMembers: 1,
    requiresActiveSubscription: true,
  }),
  starter: definePlan({
    id: "starter",
    label: "Starter",
    recommendedFor: "3–7 nodes",
    monthlyPrice: MONTHLY_USD(900),
    monthlyAiRuns: 50,
    monthlyMessageAssist: 5_000,
    maxMembers: 3,
    requiresActiveSubscription: true,
  }),
  pro: definePlan({
    id: "pro",
    label: "Pro",
    recommendedFor: "8+ nodes or a larger ULO",
    monthlyPrice: MONTHLY_USD(1_900),
    monthlyAiRuns: 125,
    monthlyMessageAssist: 25_000,
    maxMembers: 10,
    requiresActiveSubscription: true,
  }),
  pilot: definePlan({
    id: "pilot",
    label: "Owner pilot",
    recommendedFor: null,
    monthlyPrice: null,
    monthlyAiRuns: null,
    monthlyMessageAssist: null,
    maxMembers: 1,
    // Existing owner-pilot AI reservations remain the controlling budget.
    requiresActiveSubscription: false,
  }),
});

export function canonicalPlanId(planId) {
  return typeof planId === "string" && Object.hasOwn(PLAN_ALIASES, planId)
    ? PLAN_ALIASES[planId]
    : planId;
}

export function getPlanDefinition(planId) {
  const canonicalId = canonicalPlanId(planId);
  return Object.hasOwn(PLAN_DEFINITIONS, canonicalId) ? PLAN_DEFINITIONS[canonicalId] : null;
}

export function requiresActiveSubscription(planId) {
  return getPlanDefinition(planId)?.requiresActiveSubscription ?? true;
}

export function hasActiveSubscription(status) {
  return status === "active" || status === "trialing";
}

export function effectivePlanId(planId, subscriptionStatus) {
  const plan = getPlanDefinition(planId);
  if (!plan) return planId;
  // The pre-Stripe catalog persisted `trial`, `operator`, and `pro` directly
  // on accounts without a subscription row. Preserve those legacy grants
  // until Stripe has actually reported a subscription state for the account.
  if (subscriptionStatus === undefined || subscriptionStatus === null || subscriptionStatus === "not_configured") return plan.id;
  if (plan.requiresActiveSubscription && !hasActiveSubscription(subscriptionStatus)) return DEFAULT_PLAN_ID;
  return plan.id;
}

export function planIdForSubscriptionStatus(planId, subscriptionStatus, existingPlanId = null) {
  if (subscriptionStatus === undefined || subscriptionStatus === null || subscriptionStatus === "not_configured") return planId;
  if (requiresActiveSubscription(planId) && !hasActiveSubscription(subscriptionStatus)) return DEFAULT_PLAN_ID;
  if (existingPlanId === "operator" && canonicalPlanId(planId) === "starter") return existingPlanId;
  return planId;
}

export function tenantRequiresActiveSubscription(planId, subscriptionStatus) {
  if (subscriptionStatus === undefined || subscriptionStatus === null || subscriptionStatus === "not_configured") return false;
  const effectivePlan = getPlanDefinition(effectivePlanId(planId, subscriptionStatus));
  return effectivePlan?.requiresActiveSubscription ?? true;
}

export function usagePeriod(now = Date.now()) {
  const timestamp = typeof now === "function" ? now() : now;
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) throw new Error("USAGE_TIME_INVALID");
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

function currentUsage(tenant, now) {
  const period = usagePeriod(now);
  if (tenant?.usage?.period !== period) return { period, monthlyMessageAssist: 0 };
  return {
    period,
    monthlyMessageAssist: Number.isSafeInteger(tenant.usage.monthlyMessageAssist)
      ? tenant.usage.monthlyMessageAssist
      : 0,
  };
}

export function checkEntitlement(tenant, capability, { quantity = 1, now = Date.now() } = {}) {
  const plan = getPlanDefinition(tenant?.plan);
  if (!plan) return { allowed: false, code: "PLAN_NOT_CONFIGURED", planId: tenant?.plan ?? null };
  if (!Number.isSafeInteger(quantity) || quantity < 1) return { allowed: false, code: "ENTITLEMENT_QUANTITY_INVALID", planId: plan.id };
  if (!plan.capabilities.includes(capability)) return { allowed: false, code: "PLAN_ENTITLEMENT_REQUIRED", planId: plan.id, capability };

  if (capability === "message.assist") {
    const limit = plan.limits.monthlyMessageAssist;
    const usage = currentUsage(tenant, now);
    if (limit !== null && usage.monthlyMessageAssist + quantity > limit) {
      return { allowed: false, code: "PLAN_USAGE_LIMIT_REACHED", planId: plan.id, capability, limit, used: usage.monthlyMessageAssist, requested: quantity, period: usage.period };
    }
    return { allowed: true, planId: plan.id, capability, limit, used: usage.monthlyMessageAssist, requested: quantity, period: usage.period };
  }

  if (capability === "account.read") {
    return { allowed: true, planId: plan.id, capability, requested: quantity };
  }

  // Capabilities listed on a plan but not implemented here must not fall through
  // to a silent allow. New capabilities need an explicit branch above.
  return { allowed: false, code: "PLAN_ENTITLEMENT_UNIMPLEMENTED", planId: plan.id, capability };
}

export function publicEntitlements(tenant, now = Date.now()) {
  const plan = getPlanDefinition(effectivePlanId(tenant?.plan, tenant?.subscription?.status));
  const usage = currentUsage(tenant, now);
  return {
    planId: plan?.id ?? null,
    planLabel: plan?.label ?? null,
    recommendedFor: plan?.recommendedFor ?? null,
    monthlyPrice: plan?.monthlyPrice ?? null,
    requiresActiveSubscription: tenantRequiresActiveSubscription(tenant?.plan, tenant?.subscription?.status),
    capabilities: plan ? [...plan.capabilities] : [],
    usage: { period: usage.period, monthlyMessageAssist: usage.monthlyMessageAssist },
    limits: plan ? { ...plan.limits } : { monthlyAiRuns: 0, monthlyMessageAssist: 0, maxMembers: 0 },
  };
}

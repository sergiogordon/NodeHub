// Plan capabilities are deliberately expressed without prices. Pricing and
// checkout are commercial decisions that belong behind the billing boundary.
// These limits are enforcement contracts, not a promise that every upstream
// Unetwork operation is available to NodeHub.
export const DEFAULT_PLAN_ID = "pilot";

export const PLAN_DEFINITIONS = Object.freeze({
  pilot: Object.freeze({
    id: "pilot",
    label: "Owner pilot",
    capabilities: Object.freeze(["account.read", "message.assist"]),
    limits: Object.freeze({ monthlyMessageAssist: null, maxMembers: 1 }),
  }),
  trial: Object.freeze({
    id: "trial",
    label: "Trial",
    capabilities: Object.freeze(["account.read", "message.assist"]),
    limits: Object.freeze({ monthlyMessageAssist: 100, maxMembers: 1 }),
  }),
  operator: Object.freeze({
    id: "operator",
    label: "Operator",
    capabilities: Object.freeze(["account.read", "message.assist"]),
    limits: Object.freeze({ monthlyMessageAssist: 5_000, maxMembers: 3 }),
  }),
  pro: Object.freeze({
    id: "pro",
    label: "Pro",
    capabilities: Object.freeze(["account.read", "message.assist"]),
    limits: Object.freeze({ monthlyMessageAssist: 25_000, maxMembers: 10 }),
  }),
});

export function getPlanDefinition(planId) {
  return Object.hasOwn(PLAN_DEFINITIONS, planId) ? PLAN_DEFINITIONS[planId] : null;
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
  const plan = getPlanDefinition(tenant?.plan);
  const usage = currentUsage(tenant, now);
  return {
    planId: plan?.id ?? null,
    planLabel: plan?.label ?? null,
    capabilities: plan ? [...plan.capabilities] : [],
    usage: { period: usage.period, monthlyMessageAssist: usage.monthlyMessageAssist },
    limits: plan ? { ...plan.limits } : { monthlyMessageAssist: 0, maxMembers: 0 },
  };
}

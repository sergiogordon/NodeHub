import assert from "node:assert/strict";
import test from "node:test";
import { canonicalPlanId, checkEntitlement, DEFAULT_PLAN_ID, effectivePlanId, getPlanDefinition, planIdForSubscriptionStatus, publicEntitlements, requiresActiveSubscription, tenantRequiresActiveSubscription } from "./entitlements.mjs";

test("the catalog exposes the approved Free, Starter, and Pro allowances", () => {
  assert.equal(DEFAULT_PLAN_ID, "free");
  assert.deepEqual(["free", "starter", "pro"].map(id => {
    const plan = getPlanDefinition(id);
    return { id: plan.id, label: plan.label, recommendedFor: plan.recommendedFor, monthlyPrice: plan.monthlyPrice, monthlyAiRuns: plan.limits.monthlyAiRuns };
  }), [
    { id: "free", label: "Free", recommendedFor: "1–2 nodes", monthlyPrice: { currency: "USD", unitAmount: 0, interval: "month" }, monthlyAiRuns: 10 },
    { id: "starter", label: "Starter", recommendedFor: "3–7 nodes", monthlyPrice: { currency: "USD", unitAmount: 900, interval: "month" }, monthlyAiRuns: 50 },
    { id: "pro", label: "Pro", recommendedFor: "8+ nodes or a larger ULO", monthlyPrice: { currency: "USD", unitAmount: 1_900, interval: "month" }, monthlyAiRuns: 125 },
  ]);
});

test("legacy operator records resolve to Starter without changing their stored identity", () => {
  const legacyPlan = { plan: "operator", usage: { period: "2026-09", monthlyMessageAssist: 2 } };
  assert.equal(canonicalPlanId(legacyPlan.plan), "starter");
  assert.equal(getPlanDefinition(legacyPlan.plan), getPlanDefinition("starter"));
  assert.equal(legacyPlan.plan, "operator");
  assert.deepEqual(publicEntitlements(legacyPlan, Date.parse("2026-09-15T00:00:00.000Z")), {
    planId: "starter",
    planLabel: "Starter",
    recommendedFor: "3–7 nodes",
    monthlyPrice: { currency: "USD", unitAmount: 900, interval: "month" },
    requiresActiveSubscription: false,
    capabilities: ["account.read", "message.assist"],
    usage: { period: "2026-09", monthlyMessageAssist: 2 },
    limits: { monthlyAiRuns: 50, monthlyMessageAssist: 5_000, maxMembers: 3 },
  });
});

test("free and owner-pilot accounts do not require a paid subscription while legacy trial still does", () => {
  assert.equal(requiresActiveSubscription("free"), false);
  assert.equal(requiresActiveSubscription("pilot"), false);
  assert.equal(requiresActiveSubscription("trial"), true);
  assert.equal(requiresActiveSubscription("operator"), true);
  assert.equal(getPlanDefinition("pilot").limits.monthlyAiRuns, null);
  assert.equal(getPlanDefinition("trial").limits.monthlyAiRuns, 100);
});

test("missing Stripe state preserves historical plan grants while failed subscriptions resolve to Free", () => {
  assert.equal(effectivePlanId("operator", "active"), "starter");
  assert.equal(effectivePlanId("starter", "trialing"), "starter");
  assert.equal(effectivePlanId("operator", undefined), "starter");
  assert.equal(effectivePlanId("operator", "not_configured"), "starter");
  assert.equal(tenantRequiresActiveSubscription("operator", "not_configured"), false);
  assert.equal(planIdForSubscriptionStatus("operator", "not_configured"), "operator");
  for (const legacyPlan of ["trial", "pro", "operator"]) {
    assert.equal(effectivePlanId(legacyPlan, null), canonicalPlanId(legacyPlan), `${legacyPlan} with no subscription row`);
    assert.equal(effectivePlanId(legacyPlan, "not_configured"), canonicalPlanId(legacyPlan), `${legacyPlan} with no Stripe configuration`);
    assert.equal(planIdForSubscriptionStatus(legacyPlan, "not_configured"), legacyPlan, `${legacyPlan} keeps its stored identity`);
    assert.equal(tenantRequiresActiveSubscription(legacyPlan, "not_configured"), false, `${legacyPlan} remains grandfathered`);
  }
  assert.equal(effectivePlanId("starter", "not_configured"), "starter", "new plan identity is preserved if Stripe state has not been reconciled");
  for (const status of ["canceled", "unpaid", "past_due", "incomplete", "incomplete_expired", "paused", "unknown"]) {
    assert.equal(effectivePlanId("operator", status), "free", status);
    assert.equal(planIdForSubscriptionStatus("operator", status), "free", status);
  }
  assert.equal(planIdForSubscriptionStatus("operator", "active"), "operator", "active legacy IDs remain persisted as operator");
  assert.equal(planIdForSubscriptionStatus("starter", "active", "operator"), "operator", "reconciliation does not rewrite an existing operator ID");
  assert.equal(effectivePlanId("pilot", "not_configured"), "pilot", "grandfathered pilot does not depend on the new default");
  assert.equal(effectivePlanId("free", "not_configured"), "free");
});

test("public entitlements present a non-active legacy paid plan as Free", () => {
  const entitlements = publicEntitlements({
    plan: "operator",
    subscription: { status: "past_due" },
    usage: { period: "2026-09", monthlyMessageAssist: 0 },
  }, Date.parse("2026-09-15T00:00:00.000Z"));
  assert.equal(entitlements.planId, "free");
  assert.equal(entitlements.planLabel, "Free");
  assert.equal(entitlements.limits.monthlyAiRuns, 10);
  assert.equal(entitlements.requiresActiveSubscription, false);
});

test("account.read and message.assist are explicitly allowed", () => {
  const tenant = { plan: "pilot", usage: { period: "2026-09", monthlyMessageAssist: 0 } };
  assert.equal(checkEntitlement(tenant, "account.read").allowed, true);
  assert.equal(checkEntitlement(tenant, "message.assist").allowed, true);
});

test("capabilities absent from the plan are denied", () => {
  const tenant = { plan: "pilot", usage: { period: "2026-09", monthlyMessageAssist: 0 } };
  const decision = checkEntitlement(tenant, "future.feature");
  assert.equal(decision.allowed, false);
  assert.equal(decision.code, "PLAN_ENTITLEMENT_REQUIRED");
  assert.equal(decision.capability, "future.feature");
});

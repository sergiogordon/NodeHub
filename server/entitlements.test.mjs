import assert from "node:assert/strict";
import test from "node:test";
import { checkEntitlement } from "./entitlements.mjs";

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

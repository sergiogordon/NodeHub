import test from "node:test";
import assert from "node:assert/strict";
import { createRewardEmailTransport } from "./reward-email.mjs";

test("reward email readiness cannot claim a sender or receipt capability", () => {
  const transport = createRewardEmailTransport();
  assert.deepEqual(transport.readiness, {
    mode: "manual_only", deliveryAvailable: false, provider: null,
    senderVerified: false, receiptTrackingAvailable: false,
  });
  assert.ok(Object.isFrozen(transport));
  assert.ok(Object.isFrozen(transport.readiness));
});

test("supplied flags, identities and a provider callback cannot activate delivery", async () => {
  let calls = 0;
  const transport = createRewardEmailTransport({
    enabled: true, senderVerified: true, accountEmailVerified: true,
    provider: { send: async () => { calls++; return { state: "sent" }; } },
  });
  for (const tenantId of ["tenant-one", "tenant-two", undefined]) {
    await assert.rejects(transport.send({ tenantId, recipient: "fixture@example.test", draftId: "draft-fixture", idempotencyKey: "same-key" }), { code: "REWARD_EMAIL_DELIVERY_UNAVAILABLE", status: 409 });
  }
  assert.equal(calls, 0);
  assert.equal(transport.readiness.deliveryAvailable, false);
});

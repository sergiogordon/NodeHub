import assert from "node:assert/strict";
import test from "node:test";
import { runGrokBroadcastThenInventory } from "./bff.mjs";

test("a broadcast claim error still refreshes License Pass inventory", async () => {
  let inventoryCalls = 0;
  let earlyCalls = 0;
  const result = await runGrokBroadcastThenInventory({
    grokBroadcastAutomation: {
      dispatchScheduledWork: async () => {
        throw Object.assign(new Error("claim failed"), { code: "GROK_BROADCAST_CLAIM_FAILED" });
      },
    },
    licensePass: {
      scheduledWalletInventoryRefresh: async () => {
        inventoryCalls += 1;
        return { refreshed: true };
      },
    },
    earlyMatch: {
      scheduledRefresh: async () => {
        earlyCalls += 1;
        return { refreshed: true };
      },
    },
    scheduledTime: 1_700_000_000_000,
  });
  assert.equal(inventoryCalls, 1);
  assert.equal(earlyCalls, 1);
  assert.deepEqual(result.grokBroadcast, { error: "GROK_BROADCAST_CLAIM_FAILED" });
  assert.deepEqual(result.licensePassInventory, { refreshed: true });
  assert.deepEqual(result.earlyMatchInventory, { refreshed: true });
});

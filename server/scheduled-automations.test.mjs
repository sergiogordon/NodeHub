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

test("a failed earlier cron step does not skip inventory pickup (bug: a failing cron step skips ready-lease pickup)", async () => {
  const { runAutomationScheduledSteps } = await import("./bff.mjs");
  let inventoryCalls = 0;
  const result = await runAutomationScheduledSteps({
    walletSessions: { refreshSessionsNearingExpiry: async () => { throw Object.assign(new Error("failed"), { code: "REFRESH_FAILED" }); } },
    rewardAutomation: { dispatchDueWorkFromCron: async () => { throw new Error("failed"); } },
    communityPlanner: { scheduled: async () => { throw new Error("failed"); } },
    licensePass: { scheduledWalletInventoryRefresh: async () => { inventoryCalls++; return { refreshed: 1 }; } },
    scheduledTime: 1,
  });
  assert.equal(inventoryCalls, 1);
  assert.deepEqual(result.licensePassInventory, { refreshed: 1 });
});

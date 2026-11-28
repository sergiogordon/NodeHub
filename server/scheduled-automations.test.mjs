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

test("once the cron's time budget is spent no further step starts, and the skipped steps are logged (bug: runs killed at the 300 s limit before the storage flush)", async t => {
  const { runAutomationScheduledSteps } = await import("./bff.mjs");
  const lines = [];
  t.mock.method(console, "error", line => { lines.push(JSON.parse(line)); });
  let clock = 0;
  const calls = [];
  const slow = (name, ms) => async () => { calls.push(name); clock += ms; return { ran: name }; };
  const result = await runAutomationScheduledSteps({
    walletSessions: { refreshSessionsNearingExpiry: slow("sessionRefresh", 10_000) },
    rewardAutomation: { dispatchDueWorkFromCron: slow("dispatchDueWorkFromCron", 20_000) },
    communityPlanner: { scheduled: slow("communityPlanner", 160_000) },
    uloReplyAutomation: { dispatchScheduledPoll: slow("uloReply", 1) },
    grokBroadcastAutomation: { dispatchScheduledWork: slow("grokBroadcast", 1) },
    licensePass: { scheduledWalletInventoryRefresh: slow("scheduledWalletInventoryRefresh", 1) },
    earlyMatch: { scheduledRefresh: slow("earlyMatch", 1) },
    scheduledTime: 1,
    now: () => clock,
    startedAt: 0,
  });
  assert.deepEqual(calls, ["sessionRefresh", "dispatchDueWorkFromCron", "communityPlanner"]);
  assert.deepEqual(result.skippedSteps, ["uloReply", "grokBroadcast", "scheduledWalletInventoryRefresh", "earlyMatch"]);
  assert.equal(result.grokBroadcast, null);
  assert.equal(result.licensePassInventory, null);
  assert.deepEqual(lines.filter(x => x.event === "automation_cron_steps_skipped"), [{ event: "automation_cron_steps_skipped", reason: "TIME_BUDGET", steps: ["uloReply", "grokBroadcast", "scheduledWalletInventoryRefresh", "earlyMatch"], elapsedMs: 190_000 }]);
});

test("a cron run inside its budget runs every step and logs no skip", async t => {
  const { runAutomationScheduledSteps } = await import("./bff.mjs");
  const lines = [];
  t.mock.method(console, "error", line => { lines.push(JSON.parse(line)); });
  const result = await runAutomationScheduledSteps({
    walletSessions: { refreshSessionsNearingExpiry: async () => ({}) },
    rewardAutomation: { dispatchDueWorkFromCron: async () => ({}) },
    communityPlanner: { scheduled: async () => ({}) },
    licensePass: { scheduledWalletInventoryRefresh: async () => ({ refreshed: 1 }) },
    scheduledTime: 1,
  });
  assert.equal(result.skippedSteps, undefined);
  assert.deepEqual(result.licensePassInventory, { refreshed: 1 });
  assert.equal(lines.filter(x => x.event === "automation_cron_steps_skipped").length, 0);
});

test("the later cron steps rotate with the 15-minute slot, so a slow step cannot starve the same steps every tick", async t => {
  const { runAutomationScheduledSteps, AUTOMATION_CRON_SLOT_MS } = await import("./bff.mjs");
  t.mock.method(console, "error", () => {});
  const order = async scheduledTime => {
    const calls = [];
    const mark = name => async () => { calls.push(name); return {}; };
    await runAutomationScheduledSteps({
      walletSessions: { refreshSessionsNearingExpiry: mark("sessionRefresh") },
      rewardAutomation: { dispatchDueWorkFromCron: mark("dispatchDueWorkFromCron") },
      communityPlanner: { scheduled: mark("communityPlanner") },
      uloReplyAutomation: { dispatchScheduledPoll: mark("uloReply") },
      grokBroadcastAutomation: { dispatchScheduledWork: mark("grokBroadcast") },
      licensePass: { scheduledWalletInventoryRefresh: mark("scheduledWalletInventoryRefresh") },
      earlyMatch: { scheduledRefresh: mark("earlyMatch") },
      scheduledTime,
    });
    return calls;
  };
  assert.deepEqual(await order(0), ["sessionRefresh", "dispatchDueWorkFromCron", "communityPlanner", "uloReply", "grokBroadcast", "scheduledWalletInventoryRefresh", "earlyMatch"]);
  assert.deepEqual(await order(AUTOMATION_CRON_SLOT_MS), ["sessionRefresh", "dispatchDueWorkFromCron", "uloReply", "grokBroadcast", "scheduledWalletInventoryRefresh", "earlyMatch", "communityPlanner"]);
  assert.deepEqual(await order(3 * AUTOMATION_CRON_SLOT_MS), ["sessionRefresh", "dispatchDueWorkFromCron", "scheduledWalletInventoryRefresh", "earlyMatch", "communityPlanner", "uloReply", "grokBroadcast"]);
  const firsts = new Set();
  for (let slot = 0; slot < 5; slot += 1) firsts.add((await order(slot * AUTOMATION_CRON_SLOT_MS))[2]);
  assert.equal(firsts.size, 5);
});

test("ready-lease chains are picked up on every tick even once the budget is spent (bug: handed-off chains waited behind slow cron steps)", async t => {
  const { runAutomationScheduledSteps } = await import("./bff.mjs");
  t.mock.method(console, "error", () => {});
  let pickups = 0;
  let inventory = 0;
  const result = await runAutomationScheduledSteps({
    walletSessions: { refreshSessionsNearingExpiry: async () => ({}) },
    rewardAutomation: { dispatchDueWorkFromCron: async () => ({}) },
    communityPlanner: { scheduled: async () => ({}) },
    licensePass: {
      signalReadyLeaseChains: async () => { pickups += 1; return { signalled: 2, skipped: false }; },
      scheduledWalletInventoryRefresh: async () => { inventory += 1; return {}; },
    },
    scheduledTime: 1,
    now: () => 500_000,
    startedAt: 0,
  });
  assert.equal(pickups, 1);
  assert.equal(inventory, 0);
  assert.deepEqual(result.readyLeasePickup, { signalled: 2, skipped: false });
  assert.ok(result.skippedSteps.includes("scheduledWalletInventoryRefresh"));
});

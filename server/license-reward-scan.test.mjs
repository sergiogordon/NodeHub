import assert from "node:assert/strict";
import { test } from "node:test";
import { shouldAutoStartLicenseRewardScan } from "../src/lib/license-reward-scan.ts";

const ready = {
  owner: "0xaccount",
  coverage: { state: "complete", detailsComplete: true },
  phase: "ready",
};

test("license reward scan waits for a complete, detailed, signed-in inventory", () => {
  assert.equal(shouldAutoStartLicenseRewardScan(ready), true);
  for (const update of [
    { owner: null },
    { owner: "anonymous" },
    { owner: "signed-out" },
    { coverage: { state: "building", detailsComplete: true } },
    { coverage: { state: "complete", detailsComplete: false } },
    { phase: "building" },
    { partial: true },
    { refreshing: true },
    { scanLoading: true },
  ]) {
    assert.equal(shouldAutoStartLicenseRewardScan({ ...ready, ...update }), false, JSON.stringify(update));
  }
});

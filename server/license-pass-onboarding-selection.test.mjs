import assert from "node:assert/strict";
import { test } from "node:test";
import { preferredWalletDispenserPass } from "../src/lib/license-pass-selection.ts";

test("a newer wallet dispenser is preferred over an older manual pass", () => {
  const older = { widgetId: "lpw_older_manual_pass", scalableMode: false, createdAt: "2026-10-13T02:18:22.112Z" };
  const dispenser = { widgetId: "lpw_99365eabf1d10a54bb5eabb0357fee86", scalableMode: true, createdAt: "2026-10-17T15:17:05.088Z" };
  assert.equal(preferredWalletDispenserPass([older, dispenser])?.widgetId, dispenser.widgetId);
  assert.equal(preferredWalletDispenserPass([dispenser, older])?.widgetId, dispenser.widgetId);
  assert.equal(preferredWalletDispenserPass([older]), null);
  assert.equal(preferredWalletDispenserPass([]), null);
  assert.equal(preferredWalletDispenserPass(null), null);
});

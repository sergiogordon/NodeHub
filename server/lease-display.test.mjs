import assert from "node:assert/strict";
import { test } from "node:test";
import { formatLeaseRemaining } from "../src/lib/lease-display.ts";

const now = new Date("2026-09-13T00:00:00.000Z");

test("lease remaining display is derived, bounded, and rounded to two decimals", () => {
  assert.equal(formatLeaseRemaining("2026-09-14T12:00:00.000Z", now), "1.50 days");
  assert.equal(formatLeaseRemaining("2026-09-12T23:59:59.000Z", now), "Ended");
  for (const value of [null, undefined, "not-a-date"]) assert.equal(formatLeaseRemaining(value, now), "—");
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { formatRatioPercent, formatUptime, formatUptimeCompliance } from "../src/lib/uptime-format.ts";

test("uptime fractions retain zero and never infer percent units", () => {
  assert.equal(formatUptime(0), "0.00%");
  assert.equal(formatUptime(1), "100.00%");
  assert.equal(formatUptime(0.975), "97.50%");
  for (const value of [null, undefined, NaN, Infinity, -0.1, 97.5]) assert.equal(formatUptime(value), "—");
});

test("ratio percentages use the same two-decimal unavailable-safe display", () => {
  assert.equal(formatRatioPercent(0.3333), "33.33%");
  assert.equal(formatRatioPercent(1), "100.00%");
  for (const value of [null, undefined, NaN, Infinity, -0.01, 1.01]) assert.equal(formatRatioPercent(value), "—");
});

test("uptime compliance distinguishes reported, missing, and threshold states", () => {
  assert.equal(formatUptimeCompliance(0.975, 60), "Meets 60.00% minimum");
  assert.equal(formatUptimeCompliance(0.25, 60), "Below 60.00% minimum");
  assert.equal(formatUptimeCompliance(null, 60), "Not reported");
  assert.equal(formatUptimeCompliance(0.975, null), "Requirement not reported");
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { formatUptime } from "../src/lib/uptime-format.ts";

test("uptime fractions retain zero and never infer percent units", () => {
  assert.equal(formatUptime(0), "0.00%");
  assert.equal(formatUptime(1), "100.00%");
  assert.equal(formatUptime(0.975), "97.50%");
  for (const value of [null, undefined, NaN, Infinity, -0.1, 97.5]) assert.equal(formatUptime(value), "—");
});

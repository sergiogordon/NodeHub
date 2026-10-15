import assert from "node:assert/strict";
import test from "node:test";
import { d1MultiRowChunkSize, D1_MAX_BOUND_PARAMS } from "./d1-bound-params.mjs";

test("d1MultiRowChunkSize respects the 100-parameter ceiling", () => {
  assert.equal(d1MultiRowChunkSize(5), 20);
  assert.equal(d1MultiRowChunkSize(3), 33);
  assert.equal(d1MultiRowChunkSize(15), 6);
  assert.equal(d1MultiRowChunkSize(5) * 5, D1_MAX_BOUND_PARAMS);
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { scanClientArtifacts } from "./client-artifact-audit.mjs";

describe("client artifact boundary", () => {
  it("keeps browser credential primitives and direct upstream calls out of source and dist", () => {
    assert.deepEqual(scanClientArtifacts(), []);
  });
});

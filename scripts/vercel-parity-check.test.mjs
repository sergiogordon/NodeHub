import assert from "node:assert/strict";
import { test } from "node:test";
import { diffResponses, findHashedAsset } from "./vercel-parity-check.mjs";

const res = (status, headers) => ({ status, headers: new Headers(headers), text: "" });

test("finds the hashed entry asset", () => {
  assert.equal(findHashedAsset('<script type="module" src="/assets/index-abc123.js"></script>'), "/assets/index-abc123.js");
  assert.equal(findHashedAsset("<html></html>"), null);
});

test("reports status and header differences only", () => {
  assert.deepEqual(diffResponses("/", res(200, { "cache-control": "no-store" }), res(200, { "cache-control": "no-store" })), []);
  const rows = diffResponses("/x", res(404, { "x-frame-options": "DENY" }), res(200, {}));
  assert.deepEqual(rows.map((r) => r.field), ["status", "x-frame-options"]);
});

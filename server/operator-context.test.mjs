import assert from "node:assert/strict";
import { test } from "node:test";
import { buildOperatorHash, DEFAULT_OPERATOR_CONTEXT, isValidOperatorContextQuery, operatorContextHref, parseOperatorContext } from "../src/lib/operator-context.ts";

test("operator context parses only allowlisted, bounded values", () => {
  assert.deepEqual(parseOperatorContext("#/nodes?window=7d&license=owned-license-1&status=bound"), { window: "7d", licenseId: "owned-license-1", status: "bound" });
  assert.deepEqual(parseOperatorContext("#/nodes?window=unknown&license=not%20safe&status=other"), DEFAULT_OPERATOR_CONTEXT);
  for (const hash of ["#/nodes?window=7d&license=owned-license-1&status=bound", "#/nodes?license=owned-license-1%2Fchild", "#/nodes"]) assert.equal(isValidOperatorContextQuery(hash), true);
  for (const hash of ["#/nodes?window=7d&window=30d", "#/nodes?license=", "#/nodes?owner=someone", "#/nodes?status=admin"]) assert.equal(isValidOperatorContextQuery(hash), false);
});

test("operator context builds stable cross-page hashes", () => {
  const context = { window: "7d", licenseId: "owned-license-1", status: "flagged" };
  assert.equal(buildOperatorHash("#/overview", context), "#/overview?window=7d&license=owned-license-1&status=flagged");
  assert.equal(operatorContextHref("#/rewards", { licenseId: "owned-license-1" }), "#/rewards?license=owned-license-1");
});

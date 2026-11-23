import assert from "node:assert/strict";
import { test } from "node:test";
import { buildOperatorHash, DEFAULT_OPERATOR_CONTEXT, isValidOperatorContextQuery, operatorContextHref, parseOperatorContext, withLicenseStatusFilters } from "../src/lib/operator-context.ts";

test("operator context parses only allowlisted, bounded values", () => {
  assert.deepEqual(parseOperatorContext("#/nodes?window=7d&license=owned-license-1&status=bound"), { window: "7d", licenseId: "owned-license-1", status: "bound" });
  assert.deepEqual(parseOperatorContext("#/nodes?window=unknown&license=not%20safe&status=other"), DEFAULT_OPERATOR_CONTEXT);
  for (const hash of ["#/nodes?window=7d&license=owned-license-1&status=bound", "#/nodes?license=owned-license-1%2Fchild", "#/nodes?q=alpha&filter=flagged&sort=uptime-asc", "#/nodes?filter=unassigned&sort=rewards24h-desc", "#/nodes"]) assert.equal(isValidOperatorContextQuery(hash), true);
  for (const hash of ["#/nodes?window=7d&window=30d", "#/nodes?license=", "#/nodes?owner=someone", "#/nodes?status=admin", "#/nodes?filter=unknown", "#/nodes?sort=unknown", "#/nodes?q=x%00y"]) assert.equal(isValidOperatorContextQuery(hash), false);
});

test("operator context builds stable cross-page hashes", () => {
  const context = { window: "7d", licenseId: "owned-license-1", status: "flagged" };
  assert.equal(buildOperatorHash("#/overview", context), "#/overview?window=7d");
  assert.equal(operatorContextHref("#/rewards", { licenseId: "owned-license-1" }), "#/rewards?license=owned-license-1");
  assert.equal(operatorContextHref("#/nodes?q=alpha&filter=flagged", { licenseId: "owned-license-1" }), "#/nodes?license=owned-license-1&q=alpha&filter=flagged");
  assert.equal(operatorContextHref("#/insights?view=network&period=90D", { window: "7d" }), "#/insights?window=7d&view=network&period=90D");
  assert.equal(operatorContextHref("#/tasks?q=cli_task&page=3", context), "#/tasks?q=cli_task&page=3");
});

test("Insights route query validates view and period and preserves them through context changes", () => {
  const context = { licenseId: "owned-license-1" };
  assert.equal(isValidOperatorContextQuery("#/insights?view=network&period=90D&window=7d"), true);
  assert.equal(isValidOperatorContextQuery("#/insights?view=overview"), true);
  assert.equal(isValidOperatorContextQuery("#/insights?view=reward-review"), true);
  for (const hash of ["#/insights?view=other", "#/insights?period=1D", "#/insights?view=network&view=overview", "#/insights?period=90D&period=7D"]) assert.equal(isValidOperatorContextQuery(hash), false);
  assert.equal(operatorContextHref("#/insights?view=network&period=90D", { licenseId: "owned-license-1" }), "#/insights?license=owned-license-1&view=network&period=90D");
});

test("ambient context is limited to routes that consume its meaning", () => {
  const context = { window: "7d", licenseId: "owned-license-1", status: "flagged" };
  assert.equal(operatorContextHref("#/overview", context), "#/overview?window=7d");
  assert.equal(operatorContextHref("#/nodes", context), "#/nodes?window=7d&license=owned-license-1&status=flagged");
  assert.equal(operatorContextHref("#/insights", context), "#/insights?window=7d&license=owned-license-1");
  assert.equal(operatorContextHref("#/trends", context), "#/trends?window=7d&license=owned-license-1");
  assert.equal(operatorContextHref("#/rewards", context), "#/rewards?window=7d&license=owned-license-1");
  assert.equal(operatorContextHref("#/messages", context), "#/messages?license=owned-license-1");
  assert.equal(operatorContextHref("#/licenses", context), "#/licenses?license=owned-license-1");
  for (const route of ["#/license-pass", "#/tasks", "#/bridge", "#/security", "#/settings"]) assert.equal(operatorContextHref(route, context), route);
  assert.equal(operatorContextHref("#/licenses?status=flagged", context), "#/licenses?status=flagged");
});

test("Tasks route accepts only local query state and preserves it across link building", () => {
  assert.equal(isValidOperatorContextQuery("#/tasks?q=cli_task&page=3"), true);
  assert.equal(isValidOperatorContextQuery("#/tasks?q=cli_task"), true);
  assert.equal(isValidOperatorContextQuery("#/tasks?page=3"), true);
  for (const hash of ["#/tasks?window=7d", "#/tasks?license=owned-license-1", "#/tasks?status=flagged", "#/tasks?family=cli_task", "#/tasks?unknown=1", "#/tasks?page=3&page=4"]) assert.equal(isValidOperatorContextQuery(hash), false);
  const context = { window: "7d", licenseId: "owned-license-1", status: "flagged" };
  assert.equal(operatorContextHref("#/tasks?q=cli_task&page=3", context), "#/tasks?q=cli_task&page=3");
});


test("licenses accepts a combination of existing statuses without widening other routes", () => {
  for (const value of ["leased,bound", "unassigned,leased", "available,reporting", "flagged,transit", "all"]) {
    assert.equal(isValidOperatorContextQuery(`#/licenses?status=${value}`), true);
  }
  for (const value of ["leased,leased", "all,bound", "leased,", "unknown,leased", "leased&status=bound"]) {
    assert.equal(isValidOperatorContextQuery(`#/licenses?status=${value}`), false);
  }
  assert.equal(isValidOperatorContextQuery("#/nodes?status=leased,bound"), false);
  assert.equal(withLicenseStatusFilters("#/licenses?license=owned-1", ["leased", "unassigned"]), "#/licenses?license=owned-1&status=unassigned%2Cleased");
  assert.equal(withLicenseStatusFilters("#/licenses?license=owned-1&status=bound", []), "#/licenses?license=owned-1");
  assert.equal(operatorContextHref("#/licenses?status=leased,bound", { licenseId: "owned-2" }), "#/licenses?status=leased%2Cbound");
});

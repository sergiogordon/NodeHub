import assert from "node:assert/strict";
import { test } from "node:test";
import { pathToWorkspaceHash, workspaceHashToPath, workspaceHref, workspaceRoutingMode } from "../src/lib/workspace-location.ts";
import { operatorContextHref } from "../src/lib/operator-context.ts";

test("the Vite build keeps hash routing by default", () => {
  assert.equal(workspaceRoutingMode(), "hash");
  assert.equal(workspaceHref("#/nodes?window=7d"), "#/nodes?window=7d");
  assert.equal(operatorContextHref("#/licenses?status=flagged"), "#/licenses?status=flagged");
});

test("route strings map to paths and back", () => {
  assert.equal(workspaceHashToPath("#/overview"), "/overview");
  assert.equal(workspaceHashToPath("#/insights?view=network&period=30D"), "/insights?view=network&period=30D");
  assert.equal(workspaceHashToPath("/privacy"), "/privacy");
  assert.equal(workspaceHashToPath("#earnings"), "#earnings");
  assert.equal(pathToWorkspaceHash("/insights", "?view=network&period=30D"), "#/insights?view=network&period=30D");
  assert.equal(pathToWorkspaceHash("/nodes/", ""), "#/nodes");
});

test("license view keys stay out of the route string", () => {
  assert.equal(pathToWorkspaceHash("/licenses", "?license=owned-1&license_q=alpha&license_sort=uptime"), "#/licenses?license=owned-1");
  assert.equal(pathToWorkspaceHash("/licenses", "?status=leased%2Cbound&license_tab=history"), "#/licenses?status=leased%2Cbound");
});

test("a foreign document query keeps the section and drops the query", () => {
  assert.equal(pathToWorkspaceHash("/nodes", "?utm_source=mail&window=7d"), "#/nodes");
  assert.equal(pathToWorkspaceHash("/nodes", "?window=7d&filter=flagged"), "#/nodes?window=7d&filter=flagged");
});

test("paths that are not one section are not routes", () => {
  assert.equal(pathToWorkspaceHash("/", ""), "");
  assert.equal(pathToWorkspaceHash("/nodes/extra", ""), "");
});

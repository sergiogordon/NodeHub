import assert from "node:assert/strict";
import { test } from "node:test";
import { DASHBOARD_NAVIGATION, DASHBOARD_PAGES, buildInsightsHash, canonicalizeLegacyHash, pageFromHash, parseInsightsState } from "../src/lib/navigation.ts";

test("all dashboard pages have stable unique navigation URLs", () => {
  assert.equal(DASHBOARD_PAGES.length, 15);
  assert.deepEqual(DASHBOARD_NAVIGATION.map(group => group.label), ["Operate", "Analyze", "Support & distribution", "System"]);
  assert.equal(new Set(DASHBOARD_PAGES.map(p => p.href)).size, 15);
  assert.deepEqual(DASHBOARD_PAGES.filter(page => ["Account", "Billing"].includes(page.name)).map(page => page.href), ["#/account", "#/billing"]);
  for (const page of DASHBOARD_PAGES) {
    assert.equal(pageFromHash(page.href), page.name);
    assert.match(page.href, /^#\/[a-z-]+$/);
    assert.ok(page.description.length > 20);
  }
});

test("missing or unsupported navigation hashes fall back without interpreting external input", () => {
  for (const hash of ["", "#main-content", "#/unknown", "#https://example.com", "#/%ZZ", "#/Rewards", "#/rewards?wallet=someone", "#/rewards?q=alpha", "#/nodes?filter=not-a-filter"]) {
    assert.equal(pageFromHash(hash), "Overview");
  }
  assert.equal(pageFromHash("#/nodes?q=alpha&filter=flagged&sort=uptime-asc"), "Nodes");
});

test("legacy routes canonicalize to their owning workspace without accepting foreign query keys", () => {
  assert.equal(canonicalizeLegacyHash("#/network-incentives"), "#/insights?view=network");
  assert.equal(canonicalizeLegacyHash("#/network-incentives?window=7d&license=owned-1"), "#/insights?view=network&window=7d&license=owned-1");
  assert.equal(canonicalizeLegacyHash("#/dispenser?status=bound"), "#/license-pass?status=bound");
  assert.equal(canonicalizeLegacyHash("#/network-incentives?view=network"), null);
  assert.equal(pageFromHash("#/network-incentives"), "Insights");
  assert.equal(pageFromHash("#/dispenser"), "License Pass");
});

test("Insights view and route-local period are validated and build with account context", () => {
  assert.deepEqual(parseInsightsState("#/insights?view=network&period=90D&window=7d"), { view: "network", period: "90D" });
  assert.deepEqual(parseInsightsState("#/insights?view=reward-review&window=7d"), { view: "reward-review", period: "7D" });
  assert.deepEqual(parseInsightsState("#/insights?window=all"), { view: "overview", period: "All" });
  assert.deepEqual(parseInsightsState("#/insights?view=invalid"), { view: "overview", period: "7D" });
  assert.equal(buildInsightsHash({ view: "network", period: "90D", context: { window: "7d", licenseId: "owned-1", status: "all" } }), "#/insights?view=network&period=90D&window=7d&license=owned-1");
  assert.equal(buildInsightsHash({ view: "reward-review", period: "7D", context: { window: "7d", licenseId: null, status: "all" } }), "#/insights?view=reward-review&window=7d");
});

test("Community Manager has its own stable NodeHub route", () => {
  assert.equal(pageFromHash("#/community-manager"), "Community Manager");
  assert.equal(pageFromHash("#/community-manager?wallet=foreign"), "Overview");
});

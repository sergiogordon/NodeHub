import assert from "node:assert/strict";
import { test } from "node:test";
import { DASHBOARD_PAGES, pageFromHash } from "../src/lib/navigation.ts";

test("all dashboard pages have stable unique navigation URLs", () => {
  assert.equal(DASHBOARD_PAGES.length, 13);
  assert.equal(new Set(DASHBOARD_PAGES.map(p => p.href)).size, 13);
  for (const page of DASHBOARD_PAGES) {
    assert.equal(pageFromHash(page.href), page.name);
    assert.match(page.href, /^#\/[a-z-]+$/);
    assert.ok(page.description.length > 20);
  }
});

test("missing or unsupported navigation hashes fall back without interpreting external input", () => {
  for (const hash of ["", "#main-content", "#/unknown", "#https://example.com", "#/%ZZ", "#/Rewards", "#/rewards?wallet=someone"]) {
    assert.equal(pageFromHash(hash), "Overview");
  }
});

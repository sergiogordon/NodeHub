import assert from "node:assert/strict";
import { test } from "node:test";
import { buildInsightsSelectionHash } from "../src/lib/insights-navigation.ts";
import { parseInsightsState } from "../src/lib/navigation.ts";

test("explicit Insights selections round-trip every period, view and operator window", () => {
  for (const window of ["24h", "7d", "30d", "all"]) {
    for (const period of ["7D", "30D", "90D", "All"]) {
      for (const view of ["overview", "network", "reward-review"]) {
        const hash = buildInsightsSelectionHash({ view, period, context: { window, licenseId: "owned-1", status: "all" } });
        assert.deepEqual(parseInsightsState(hash), { view, period });
        assert.equal(new URLSearchParams(hash.split("?")[1]).get("license"), "owned-1");
      }
    }
  }
});

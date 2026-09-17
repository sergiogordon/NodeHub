import assert from "node:assert/strict";
import { test } from "node:test";
import {
  filterNodeRows,
  formatNodesCoverage,
  isEarningNodeRow,
  isLowNodeUptime,
  isMissingNodeUptime,
  isNeedsReview,
  isZeroNodeUptime,
  matchesNodeFilter,
  needsReviewUnion,
  NODE_FILTERS,
  NODE_SORTS,
  NODES_LOW_UPTIME_THRESHOLD,
  sortNodeRows,
  summarizeNodeRows,
} from "../src/lib/nodes-analytics.ts";
import {
  buildNodesHash,
  DEFAULT_NODES_VIEW_STATE,
  isValidNodesViewStateQuery,
  normalizeNodesQuery,
  parseNodesViewState,
} from "../src/lib/nodes-view-state.ts";
import { parseOperatorContext } from "../src/lib/operator-context.ts";

const row = (licenseId, extra = {}) => ({ licenseId, ...extra });

test("the filter and sort lists stay in one order for the table and its counts", () => {
  assert.deepEqual(NODE_FILTERS.map(option => option.id), ["all", "needs-review", "flagged", "zero-uptime", "earning", "bound", "leased", "unassigned"]);
  assert.deepEqual(NODE_SORTS.map(option => option.id), ["rewards-desc", "rewards24h-desc", "uptime-asc", "uptime-desc", "name-asc", "review-first"]);
  for (const option of [...NODE_FILTERS, ...NODE_SORTS]) assert.equal(typeof option.label === "string" && option.label.length > 0, true);
  assert.equal(NODE_SORTS[0].id, DEFAULT_NODES_VIEW_STATE.sort);
});

test("an exact zero and a missing uptime are different facts", () => {
  const zero = row("zero", { uptime7d: 0 });
  const low = row("low", { uptime7d: 0.4 });
  const healthy = row("healthy", { uptime7d: 0.99 });

  assert.equal(isZeroNodeUptime(zero), true);
  assert.equal(isMissingNodeUptime(zero), false);
  assert.equal(isLowNodeUptime(zero), true);

  for (const missing of [row("null", { uptime7d: null }), row("absent"), row("out-of-range", { uptime7d: 1.5 }), row("negative", { uptime7d: -0.1 })]) {
    assert.equal(isZeroNodeUptime(missing), false, "missing is never counted as zero");
    assert.equal(isMissingNodeUptime(missing), true);
    assert.equal(isLowNodeUptime(missing), false, "an unreported uptime is not a low-uptime claim");
  }

  assert.equal(isLowNodeUptime(low), true);
  assert.equal(isLowNodeUptime(healthy), false);
  assert.equal(isZeroNodeUptime(healthy), false);
});

test("needs review is the union of verified provider exception signals", () => {
  const threshold = row("threshold", { uptime7d: NODES_LOW_UPTIME_THRESHOLD });
  const justBelow = row("just-below", { uptime7d: NODES_LOW_UPTIME_THRESHOLD - 0.0001 });

  assert.equal(NODES_LOW_UPTIME_THRESHOLD, 0.6);
  assert.equal(isNeedsReview(threshold), false, "the watch level itself is not below the watch level");
  assert.equal(isNeedsReview(justBelow), true);
  assert.equal(isNeedsReview(row("flagged-only", { flagged: true })), true);
  assert.equal(isNeedsReview(row("flagged-above", { flagged: true, uptime7d: 1 })), true);
  assert.equal(isNeedsReview(row("missing", { uptime7d: null })), false);
  assert.equal(isNeedsReview(row("absent")), false);
  assert.equal(isNeedsReview(row("healthy", { uptime7d: 0.95 })), false);
  assert.equal(isNeedsReview(row("zero-reward", { uptime7d: 0.95, ups7dMicros: 0 })), true);
  assert.equal(isNeedsReview(row("leased-unbound", { uptime7d: 0.95, leased: true, bound: false, ups7dMicros: 100 })), true);
});

test("each filter matches only the rows it names", () => {
  const rows = {
    flagged: row("flagged", { flagged: true, uptime7d: 0.9 }),
    zero: row("zero", { uptime7d: 0 }),
    low: row("low", { uptime7d: 0.5 }),
    earning: row("earning", { ups7dMicros: 5000, uptime7d: 0.9 }),
    bound: row("bound", { bound: true }),
    leased: row("leased", { leased: true }),
    unassigned: row("unassigned", { leased: false, bound: false }),
    healthy: row("healthy", { uptime7d: 1, ups7dMicros: 0 }),
  };
  const matched = filter => Object.entries(rows).filter(([, value]) => matchesNodeFilter(value, filter)).map(([key]) => key);
  const filtered = filter => filterNodeRows(Object.values(rows), filter).map(value => value.licenseId);

  assert.deepEqual(matched("all"), Object.keys(rows));
  assert.deepEqual(matched("flagged"), ["flagged"]);
  assert.deepEqual(matched("zero-uptime"), ["zero"]);
  assert.deepEqual(matched("earning"), ["earning"]);
  assert.deepEqual(matched("bound"), ["bound"]);
  assert.deepEqual(matched("leased"), ["leased"]);
  assert.deepEqual(matched("unassigned"), ["unassigned"]);
  assert.deepEqual(matched("needs-review"), ["flagged", "zero", "low", "healthy"]);
  assert.deepEqual(matched("owner"), [], "an unknown filter fails closed");
  assert.deepEqual(filtered("flagged"), ["flagged"]);
  assert.deepEqual(filtered("needs-review"), ["flagged", "zero", "low", "healthy"]);
  assert.deepEqual(filtered("zero-uptime"), ["zero"]);
});

test("a complete scan extends the needs-review filter and union by license id", () => {
  const pageRows = [row("healthy", { uptime7d: 0.95 }), row("low", { uptime7d: 0.2 })];
  const scanRows = [row("healthy", { uptime7d: 0.1 }), row("low", { uptime7d: 0.2 }), row("flagged", { flagged: true })];

  const pageOnly = needsReviewUnion(pageRows);
  assert.equal(pageOnly.scope, "page");
  assert.deepEqual(pageOnly.pageLicenseIds, ["low"]);
  assert.deepEqual(pageOnly.scanLicenseIds, []);
  assert.deepEqual(pageOnly.licenseIds, ["low"]);

  const union = needsReviewUnion(pageRows, scanRows);
  assert.equal(union.scope, "complete-scan");
  assert.deepEqual(union.pageLicenseIds, ["low"]);
  assert.deepEqual(union.scanLicenseIds, ["healthy", "low", "flagged"]);
  assert.deepEqual(union.licenseIds, ["low", "healthy", "flagged"], "the shared id is listed once");

  assert.deepEqual(filterNodeRows(pageRows, "needs-review", { scanRows }).map(value => value.licenseId), ["healthy", "low"], "a scan-only signal still reaches the table");
  assert.deepEqual(filterNodeRows(pageRows, "needs-review").map(value => value.licenseId), ["low"]);
});

test("a row without a license id filters but cannot join the review union", () => {
  const nameless = { flagged: true, uptime7d: 0.2 };
  assert.deepEqual(needsReviewUnion([nameless, row("named", { uptime7d: 0.2 })]).licenseIds, ["named"]);
  assert.deepEqual(filterNodeRows([nameless], "needs-review"), [nameless]);
});

test("a zero value is earning only when it is positive, and never when it is missing", () => {
  assert.equal(isEarningNodeRow(row("zero", { ups7dMicros: 0 })), false);
  assert.equal(isEarningNodeRow(row("positive", { ups7dMicros: 1 })), true);
  assert.equal(isEarningNodeRow(row("missing")), false);
  assert.equal(isEarningNodeRow(row("null", { ups7dMicros: null })), false);
  assert.equal(isEarningNodeRow(row("float", { ups7dMicros: 1.5 })), false);
});

test("summarizeNodeRows keeps missing separate and withholds what the rows cannot answer", () => {
  const partial = summarizeNodeRows([
    row("a", { uptime7d: 0, ups7dMicros: 100, flagged: true, bound: true }),
    row("b", { uptime7d: null, ups7dMicros: 200, leased: true }),
  ]);
  assert.equal(partial.coverage, "page");
  assert.equal(partial.returnedCount, 2);
  assert.equal(partial.uptimeKnownCount, 1);
  assert.equal(partial.uptimeMissingCount, 1);
  assert.equal(partial.zeroUptimeCount, 1);
  assert.equal(partial.lowUptimeCount, 1);
  assert.equal(partial.flaggedCount, 1);
  assert.equal(partial.boundCount, 1);
  assert.equal(partial.leasedCount, 1);
  assert.equal(partial.earningCount, 2);
  assert.equal(partial.averageUptime, 0);
  assert.equal(partial.totalRewardsMicros, 300n, "every returned 7D value was usable");
  assert.equal(partial.earning, 2);
  assert.equal(partial.flagged, 1);
  assert.equal(partial.zeroUptime, 1);
  assert.deepEqual(partial.counts, { all: 2, "needs-review": null, flagged: 1, "zero-uptime": 1, earning: 2, bound: 1, leased: 1, unassigned: 0 });
  assert.deepEqual(partial.needsReviewLicenseIds, ["a"]);

  const complete = summarizeNodeRows([row("a", { uptime7d: 0.5, ups7dMicros: 100 }), row("b", { uptime7d: 1, ups7dMicros: 200 })], { complete: true });
  assert.equal(complete.coverage, "complete");
  assert.equal(complete.needsReviewScope, "complete-scan");
  assert.equal(complete.counts["needs-review"], 1, "the whole fleet can answer for the review count");
  assert.equal(complete.averageUptime, 0.75);
  assert.equal(complete.totalRewardsMicros, 300n);

  const union = summarizeNodeRows([row("a", { uptime7d: 0.9 })], { scanRows: [row("a", { uptime7d: 0.9 }), row("b", { flagged: true })] });
  assert.equal(union.coverage, "complete");
  assert.equal(union.counts["needs-review"], 1);
  assert.equal(union.needsReviewScope, "complete-scan");

  const withheld = summarizeNodeRows([row("a", { uptime7d: 0.5, ups7dMicros: 100 }), row("b", { uptime7d: 0.9, ups7dMicros: 1.5 })]);
  assert.equal(withheld.totalRewardsMicros, null, "one unusable 7D value withholds the total");
  assert.equal(withheld.earningCount, 1);

  const empty = summarizeNodeRows([]);
  assert.equal(empty.averageUptime, null);
  assert.equal(empty.totalRewardsMicros, null);
  assert.deepEqual(empty.needsReviewLicenseIds, []);
});

test("sorting keeps missing values last in both directions and never writes the input", () => {
  const rows = [
    row("missing", { uptime7d: null }),
    row("zero", { uptime7d: 0 }),
    row("healthy", { uptime7d: 0.9 }),
    row("low", { uptime7d: 0.5 }),
  ];
  const original = rows.slice();

  assert.deepEqual(sortNodeRows(rows, "uptime-asc", { complete: true }).map(item => item.licenseId), ["zero", "low", "healthy", "missing"]);
  assert.deepEqual(sortNodeRows(rows, "uptime-desc").map(item => item.licenseId), ["healthy", "low", "zero", "missing"]);
  assert.deepEqual(rows, original, "the caller's array is not sorted in place");
  assert.notEqual(sortNodeRows(rows), rows);
});

test("rewards sorting ranks the returned totals and keeps an unreported one last", () => {
  const rows = [
    row("none", { ups7dMicros: null }),
    row("small", { ups7dMicros: 100 }),
    row("absent"),
    row("large", { ups7dMicros: 900 }),
  ];
  assert.deepEqual(sortNodeRows(rows, "rewards-desc").map(item => item.licenseId), ["large", "small", "absent", "none"]);
});

test("review-first leads with the worst review rows and falls back to the license id", () => {
  const rows = [
    row("alpha", { uptime7d: 0.95 }),
    row("zulu", { uptime7d: 0.1 }),
    row("bravo", { uptime7d: 0 }),
    row("mike", { flagged: true }),
    row("charlie", { uptime7d: 0.1 }),
  ];
  assert.deepEqual(sortNodeRows(rows, "review-first").map(item => item.licenseId), ["bravo", "charlie", "zulu", "mike", "alpha"]);

  const tied = [row("b", { uptime7d: 0.5 }), row("a", { uptime7d: 0.5 })];
  assert.deepEqual(sortNodeRows(tied, "uptime-asc").map(item => item.licenseId), ["a", "b"]);
});

test("the default reward order and 24-hour order rank reported values", () => {
  const rows = [row("small", { ups7dMicros: 100, ups24hMicros: 900 }), row("large", { ups7dMicros: 900, ups24hMicros: 100 }), row("missing")];
  assert.deepEqual(sortNodeRows(rows).map(item => item.licenseId), ["large", "small", "missing"]);
  assert.deepEqual(sortNodeRows(rows, "rewards24h-desc").map(item => item.licenseId), ["small", "large", "missing"]);
});

test("name-asc uses the alias when it has one and the license id otherwise", () => {
  const rows = [row("owned-z", { alias: "Zeta" }), row("beta"), row("owned-d", { alias: "   " }), row("owned-a", { alias: "alpha" })];
  assert.deepEqual(sortNodeRows(rows, "name-asc").map(item => item.licenseId), ["owned-a", "beta", "owned-d", "owned-z"]);
});

test("the coverage label only claims the whole fleet behind a complete scan", () => {
  assert.equal(formatNodesCoverage({ mode: "page", returnedCount: 20 }), "Current returned page only");
  assert.equal(formatNodesCoverage({ mode: "complete", returnedCount: 20, totalCount: 1234 }), `Complete scan · ${(1234).toLocaleString()} licenses`);
  assert.equal(formatNodesCoverage({ mode: "complete", returnedCount: 7 }), `Complete scan · ${(7).toLocaleString()} licenses`);
  assert.equal(formatNodesCoverage({ mode: "complete", returnedCount: 7, totalCount: null }), `Complete scan · ${(7).toLocaleString()} licenses`);
});

test("node view state parses only allowlisted, bounded, single-valued keys", () => {
  assert.deepEqual(parseNodesViewState("#/nodes?q=alpha&filter=flagged&sort=uptime-asc"), { query: "alpha", filter: "flagged", sort: "uptime-asc" });
  assert.deepEqual(parseNodesViewState("#/nodes"), DEFAULT_NODES_VIEW_STATE);
  assert.deepEqual(parseNodesViewState("#/nodes?q=%20%20"), DEFAULT_NODES_VIEW_STATE);
  assert.deepEqual(parseNodesViewState("#/overview?q=alpha&filter=flagged"), DEFAULT_NODES_VIEW_STATE, "the keys are route-scoped");
  assert.deepEqual(parseNodesViewState("#/nodes?filter=owner&sort=weird"), DEFAULT_NODES_VIEW_STATE);
  assert.deepEqual(parseNodesViewState("#/nodes?filter=flagged&filter=leased"), DEFAULT_NODES_VIEW_STATE, "a repeated key is ambiguous");
  assert.deepEqual(parseNodesViewState("#/nodes?window=7d&license=owned-1&filter=leased"), { query: "", filter: "leased", sort: "rewards-desc" });

  assert.equal(normalizeNodesQuery("x".repeat(121)), "");
  assert.equal(normalizeNodesQuery("  alpha  "), "alpha");
  assert.equal(normalizeNodesQuery("al\u0000pha"), "alpha");

  assert.equal(isValidNodesViewStateQuery("#/nodes?q=alpha&filter=flagged&sort=uptime-asc"), true);
  assert.equal(isValidNodesViewStateQuery("#/nodes"), true);
  assert.equal(isValidNodesViewStateQuery("#/overview?q=alpha"), true);
  assert.equal(isValidNodesViewStateQuery("#/nodes?window=7d&license=owned-1&status=bound&filter=flagged"), true, "the keys the route shares belong to the operator-context reader");
  assert.equal(isValidNodesViewStateQuery("#/nodes?owner=someone"), true, "a foreign key is the route owner's business, not this reader's");
  for (const hash of ["#/nodes?filter=flagged&filter=leased", "#/nodes?filter=owner", "#/nodes?sort=weird", `#/nodes?q=${"x".repeat(121)}`, "#/nodes?q=bad\u0000value"]) {
    assert.equal(isValidNodesViewStateQuery(hash), false, hash);
  }
});

test("building a nodes hash writes its own keys beside the operator context", () => {
  assert.equal(buildNodesHash({ filter: "flagged" }), "#/nodes?filter=flagged");
  assert.equal(buildNodesHash({ query: "alpha", filter: "needs-review", sort: "rewards-desc" }), "#/nodes?q=alpha&filter=needs-review");
  assert.equal(buildNodesHash(DEFAULT_NODES_VIEW_STATE), "#/nodes", "default fields are left out of the query");
  assert.equal(buildNodesHash({ filter: "owner" }), "#/nodes", "an out-of-band filter is dropped to its default");
  assert.equal(buildNodesHash({ query: "x".repeat(121) }), "#/nodes");

  const context = { window: "7d", licenseId: "owned-1", status: "bound" };
  const built = buildNodesHash({ query: "alpha", filter: "flagged" }, context);
  assert.equal(built, "#/nodes?window=7d&license=owned-1&status=bound&q=alpha&filter=flagged");
  assert.deepEqual(parseOperatorContext(built), context, "the operator context survives the round trip");
  assert.deepEqual(parseNodesViewState(built), { query: "alpha", filter: "flagged", sort: "rewards-desc" });

  const cleared = buildNodesHash({ query: "", filter: "all", sort: "rewards-desc" }, { window: "7d", licenseId: "owned-1", status: "bound" });
  assert.equal(cleared, "#/nodes?window=7d&license=owned-1&status=bound");
});

test("the nodes view state and the operator context read one hash independently", () => {
  const hash = "#/nodes?window=7d&license=owned-1&status=bound&filter=flagged&sort=uptime-asc";
  assert.deepEqual(parseNodesViewState(hash), { query: "", filter: "flagged", sort: "uptime-asc" });
  assert.deepEqual(parseOperatorContext(hash), { window: "7d", licenseId: "owned-1", status: "bound" });
});

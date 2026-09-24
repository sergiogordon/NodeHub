import assert from "node:assert/strict";
import { test } from "node:test";
import { createBffServer } from "./bff.mjs";
import { getTaskFamilyTotals, taskFamilyCoverageLabel, TASK_FAMILY_SCAN_ROUTE as ROUTE } from "../src/lib/task-families-scan.ts";

const ANCHOR = "0a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f9";
const FETCHED_AT = "2026-09-16T03:12:00.000Z";

const batchCoverage = (overrides = {}) => ({
  state: "building",
  basis: "completedAt-utc-day",
  fetchedAt: FETCHED_AT,
  offset: 0,
  nextOffset: 2,
  anchor: ANCHOR,
  pageSize: 2,
  allocationCount: 2,
  ...overrides,
});
const batchData = (overrides = {}) => ({
  source: "upstream",
  kind: "allocation-batch",
  daily: [],
  families: [
    { key: null, allocationCount: 1, totalMicros: "1000", licenseIds: ["lic-1"] },
    { key: "cli_task", allocationCount: 1, totalMicros: "2000", licenseIds: ["lic-2"] },
  ],
  allocationIds: ["alloc-1", "alloc-2"],
  coverage: batchCoverage(),
  ...overrides,
});
const envelopeFor = (data) => Response.json({ version: 1, route: ROUTE, state: "ok", data, sources: [{ id: "rewards.allocations", state: "ok" }] });

test("the browser walk drives the batch cursor and publishes only merged family totals", async () => {
  const calls = [];
  const pages = [
    batchData(),
    batchData({
      allocationIds: ["alloc-3", "alloc-4"],
      families: [
        { key: null, allocationCount: 1, totalMicros: "500", licenseIds: ["lic-1"] },
        { key: "cli_task", allocationCount: 1, totalMicros: "-500", licenseIds: [] },
      ],
      coverage: batchCoverage({ state: "complete", offset: 2, nextOffset: null, allocationCount: 4 }),
    }),
  ];
  const discoveries = [];
  const result = await getTaskFamilyTotals(async (url, options) => {
    calls.push({ url, options });
    return envelopeFor(pages[calls.length - 1]);
  }, undefined, families => discoveries.push(families.map(family => family.label)));
  assert.deepEqual(discoveries[0], ["Extended Telemetry", "Caller ID Testing"]);
  assert.equal(calls.length, 2);
  // The head request carries no query; the follow-up names the exact batch.
  assert.equal(calls[0].url, ROUTE);
  assert.equal(calls[1].url, `${ROUTE}?offset=2&anchor=${ANCHOR}&asOf=2026-09-16T03%3A12%3A00.000Z&pageSize=2`);
  assert.equal(calls[1].options.method, "GET");
  assert.equal(calls[1].options.credentials, "same-origin");
  // Only the merged totals are published: the transport envelope is gone, and a
  // license that earned in two batches still counts once.
  assert.equal("kind" in result.data, false);
  assert.equal("allocationIds" in result.data, false);
  assert.deepEqual(result.data.families.map(family => family.family.key), ["cli_task", "__telemetry__"]);
  assert.deepEqual(result.data.families.map(family => family.totalMicros.toString()), ["1500", "1500"]);
  assert.deepEqual(result.data.families.map(family => family.licenseCount), [1, 1]);
  assert.equal(taskFamilyCoverageLabel(result.data), "Account-wide across the most recent 4 allocations");
  assert.equal(result.data.batches, 2);
});

test("an unavailable allocation walk stays a fallback the page can render from instead of an error", async () => {
  const result = await getTaskFamilyTotals(async () => Response.json({
    version: 1,
    route: ROUTE,
    state: "unavailable",
    reason: "route disabled",
    data: null,
    sources: [{ id: "rewards.allocations", state: "unavailable" }],
  }, { status: 503 }));
  assert.equal(result.state, "unavailable");
  assert.equal(result.data, null);
});

test("a drifting or malformed family batch fails the walk instead of publishing a partial account", async () => {
  // The second batch reuses the head's offset, so the walk is torn.
  const repeated = batchData({ coverage: batchCoverage({ offset: 0, nextOffset: 2, allocationCount: 2 }) });
  const discoveries = [];
  await assert.rejects(getTaskFamilyTotals(async (url) => envelopeFor(url === ROUTE ? batchData() : repeated), undefined, families => discoveries.push(families.map(family => family.label))), { code: "TASK_FAMILIES_INVALID", status: 502 });
  assert.deepEqual(discoveries, [["Extended Telemetry", "Caller ID Testing"]]);
  // A family split that does not cover every read row is a contract failure.
  await assert.rejects(
    getTaskFamilyTotals(async () => envelopeFor(batchData({ families: [] }))),
    { code: "TASK_FAMILIES_INVALID", status: 502 },
  );
});

test("the family walk drives the real fixture BFF over HTTP and lands both provider-paid families", async () => {
  const server = createBffServer({ config: { mode: "fixture", allowedOrigins: ["http://localhost:5173"] } });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    let calls = 0;
    const result = await getTaskFamilyTotals(async (path, options) => {
      calls += 1;
      return fetch(`${baseUrl}${path}`, options);
    });
    // The eight-row fixture answers two-row pages, so the walk is many bounded
    // requests rather than one whole-account read.
    assert.ok(calls >= 3, `expected a multi-request walk, saw ${calls}`);
    assert.deepEqual(result.data.families.map(family => family.family.key), ["cli_task", "__telemetry__"]);
    assert.deepEqual(result.data.families.map(family => family.family.label), ["Caller ID Testing", "Extended Telemetry"]);
    // Every family accounts for its own rows and no family is invented as zero.
    assert.equal(result.data.families.reduce((total, family) => total + family.allocationCount, 0), result.data.allocationCount);
    for (const family of result.data.families) {
      assert.ok(family.allocationCount > 0);
      assert.ok(typeof family.totalMicros === "bigint");
      assert.ok(family.licenseCount > 0);
    }
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { getLicensesOverview, getStatisticsOverview, getRewardsAllocations, getRewardsWithdrawals, getEarningLicenseCounts, getFleetPerformanceScan, getLicenseInventorySnapshot, getLicenseIndexProgress, readEnvelope } from "../src/lib/bff-client.ts";

test("compact index progress rejects invalid completion and unsafe polling intervals", async () => {
  const progress = { phase: "indexing", indexedCount: 100, providerTotal: 5005, indexedAt: "2026-09-22T00:00:00.000Z", detailsComplete: false, pollAfterMs: 500, fetchedAt: "2026-09-22T00:00:00.000Z" };
  const response = data => async () => Response.json({ version: 1, route: "/api/licenses/index", state: "partial", data, sources: [{ id: "licenses.list", state: "unavailable" }] });
  assert.deepEqual((await getLicenseIndexProgress(response(progress))).data, progress);
  for (const change of [
    { phase: "ready" }, { indexedCount: -1 }, { indexedCount: 6000 }, { providerTotal: 0 },
    { pollAfterMs: 0 }, { pollAfterMs: 20000 }, { pollAfterMs: null }, { indexedAt: "invalid" },
    { phase: "ready", detailsComplete: true, pollAfterMs: null }, { fetchedAt: null },
  ]) await assert.rejects(getLicenseIndexProgress(response({ ...progress, ...change })), { code: "BFF_ENVELOPE_INVALID" });
});

test("browser readers request only the selected page through same-origin BFF routes", async () => {
  for (const [read, path] of [[getLicensesOverview, "/api/licenses"], [getStatisticsOverview, "/api/statistics"], [getRewardsAllocations, "/api/rewards/allocations"], [getRewardsWithdrawals, "/api/rewards/withdrawals"]]) {
    let called;
    const result = await read(2, async (url, options) => {
      called = { url, options };
      return Response.json({ version: 1, route: path, state: "ok", data: { source: "upstream", pagination: { page: 2 } }, sources: [{ id: "test-source", state: "ok" }] });
    });
    assert.equal(called.url, path + "?page=2");
    assert.equal(called.options.credentials, "same-origin");
    assert.equal(called.options.headers.authorization, undefined);
    assert.equal(result.data.pagination.page, 2);
  }
});

test("stalled reads are aborted with a timeout category rather than an endless spinner", async () => {
  let requestSignal;
  const stalled = (_url, options) => new Promise((_resolve, reject) => {
    requestSignal = options.signal;
    options.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
  });
  await assert.rejects(readEnvelope("/api/licenses", stalled, undefined, 10), { code: "BFF_READ_TIMEOUT", status: 504 });
  assert.equal(requestSignal.aborted, true);
});

test("timeout remains distinct from invalid JSON when the response body stalls", async () => {
  const stalledBody = async (_url, options) => ({ json: () => new Promise((_resolve, reject) => options.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true })) });
  await assert.rejects(readEnvelope("/api/licenses", stalledBody, undefined, 10), { code: "BFF_READ_TIMEOUT", status: 504 });
});

test("caller cancellation aborts the fetch without turning it into a session error", async () => {
  const controller = new AbortController();
  const result = readEnvelope("/api/licenses", async (_url, options) => {
    assert.equal(options.cache, "no-store");
    return new Promise((_resolve, reject) => options.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true }));
  }, controller.signal);
  controller.abort();
  await assert.rejects(result, { name: "AbortError" });
  let calls = 0;
  await assert.rejects(readEnvelope("/api/licenses", () => { calls++; }, controller.signal), { name: "AbortError" });
  assert.equal(calls, 0);
});

test("reads reject malformed success envelopes and disallow external destinations", async () => {
  for (const body of [
    { version: 1, route: "/api/licenses", state: "ok", sources: [] },
    { version: 1, route: "/api/licenses", state: "partial", data: null, sources: [] },
    { version: 1, route: "/api/licenses", state: "error", data: { licenses: [] }, sources: [{ id: "licenses.list", state: "error" }] },
  ]) {
    await assert.rejects(readEnvelope("/api/licenses", async () => Response.json(body)), { code: "BFF_ENVELOPE_INVALID" });
  }
  await assert.rejects(readEnvelope("https://example.com/api/licenses"), { code: "BFF_PATH_INVALID" });
  await assert.rejects(readEnvelope("/api/licenses", async () => { throw new TypeError("Network failure"); }), { code: "BFF_NETWORK_ERROR", status: 503 });
});

test("long-running earning-license scans accept the bounded BFF timeout", async () => {
  const result = await getEarningLicenseCounts(async () => Response.json({
    version: 1,
    route: "/api/statistics/earning-licenses",
    state: "ok",
    data: { source: "upstream", totalLicenses: 0, last24h: 0, last7Days: 0, last30Days: 0, coverage: "complete", basis: "positive-net-rewards", startedAt: "2026-09-13T00:00:00.000Z", fetchedAt: "2026-09-13T00:00:01.000Z" },
    sources: [{ id: "licenses.ids", state: "ok" }, { id: "statistics.license-performance", state: "ok" }],
  }));
  assert.equal(result.data.last7Days, 0);
});

test("long-running whole-fleet performance scans use the bounded same-origin route", async () => {
  let called;
  const result = await getFleetPerformanceScan(async (url, options) => {
    called = { url, options };
    return Response.json({
      version: 1,
      route: "/api/statistics/fleet-performance",
      state: "ok",
      data: { source: "upstream", totalLicenses: 0, coverage: "complete", startedAt: "2026-09-13T00:00:00.000Z", fetchedAt: "2026-09-13T00:00:01.000Z", rows: [] },
      sources: [{ id: "licenses.ids", state: "ok" }, { id: "statistics.license-performance", state: "ok" }],
    });
  });
  assert.equal(called.url, "/api/statistics/fleet-performance");
  assert.equal(called.options.credentials, "same-origin");
  assert.equal(called.options.headers.authorization, undefined);
  assert.equal(result.data.coverage, "complete");
});

test("the complete inventory snapshot has its own route and guarded refresh query", async () => {
  const calls = [];
  const body = {
    version: 1,
    route: "/api/licenses/inventory",
    state: "ok",
    data: { source: "upstream", licenses: [], groups: [], summary: null, activationCredits: null, providerTotal: 0, indexedAt: "2026-09-15T00:00:00.000Z", coverage: { state: "complete", indexedCount: 0, providerTotal: 0, indexedAt: "2026-09-15T00:00:00.000Z" }, counts: { all: 0, reporting: 0, leased: 0, bound: 0, flagged: 0, transit: 0 }, fetchedAt: "2026-09-15T00:00:00.000Z" },
    sources: [
      { id: "licenses.activation-credits", state: "ok" },
      { id: "licenses.groups", state: "ok" },
      { id: "licenses.ids", state: "ok" },
      { id: "licenses.list", state: "ok" },
      { id: "licenses.uno-summary", state: "ok" },
    ],
  };
  const fetcher = async (url, options) => { calls.push({ url, options }); return Response.json(body); };
  const normal = await getLicenseInventorySnapshot(false, fetcher);
  const forced = await getLicenseInventorySnapshot(true, fetcher);
  assert.equal(normal.data.providerTotal, 0);
  assert.equal(forced.data.coverage.state, "complete");
  assert.equal(calls[0].url, "/api/licenses/inventory");
  assert.equal(calls[1].url, "/api/licenses/inventory?refresh=1");
  for (const call of calls) {
    assert.equal(call.options.credentials, "same-origin");
    assert.equal(call.options.headers.authorization, undefined);
  }
});

test("query support does not accept an envelope for a different account route", async () => {
  await assert.rejects(getLicensesOverview(2, async () => Response.json({ version: 1, route: "/api/statistics", state: "ok", data: {}, sources: [] })), { code: "BFF_ENVELOPE_INVALID" });
  await assert.rejects(getRewardsWithdrawals(1, async () => Response.json({ version: 1, error: { code: "SIGN_IN_REQUIRED" } }, { status: 401 })), { code: "SIGN_IN_REQUIRED", status: 401 });
});

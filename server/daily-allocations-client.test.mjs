import assert from "node:assert/strict";
import { test } from "node:test";
import { getDailyAllocations } from "../src/lib/bff-client.ts";

const ROUTE = "/api/rewards/daily-allocations";
const ANCHOR = "0a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f9";
const envelope = (data, init) => Response.json({ version: 1, route: ROUTE, state: "ok", data, sources: [{ id: "rewards.allocations", state: "ok" }] }, init);
const valid = {
  source: "upstream",
  daily: [
    { date: "2026-09-15", totalMicros: "8430000", unlockedMicros: "7600000", pendingMicros: "830000", licenseCount: 195 },
    { date: "2026-09-16", totalMicros: "1640000", unlockedMicros: "1470000", pendingMicros: "170000", licenseCount: 43 },
  ],
  coverage: { state: "complete", basis: "completedAt-utc-day", fetchedAt: "2026-09-16T03:12:00.000Z", firstDate: "2026-09-15", lastDate: "2026-09-16", allocationCount: 238 },
};

test("the browser reader asks the same-origin allocation route and validates the payload", async () => {
  let called;
  const result = await getDailyAllocations(async (url, options) => {
    called = { url, options };
    return envelope(valid);
  });
  assert.equal(called.url, ROUTE);
  assert.equal(called.options.method, "GET");
  assert.equal(called.options.credentials, "same-origin");
  assert.equal(called.options.cache, "no-store");
  assert.equal(called.options.headers.authorization, undefined);
  assert.deepEqual(result.data.daily.map(row => [row.date, row.licenseCount]), [["2026-09-15", 195], ["2026-09-16", 43]]);
});

test("a day that cannot be drawn honestly is rejected as a contract failure, not charted", async () => {
  const broken = { ...valid, daily: [{ ...valid.daily[0], pendingMicros: "800000" }] };
  await assert.rejects(getDailyAllocations(async () => envelope(broken)), { code: "DAILY_ALLOCATIONS_INVALID", status: 502 });
  await assert.rejects(getDailyAllocations(async () => envelope({ ...valid, coverage: { ...valid.coverage, state: "partial" } })), { code: "DAILY_ALLOCATIONS_INVALID", status: 502 });
  await assert.rejects(getDailyAllocations(async () => envelope({ ...valid, source: "fixture" })), { code: "DAILY_ALLOCATIONS_INVALID", status: 502 });
});

test("a gated or unavailable allocation read stays a fallback instead of an error", async () => {
  const result = await getDailyAllocations(async () => Response.json({
    version: 1,
    route: ROUTE,
    state: "unavailable",
    reason: "route disabled",
    data: null,
    sources: [{ id: "rewards.allocations", state: "unavailable" }],
  }, { status: 503 }));
  assert.equal(result.state, "unavailable");
  assert.equal(result.data, null);
  await assert.rejects(getDailyAllocations(async () => new Response("nope", { status: 500 })), { code: "BFF_INVALID_JSON" });
});

const batchRow = (date, totalMicros, unlockedMicros, pendingMicros, licenseIds) => ({ date, totalMicros, unlockedMicros, pendingMicros, licenseIds });
const batchCoverage = (overrides = {}) => ({
  state: "building",
  basis: "completedAt-utc-day",
  fetchedAt: "2026-09-16T03:12:00.000Z",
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
  daily: [batchRow("2026-09-15", "434000", "260000", "174000", ["lic-a", "lic-b"])],
  allocationIds: ["alloc-1", "alloc-2"],
  coverage: batchCoverage(),
  ...overrides,
});
const envelopeFor = (data, status = 200) => Response.json({
  version: 1,
  route: ROUTE,
  state: "ok",
  data,
  sources: [{ id: "rewards.allocations", state: "ok" }],
}, { status });
const errorEnvelopeFor = (code, status) => Response.json({ version: 1, error: { code, message: code } }, { status });

test("a walk stops once cached days are behind it instead of reading the whole account", async () => {
  let calls = 0;
  const result = await getDailyAllocations(async () => {
    calls += 1;
    return envelopeFor(batchData({
      daily: [
        batchRow("2026-09-15", "200000", "200000", "0", ["lic-a"]),
        batchRow("2026-09-16", "300000", "300000", "0", ["lic-a", "lic-b"]),
      ],
      allocationIds: ["alloc-1", "alloc-2", "alloc-3"],
      coverage: batchCoverage({ state: "building", nextOffset: 3, allocationCount: 3, oldestDay: "2026-09-15", newestDay: "2026-09-16" }),
    }));
  }, undefined, { stopBefore: "2026-09-16" });
  assert.equal(calls, 1);
  assert.equal(result.data.licensesOnly, true);
  assert.deepEqual(result.data.daily.map(row => [row.date, row.licenseCount]), [["2026-09-16", 2]]);
});

test("a stopped walk still publishes unique licenses for days already fully read", async () => {
  let calls = 0;
  const result = await getDailyAllocations(async () => {
    calls += 1;
    if (calls > 1) return errorEnvelopeFor("DAILY_ALLOCATIONS_TIMEOUT", 504);
    return envelopeFor(batchData({
      daily: [
        batchRow("2026-09-15", "200000", "200000", "0", ["lic-a"]),
        batchRow("2026-09-16", "300000", "300000", "0", ["lic-a", "lic-b"]),
      ],
      allocationIds: ["alloc-1", "alloc-2", "alloc-3"],
      coverage: batchCoverage({ nextOffset: 3, allocationCount: 3, oldestDay: "2026-09-15", newestDay: "2026-09-16" }),
    }));
  });
  assert.equal(result.data.licensesOnly, true);
  assert.deepEqual(result.data.daily.map(row => [row.date, row.licenseCount]), [["2026-09-16", 2]]);
});

test("a batched account is walked to its own last batch before anything is published", async () => {
  const calls = [];
  const pages = [
    batchData(),
    batchData({
      daily: [
        batchRow("2026-09-15", "100000", "100000", "0", ["lic-a"]),
        batchRow("2026-09-16", "204000", "128000", "76000", ["lic-c"]),
      ],
      allocationIds: ["alloc-3", "alloc-4"],
      coverage: batchCoverage({ state: "complete", offset: 2, nextOffset: null, allocationCount: 4 }),
    }),
  ];
  const result = await getDailyAllocations(async (url, options) => {
    calls.push({ url, options });
    return envelopeFor(pages[calls.length - 1]);
  });
  assert.equal(calls.length, 2);
  // The head request carries no query; the follow-up names the exact batch.
  assert.equal(calls[0].url, ROUTE);
  assert.equal(calls[1].url, `${ROUTE}?offset=2&anchor=${ANCHOR}&asOf=2026-09-16T03%3A12%3A00.000Z&pageSize=2`);
  assert.equal(calls[1].options.signal instanceof AbortSignal, true);
  // Only the merged report is published: the transport fields are gone, a
  // license earning twice in one UTC day counts once, and pending is summed
  // once per batch rather than once per drawn segment.
  assert.equal("kind" in result.data, false);
  assert.equal("allocationIds" in result.data, false);
  assert.deepEqual(result.data.daily, [
    { date: "2026-09-15", totalMicros: "534000", unlockedMicros: "360000", pendingMicros: "174000", licenseCount: 2 },
    { date: "2026-09-16", totalMicros: "204000", unlockedMicros: "128000", pendingMicros: "76000", licenseCount: 1 },
  ]);
  assert.deepEqual(result.data.coverage, {
    state: "complete",
    basis: "completedAt-utc-day",
    fetchedAt: "2026-09-16T03:12:00.000Z",
    firstDate: "2026-09-15",
    lastDate: "2026-09-16",
    allocationCount: 4,
  });
});

test("a repeated cursor, a drift, or a duplicated row stops the walk instead of re-reading", async () => {
  const repeated = [];
  await assert.rejects(getDailyAllocations(async () => {
    repeated.push(1);
    return envelopeFor(batchData());
  }), { code: "DAILY_ALLOCATIONS_INVALID", status: 502 });
  // The second batch repeated the first: two requests total, then stop.
  assert.equal(repeated.length, 2);

  const drifted = [];
  await assert.rejects(getDailyAllocations(async () => {
    drifted.push(1);
    return drifted.length === 1
      ? envelopeFor(batchData())
      : envelopeFor(batchData({ allocationIds: ["alloc-3", "alloc-4"], coverage: batchCoverage({ offset: 2, nextOffset: 4, allocationCount: 4, anchor: "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff" }) }));
  }), { code: "DAILY_ALLOCATIONS_INVALID", status: 502 });
  assert.equal(drifted.length, 2);

  const duplicated = [];
  await assert.rejects(getDailyAllocations(async () => {
    duplicated.push(1);
    return duplicated.length === 1
      ? envelopeFor(batchData())
      : envelopeFor(batchData({ allocationIds: ["alloc-1"], coverage: batchCoverage({ state: "complete", offset: 2, nextOffset: null, allocationCount: 3 }) }));
  }), { code: "DAILY_ALLOCATIONS_INVALID", status: 502 });
  assert.equal(duplicated.length, 2);
});

test("a batch that fails or answers without data is an incomplete scan, never a short report", async () => {
  const unavailable = [];
  await assert.rejects(getDailyAllocations(async () => {
    unavailable.push(1);
    return unavailable.length === 1
      ? envelopeFor(batchData())
      : Response.json({ version: 1, route: ROUTE, state: "unavailable", reason: "scan stopped", data: null, sources: [{ id: "rewards.allocations", state: "unavailable" }] }, { status: 503 });
  }), { code: "DAILY_ALLOCATIONS_INCOMPLETE", status: 503 });

  const invalid = [];
  await assert.rejects(getDailyAllocations(async () => {
    invalid.push(1);
    return invalid.length === 1 ? envelopeFor(batchData()) : envelopeFor(batchData({ coverage: batchCoverage({ nextOffset: 2 }) }));
  }), { code: "DAILY_ALLOCATIONS_INVALID", status: 502 });
});

test("a partial envelope around a valid batch stops the walk instead of hiding it", async () => {
  const calls = [];
  await assert.rejects(getDailyAllocations(async () => {
    calls.push(1);
    // The second batch carries a structurally valid, mergeable batch body, but
    // the envelope admits a degraded source. Merging it would republish the walk
    // under the opening envelope's "ok" state.
    return calls.length === 1
      ? envelopeFor(batchData())
      : Response.json({
        version: 1,
        route: ROUTE,
        state: "partial",
        data: batchData({ allocationIds: ["alloc-3", "alloc-4"], coverage: batchCoverage({ state: "complete", offset: 2, nextOffset: null, allocationCount: 4 }) }),
        sources: [{ id: "rewards.allocations", state: "ok" }, { id: "rewards.balance", state: "unavailable" }],
      });
  }), { code: "DAILY_ALLOCATIONS_INCOMPLETE", status: 503 });
  // No further batch is requested and no report is published.
  assert.equal(calls.length, 2);

  // The same rule holds for the opening batch.
  const openingCalls = [];
  await assert.rejects(getDailyAllocations(async () => {
    openingCalls.push(1);
    return Response.json({
      version: 1,
      route: ROUTE,
      state: "partial",
      data: batchData(),
      sources: [{ id: "rewards.allocations", state: "unavailable" }],
    });
  }), { code: "DAILY_ALLOCATIONS_INCOMPLETE", status: 503 });
  assert.equal(openingCalls.length, 1);
});

test("a session that moves mid-walk signs the account out instead of drawing a gap", async () => {
  let calls = 0;
  await assert.rejects(getDailyAllocations(async () => {
    calls += 1;
    // The route refuses a cursor bound to another account, so the walk cannot be
    // continued and nothing is published for the old session.
    return calls === 1 ? envelopeFor(batchData()) : errorEnvelopeFor("SESSION_REQUIRED", 401);
  }), error => error.status === 401);
  assert.equal(calls, 2);
});

test("an aborted account switch stops the walk before the next batch", async () => {
  const controller = new AbortController();
  const calls = [];
  await assert.rejects(getDailyAllocations(async (url, options) => {
    calls.push(url);
    controller.abort();
    return envelopeFor(batchData());
  }, controller.signal), error => error.name === "AbortError");
  // The switch was aborted while the head read was in flight, so the walk never
  // issues the next batch request at all.
  assert.equal(calls.length, 1);
});

test("an exhausted scan budget stops the walk without spending another fetch", async t => {
  const base = Date.parse("2026-09-16T03:12:00.000Z");
  t.mock.timers.enable({ apis: ["Date"], now: base });
  t.after(() => t.mock.timers.reset());
  // The head batch is valid, but the walk's one global deadline is already spent
  // by the time the next batch would be requested: no fetch is issued for it, and
  // the spent budget cannot be bought back with a degenerate minimum timeout.
  const spent = [];
  await assert.rejects(getDailyAllocations(async () => {
    spent.push(1);
    t.mock.timers.setTime(base + 900001);
    return envelopeFor(batchData());
  }), { code: "DAILY_ALLOCATIONS_TIMEOUT", status: 504 });
  assert.equal(spent.length, 1);
  // A retryable code is still not retried once the global budget is gone.
  const retryCalls = [];
  await assert.rejects(getDailyAllocations(async () => {
    retryCalls.push(1);
    t.mock.timers.setTime(base + 2 * 900001);
    return errorEnvelopeFor("DAILY_ALLOCATIONS_ASOF_STALE", 409);
  }), { code: "DAILY_ALLOCATIONS_ASOF_STALE", status: 409 });
  assert.equal(retryCalls.length, 1);
});

test("one drift retry restarts from a fresh head request, and only once", async () => {
  const calls = [];
  const result = await getDailyAllocations(async url => {
    calls.push(url);
    if (calls.length === 2) return errorEnvelopeFor("DAILY_ALLOCATIONS_DRIFT", 409);
    if (calls.length === 3) return envelopeFor(batchData({ coverage: batchCoverage({ state: "complete", nextOffset: null }) }));
    return envelopeFor(batchData());
  });
  assert.deepEqual(calls, [ROUTE, `${ROUTE}?offset=2&anchor=${ANCHOR}&asOf=2026-09-16T03%3A12%3A00.000Z&pageSize=2`, ROUTE]);
  assert.equal(result.data.daily.length, 1);
  // A second drift inside the single retry is final: the walk is not retried again.
  const again = [];
  await assert.rejects(getDailyAllocations(async () => {
    again.push(1);
    return again.length === 2 || again.length === 4 ? errorEnvelopeFor("DAILY_ALLOCATIONS_DRIFT", 409) : envelopeFor(batchData());
  }), { code: "DAILY_ALLOCATIONS_DRIFT", status: 409 });
  assert.equal(again.length, 4);
});

test("a stale read instant restarts the walk once from a fresh head request", async () => {
  const calls = [];
  const result = await getDailyAllocations(async url => {
    calls.push(url);
    if (calls.length === 2) return errorEnvelopeFor("DAILY_ALLOCATIONS_ASOF_STALE", 400);
    if (calls.length === 3) return envelopeFor(batchData({ coverage: batchCoverage({ state: "complete", nextOffset: null }) }));
    return envelopeFor(batchData());
  });
  assert.deepEqual(calls, [
    ROUTE,
    `${ROUTE}?offset=2&anchor=${ANCHOR}&asOf=2026-09-16T03%3A12%3A00.000Z&pageSize=2`,
    ROUTE,
  ]);
  assert.equal(result.data.daily.length, 1);
});

test("an empty batched account still reports one complete zero day at the read's own UTC day", async () => {
  const result = await getDailyAllocations(async () => envelopeFor(batchData({
    daily: [],
    allocationIds: [],
    coverage: batchCoverage({ state: "complete", nextOffset: null, allocationCount: 0 }),
  })));
  assert.deepEqual(result.data.daily, []);
  assert.equal(result.data.coverage.firstDate, "2026-09-16");
  assert.equal(result.data.coverage.lastDate, "2026-09-16");
});

test("a fixture account may still answer the finished report in one shot", async () => {
  const calls = [];
  const result = await getDailyAllocations(async url => {
    calls.push(url);
    return envelopeFor(valid);
  });
  assert.deepEqual(calls, [ROUTE]);
  assert.equal(result.data.daily.length, 2);
});

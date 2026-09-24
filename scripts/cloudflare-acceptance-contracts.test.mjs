import assert from "node:assert/strict";
import test from "node:test";
import { healthyAccountRead, healthyLicenseSearch, waitForHealthyAccountRead } from "./cloudflare-acceptance-contracts.mjs";

const preferences = {
  tenantId: "acct_0123456789abcdef0123456789abcdef",
  rewardReviewEnabled: false,
  messageTriageEnabled: false,
  uptimeThresholdBasisPoints: 9000,
  rewardThresholdMicros: "10000",
  updatedAt: "2026-09-24T09:00:00.000Z",
};

const status = {
  preferences: { ...preferences },
  providerSemanticsVerified: false,
  providerGateCode: "REWARD_PROVIDER_RECORD_SEMANTICS_UNVERIFIED",
  connectionStatus: "connected",
  lastSuccessfulRun: null,
  nextRewardRun: null,
  nextMessageRun: null,
  latestRewardRun: null,
  latestMessageRun: null,
  recentRuns: [],
};

const read = (data, overrides = {}) => ({
  status: 200,
  json: { version: 1, route: "/api/automation/preferences", state: "ok", data, ...overrides },
});
const appRead = (route, data, sourceIds) => ({
  status: 200,
  json: {
    version: 1,
    route,
    state: "ok",
    data,
    sources: sourceIds.map(id => ({ id, state: "ok" })),
  },
});

test("automation preferences acceptance accepts the complete BFF read envelope and data shape", () => {
  assert.equal(healthyAccountRead("/api/automation/preferences", read({ preferences, status })), true);
});

test("automation preferences acceptance validates both preference records", () => {
  for (const invalid of [
    { ...preferences, rewardReviewEnabled: "false" },
    { ...preferences, messageTriageEnabled: 0 },
    { ...preferences, uptimeThresholdBasisPoints: 10_001 },
    { ...preferences, rewardThresholdMicros: "-1" },
    { ...preferences, updatedAt: "invalid" },
    { rewardReviewEnabled: false },
  ]) {
    assert.equal(healthyAccountRead("/api/automation/preferences", read({ preferences: invalid, status })), false);
    assert.equal(healthyAccountRead("/api/automation/preferences", read({ preferences, status: { ...status, preferences: invalid } })), false);
  }
});

test("automation preferences acceptance rejects absent or malformed nested status", () => {
  for (const invalidStatus of [
    null,
    {},
    { ...status, providerSemanticsVerified: "false" },
    { ...status, connectionStatus: "unknown" },
    { ...status, nextMessageRun: "tomorrow" },
    { ...status, recentRuns: {} },
    { ...status, recentRuns: Array(51).fill(null) },
  ]) {
    assert.equal(healthyAccountRead("/api/automation/preferences", read({ preferences, status: invalidStatus })), false);
  }
  assert.equal(healthyAccountRead("/api/automation/preferences", read({ preferences })), false);
  assert.equal(healthyAccountRead("/api/automation/preferences", read(null)), false);
});

test("automation preferences acceptance rejects wrong routes, states and HTTP statuses", () => {
  const valid = read({ preferences, status });
  assert.equal(healthyAccountRead("/api/automation/preferences", { ...valid, status: 204 }), false);
  assert.equal(healthyAccountRead("/api/automation/preferences", { ...valid, json: { ...valid.json, route: "/api/automation/status" } }), false);
  assert.equal(healthyAccountRead("/api/automation/preferences", { ...valid, json: { ...valid.json, state: "partial" } }), false);
  assert.equal(healthyAccountRead("/api/automation/preferences", { ...valid, json: { ...valid.json, sources: "ok" } }), false);
  assert.equal(healthyAccountRead("/api/automation/preferences", { ...valid, json: { ...valid.json, sources: [{ id: "automation.preferences", state: "error" }] } }), false);
  assert.equal(healthyAccountRead("/api/automation/preferences", { status: 200, json: null }), false);
});

test("automation preferences acceptance validates populated nested run records", () => {
  const run = {
    tenantId: preferences.tenantId,
    runId: "run-abc123",
    kind: "message_triage",
    scheduleKey: "manual:message_triage:2026-09-24T09:00:00.000Z",
    reportingDate: null,
    uptimeThresholdBasisPoints: null,
    rewardThresholdMicros: null,
    state: "completed",
    startedBy: "subject-1",
    startedAt: "2026-09-24T09:00:00.000Z",
    updatedAt: "2026-09-24T09:01:00.000Z",
    finishedAt: "2026-09-24T09:01:00.000Z",
    totalLicenses: null,
    evaluatedCount: 0,
    notEvaluatedCount: 0,
    qualifyingCount: 0,
    failureCount: 0,
    errorCode: null,
    sourceRunId: "scan-abc123",
  };
  assert.equal(healthyAccountRead("/api/automation/preferences", read({
    preferences,
    status: { ...status, lastSuccessfulRun: run, latestMessageRun: run, recentRuns: [run], nextMessageRun: "2026-09-24T20:00:00.000Z" },
  })), true);

  for (const malformed of [
    { ...run, state: "unknown" },
    { ...run, evaluatedCount: -1 },
    { ...run, startedAt: "invalid" },
    { ...run, tenantId: undefined },
  ]) {
    assert.equal(healthyAccountRead("/api/automation/preferences", read({ preferences, status: { ...status, latestMessageRun: malformed, recentRuns: [malformed] } })), false);
  }
});

test("bridge-config acceptance validates each chain object instead of only the array", () => {
  const route = "/api/reference/bridge-config";
  const chain = {
    bridgeAddress: "0x1111111111111111111111111111111111111111",
    chainId: 1,
    claimRequired: true,
    licenseAddress: "0x2222222222222222222222222222222222222222",
    name: "Ethereum",
    nodeAddress: "0x3333333333333333333333333333333333333333",
  };
  const valid = appRead(route, { chains: [chain] }, ["bridge.config"]);
  assert.equal(healthyAccountRead(route, valid), true);
  for (const chains of [[null], [{ ...chain, chainId: "1" }], [{ ...chain, claimRequired: 1 }], [{}]]) {
    assert.equal(healthyAccountRead(route, { ...valid, json: { ...valid.json, data: { chains } } }), false);
  }
});

test("dashboard summary acceptance rejects malformed nested values", () => {
  const route = "/api/dashboard/summary";
  const sourceIds = [
    "rewards.balance", "rewards.allocations-summary", "rewards.daily-statistics", "licenses.uno-summary",
    "bridge.transit-assets", "bridge.requests", "rewards.withdrawals", "bridge.config",
  ];
  const data = {
    source: "upstream",
    fetchedAt: "2026-09-24T09:00:00.000Z",
    token: { symbol: null, decimals: 6 },
    balanceMicros: "0",
    pendingMicros: null,
    recordedMicros: "10",
    rewardWindows: { todayMicros: null, thisWeekMicros: "0", last7DaysMicros: "10" },
    daily: [{ date: "2026-09-24", amountMicros: "0", allocationCount: 0 }],
    withdrawals: [{ date: "2026-09-24T08:00:00.000Z", amountMicros: "10", source: "Rewards withdrawal", status: "Completed" }],
    licenseSummary: { totalLicensesCount: 1, activeLicensesCount: 1, leasedLicensesCount: 0, boundLicensesCount: 1, recentlyValidLicensesCount: 1 },
    bridge: { configuredChainCount: 1, transitAssetCount: 1, requestCount: 0 },
  };
  const valid = appRead(route, data, sourceIds);
  assert.equal(healthyAccountRead(route, valid), true);
  for (const malformed of [
    { ...data, token: { ...data.token, decimals: "6" } },
    { ...data, daily: [null] },
    { ...data, withdrawals: [{ ...data.withdrawals[0], amountMicros: {} }] },
    { ...data, licenseSummary: { ...data.licenseSummary, totalLicensesCount: "1" } },
    { ...data, bridge: { ...data.bridge, configuredChainCount: "1" } },
  ]) {
    assert.equal(healthyAccountRead(route, { ...valid, json: { ...valid.json, data: malformed } }), false);
  }
});

test("license list acceptance rejects malformed rows despite a healthy envelope", () => {
  const route = "/api/licenses";
  const sourceIds = ["licenses.groups", "licenses.list", "licenses.ids", "licenses.activation-credits", "licenses.uno-summary"];
  const data = {
    source: "upstream",
    summary: null,
    groups: [],
    licenses: [],
    activationCredits: 0,
    pagination: { page: 1, pageSize: 25, returnedCount: 0, totalCount: 0, nextPage: null, unavailable: false },
  };
  const valid = appRead(route, data, sourceIds);
  assert.equal(healthyAccountRead(route, valid), true);
  assert.equal(healthyAccountRead(route, { ...valid, json: { ...valid.json, data: { ...data, licenses: [null] } } }), false);
  assert.equal(healthyAccountRead(route, { ...valid, json: { ...valid.json, data: { ...data, groups: [{ licenseCount: "0" }] } } }), false);
});

test("account status acceptance permits nullable provider fields but validates nested types", () => {
  const route = "/api/account/status";
  const sourceIds = ["kyc.status", "wallet.settings", "messaging.conversations", "messaging.opt-in"];
  const data = {
    source: "upstream",
    fetchedAt: "2026-09-24T09:00:00.000Z",
    kyc: { status: "pending", verificationType: null, gateEnabled: true, gateBlocked: false, failedAttempts: 0 },
    wallet: null,
    messaging: { conversationCount: 0, unreadCount: 0, lastMessageAt: null },
    optedIn: false,
  };
  const valid = appRead(route, data, sourceIds);
  assert.equal(healthyAccountRead(route, valid), true);
  for (const kyc of [{ ...data.kyc, gateEnabled: "true" }, { ...data.kyc, failedAttempts: -1 }]) {
    assert.equal(healthyAccountRead(route, { ...valid, json: { ...valid.json, data: { ...data, kyc } } }), false);
  }
  assert.equal(healthyAccountRead(route, { ...valid, json: { ...valid.json, data: { ...data, messaging: { ...data.messaging, unreadCount: "0" } } } }), false);
});

test("license index acceptance waits through a valid cold-build progress envelope", async () => {
  const route = "/api/licenses/index";
  let now = Date.now();
  let calls = 0;
  const timestamp = () => new Date(now).toISOString();
  const progress = {
    status: 200,
    json: {
      version: 1,
      route,
      state: "partial",
      data: { source: "upstream", phase: "indexing", indexedCount: 0, providerTotal: 1, indexedAt: null, detailsComplete: false, pollAfterMs: 250, fetchedAt: timestamp() },
      sources: [{ id: "licenses.ids", state: "ok" }, { id: "licenses.list", state: "unavailable", code: "LICENSE_INVENTORY_BUILDING" }],
    },
  };
  const ready = {
    status: 200,
    json: {
      version: 1,
      route,
      state: "ok",
      data: { source: "upstream", phase: "ready", indexedCount: 1, providerTotal: 1, indexedAt: timestamp(), detailsComplete: true, pollAfterMs: null, fetchedAt: timestamp() },
      sources: [{ id: "licenses.ids", state: "ok" }, { id: "licenses.list", state: "ok" }],
    },
  };
  const result = await waitForHealthyAccountRead(route, async () => (++calls === 1 ? progress : ready), {
    timeoutMs: 1_000,
    now: () => now,
    sleep: async ms => { now += ms; },
  });
  assert.equal(result.ready, true);
  assert.equal(result.attempts, 2);
  assert.equal(result.read.json.data.phase, "ready");
});

test("license index readiness polling fails closed for malformed progress or timeout", async () => {
  const route = "/api/licenses/index";
  const timestamp = new Date().toISOString();
  const progress = {
    status: 200,
    json: {
      version: 1,
      route,
      state: "partial",
      data: { source: "upstream", phase: "indexing", indexedCount: 0, providerTotal: null, indexedAt: null, detailsComplete: false, pollAfterMs: 250, fetchedAt: timestamp },
      sources: [{ id: "licenses.ids", state: "ok" }, { id: "licenses.list", state: "unavailable", code: "LICENSE_INVENTORY_BUILDING" }],
    },
  };
  const timedOut = await waitForHealthyAccountRead(route, async () => progress, { timeoutMs: 0, now: () => 10 });
  assert.equal(timedOut.ready, false);
  assert.equal(timedOut.attempts, 1);

  let calls = 0;
  const malformed = { ...progress, json: { ...progress.json, sources: [{ id: "licenses.ids", state: "ok" }, { id: "licenses.list", state: "error" }] } };
  const rejected = await waitForHealthyAccountRead(route, async () => { calls += 1; return malformed; }, { timeoutMs: 10_000 });
  assert.equal(rejected.ready, false);
  assert.equal(rejected.attempts, 1);
  assert.equal(calls, 1, "malformed or failed-source responses are not treated as normal build progress");
});

test("inventory acceptance reconciles rows, indexed count, provider total, and all-count", () => {
  const route = "/api/licenses/inventory";
  const sourceIds = ["licenses.activation-credits", "licenses.groups", "licenses.ids", "licenses.list", "licenses.uno-summary"];
  const indexedAt = new Date().toISOString();
  const data = {
    source: "upstream",
    licenses: [{ id: "license-1" }],
    summary: null,
    groups: [],
    groupsError: null,
    activationCredits: 0,
    providerTotal: 1,
    indexedAt,
    coverage: { state: "complete", indexedCount: 1, providerTotal: 1, indexedAt, detailsComplete: true, metadataComplete: true },
    counts: { all: 1, reporting: 0, leased: 0, bound: 0, flagged: 0, transit: 0 },
    fetchedAt: indexedAt,
  };
  const valid = appRead(route, data, sourceIds);
  assert.equal(healthyAccountRead(route, valid), true);
  const inconsistent = [
    { ...data, coverage: { ...data.coverage, indexedCount: 2 } },
    { ...data, coverage: { ...data.coverage, indexedCount: null } },
    { ...data, providerTotal: 2, coverage: { ...data.coverage, providerTotal: 2 } },
    { ...data, providerTotal: null, coverage: { ...data.coverage, providerTotal: null } },
    { ...data, counts: { ...data.counts, all: 2 } },
    { ...data, counts: { ...data.counts, all: null } },
    { ...data, coverage: { ...data.coverage, metadataComplete: false } },
    { ...data, coverage: { ...data.coverage, metadataComplete: undefined } },
    { ...data, coverage: { ...data.coverage, indexing: { indexedCount: 0, providerTotal: 1 } } },
    { ...data, providerTotal: 2 },
  ];
  for (const malformed of inconsistent) {
    assert.equal(healthyAccountRead(route, { ...valid, json: { ...valid.json, data: malformed } }), false);
  }
});

test("license search acceptance reconciles returned rows and account coverage", () => {
  const route = "/api/licenses/search";
  const indexedAt = new Date().toISOString();
  const data = {
    source: "upstream",
    query: "license-1",
    licenses: [{ id: "license-1" }],
    pagination: { page: 1, pageSize: 20, returnedCount: 1, totalCount: 1, nextPage: null, unavailable: false },
    counts: { all: 1, reporting: 0, leased: 0, bound: 0, flagged: 0, transit: 0 },
    coverage: { state: "complete", indexedCount: 1, providerTotal: 1, indexedAt },
    fetchedAt: indexedAt,
  };
  const valid = appRead(route, data, ["licenses.ids", "licenses.list"]);
  assert.equal(healthyAccountRead(route, valid), true);
  for (const malformed of [
    { ...data, pagination: { ...data.pagination, returnedCount: 0 } },
    { ...data, pagination: { ...data.pagination, totalCount: 0 } },
    { ...data, counts: { ...data.counts, all: 0 } },
    { ...data, coverage: { ...data.coverage, indexedCount: 0 } },
    { ...data, licenses: [] },
  ]) {
    assert.equal(healthyAccountRead(route, { ...valid, json: { ...valid.json, data: malformed } }), false);
  }
  assert.equal(healthyLicenseSearch(valid, "license-1"), true);
  assert.equal(healthyLicenseSearch(valid, "missing-license"), false);
  assert.equal(healthyLicenseSearch(valid, null), false);
});

test("fleet performance acceptance rejects complete coverage with missing rows", () => {
  const route = "/api/statistics/fleet-performance";
  const data = {
    source: "upstream",
    totalLicenses: 1,
    coverage: "complete",
    startedAt: "2026-09-24T09:00:00.000Z",
    fetchedAt: "2026-09-24T09:01:00.000Z",
    rows: [{ licenseId: "license-1", nodeId: "node-1", leased: false, bound: false, flagged: false, uptime7d: null, ups24hMicros: 0, ups7dMicros: 0, ups30dMicros: 0, upsAllMicros: 0 }],
    metadataCoverage: { groups: "complete" },
  };
  const valid = appRead(route, data, ["licenses.ids", "statistics.license-performance"]);
  assert.equal(healthyAccountRead(route, valid), true);
  assert.equal(healthyAccountRead(route, { ...valid, json: { ...valid.json, data: { ...data, totalLicenses: 2 } } }), false);
  assert.equal(healthyAccountRead(route, { ...valid, json: { ...valid.json, data: { ...data, rows: [] } } }), false);
  assert.equal(healthyAccountRead(route, { ...valid, json: { ...valid.json, data: { ...data, rows: [{ ...data.rows[0], licenseId: undefined }] } } }), false);
  assert.equal(healthyAccountRead(route, { ...valid, json: { ...valid.json, data: { ...data, rows: [data.rows[0], data.rows[0]] , totalLicenses: 2 } } }), false);
});

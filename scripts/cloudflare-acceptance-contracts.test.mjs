import assert from "node:assert/strict";
import test from "node:test";
import { healthyAccountRead } from "./cloudflare-acceptance-contracts.mjs";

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

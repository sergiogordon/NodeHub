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

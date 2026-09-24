import { assertAppEnvelope } from "../server/schemas.mjs";
import { LICENSE_DIRECTORY_SNAPSHOT_MAX_AGE_MS } from "../server/license-directory.mjs";

const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
const isNonEmptyString = value => typeof value === "string" && value.length > 0;
const isTimestamp = value => typeof value === "string" && Number.isFinite(Date.parse(value));
const isNullableTimestamp = value => value === null || isTimestamp(value);
const isCount = value => Number.isSafeInteger(value) && value >= 0;
const isNullableCount = value => value === null || isCount(value);
const isBasisPoints = value => Number.isSafeInteger(value) && value >= 0 && value <= 10_000;
const isNullableBasisPoints = value => value === null || isBasisPoints(value);
const isNullableMicros = value => value === null || typeof value === "string" && /^(?:0|[1-9]\d{0,14})$/.test(value);
const RUN_STATES = new Set(["queued", "running", "completed", "partial", "failed", "paused"]);

function isAutomationPreferences(value) {
  return isObject(value)
    && isNonEmptyString(value.tenantId)
    && typeof value.rewardReviewEnabled === "boolean"
    && typeof value.messageTriageEnabled === "boolean"
    && isBasisPoints(value.uptimeThresholdBasisPoints)
    && typeof value.rewardThresholdMicros === "string"
    && /^(?:0|[1-9]\d{0,14})$/.test(value.rewardThresholdMicros)
    && isTimestamp(value.updatedAt);
}

function isAutomationRun(value) {
  return isObject(value)
    && isNonEmptyString(value.tenantId)
    && isNonEmptyString(value.runId)
    && ["reward_review", "message_triage"].includes(value.kind)
    && isNonEmptyString(value.scheduleKey)
    && (value.reportingDate === null || typeof value.reportingDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.reportingDate))
    && isNullableBasisPoints(value.uptimeThresholdBasisPoints)
    && isNullableMicros(value.rewardThresholdMicros)
    && RUN_STATES.has(value.state)
    && isNonEmptyString(value.startedBy)
    && isTimestamp(value.startedAt)
    && isTimestamp(value.updatedAt)
    && isNullableTimestamp(value.finishedAt)
    && isNullableCount(value.totalLicenses)
    && isCount(value.evaluatedCount)
    && isCount(value.notEvaluatedCount)
    && isCount(value.qualifyingCount)
    && isCount(value.failureCount)
    && (value.errorCode === null || typeof value.errorCode === "string")
    && (!Object.hasOwn(value, "sourceRunId") || value.sourceRunId === null || isNonEmptyString(value.sourceRunId));
}

function isNullableAutomationRun(value) {
  return value === null || isAutomationRun(value);
}

function isAutomationStatus(value) {
  return isObject(value)
    && isAutomationPreferences(value.preferences)
    && typeof value.providerSemanticsVerified === "boolean"
    && (value.providerGateCode === null || typeof value.providerGateCode === "string")
    && ["connected", "reconnect_required"].includes(value.connectionStatus)
    && isNullableAutomationRun(value.lastSuccessfulRun)
    && (value.nextRewardRun === null || isTimestamp(value.nextRewardRun))
    && (value.nextMessageRun === null || isTimestamp(value.nextMessageRun))
    && isNullableAutomationRun(value.latestRewardRun)
    && isNullableAutomationRun(value.latestMessageRun)
    && Array.isArray(value.recentRuns)
    && value.recentRuns.length <= 50
    && value.recentRuns.every(isAutomationRun);
}

function isHealthyAutomationPreferences(data) {
  return isObject(data)
    && isAutomationPreferences(data.preferences)
    && isAutomationStatus(data.status);
}

export function healthyAccountRead(path, read) {
  const route = path.split("?", 1)[0];
  const body = read.json;
  if (read.status !== 200 || !validReadEnvelope(route, body)) return false;
  const data = body.data;
  switch (route) {
    case "/api/account/status":
      return ["kyc", "wallet", "messaging", "optedIn"].every(key => Object.hasOwn(data, key));
    case "/api/dashboard/summary":
      return isObject(data.token) && isObject(data.rewardWindows) && Array.isArray(data.daily) && Array.isArray(data.withdrawals) && isObject(data.bridge)
        && ["balanceMicros", "pendingMicros", "recordedMicros"].every(key => Object.hasOwn(data, key));
    case "/api/licenses":
      return Array.isArray(data.licenses) && Array.isArray(data.groups) && Object.hasOwn(data, "summary") && Object.hasOwn(data, "activationCredits") && isObject(data.pagination);
    case "/api/licenses/inventory":
      return Array.isArray(data.licenses) && Array.isArray(data.groups) && isObject(data.coverage)
        && data.coverage.state === "complete" && data.coverage.detailsComplete !== false && freshTimestamp(data.coverage.indexedAt)
        && isObject(data.counts);
    case "/api/licenses/index":
      return data.phase === "ready" && data.detailsComplete === true && Number.isSafeInteger(data.indexedCount) && (data.providerTotal === null || Number.isSafeInteger(data.providerTotal)) && freshTimestamp(data.indexedAt);
    case "/api/licenses/search":
      return Array.isArray(data.licenses) && isObject(data.pagination) && isObject(data.coverage) && data.coverage.state === "complete";
    case "/api/licenses/groups":
      return Array.isArray(data.groups) && isObject(data.coverage) && data.coverage.state === "complete";
    case "/api/rewards/allocations":
      return Array.isArray(data.allocations) && isObject(data.pagination);
    case "/api/rewards/withdrawals":
      return Array.isArray(data.withdrawals) && isObject(data.pagination);
    case "/api/statistics/earning-licenses":
      return data.coverage === "complete" && ["totalLicenses", "last24h", "last7Days", "last30Days"].every(key => Number.isSafeInteger(data[key])) && validTimestamp(data.fetchedAt);
    case "/api/statistics/fleet-performance":
      return data.coverage === "complete" && Number.isSafeInteger(data.totalLicenses) && Array.isArray(data.rows) && validTimestamp(data.fetchedAt);
    case "/api/reference/bridge-config":
      return Array.isArray(data.chains);
    case "/api/reference/kyc-countries":
      return Array.isArray(data.countries);
    case "/api/dashboard-layouts":
      return Number.isSafeInteger(data.revision) && isObject(data.config) && Array.isArray(data.config.dashboards);
    case "/api/automation/status":
      return isAutomationStatus(data);
    case "/api/automation/preferences":
      return isHealthyAutomationPreferences(data);
    case "/api/reward-review/summary":
      return ["openCaseCount", "unreportedCaseCount", "waitingForSupportCount"].every(key => Number.isSafeInteger(data[key])) && typeof data.providerSemanticsVerified === "boolean";
    default:
      return false;
  }
}

const APP_READ_ENVELOPE_ROUTES = new Set([
  "/api/account/status", "/api/dashboard/summary", "/api/licenses", "/api/licenses/inventory", "/api/licenses/index", "/api/licenses/search", "/api/licenses/groups", "/api/rewards/allocations", "/api/rewards/withdrawals", "/api/statistics/earning-licenses", "/api/statistics/fleet-performance", "/api/reference/bridge-config", "/api/reference/kyc-countries",
]);

function validReadEnvelope(route, body) {
  if (!isObject(body) || body.version !== 1 || body.route !== route || body.state !== "ok" || !isObject(body.data)) return false;
  try {
    if (APP_READ_ENVELOPE_ROUTES.has(route)) assertAppEnvelope(route, body);
  } catch {
    return false;
  }
  if (body.sources !== undefined && (!Array.isArray(body.sources) || body.sources.some(source => !isObject(source) || source.state !== "ok"))) return false;
  return true;
}

function validTimestamp(value) {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) && Date.parse(value) <= Date.now() + 60_000;
}

function freshTimestamp(value) {
  return validTimestamp(value) && Date.now() - Date.parse(value) <= LICENSE_DIRECTORY_SNAPSHOT_MAX_AGE_MS;
}

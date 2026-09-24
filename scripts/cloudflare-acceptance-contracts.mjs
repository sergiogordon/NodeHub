import { assertAppEnvelope, assertBridgeConfig, assertKycCountries } from "../server/schemas.mjs";
import { validateLayouts } from "../src/lib/dashboard-schema.mjs";
import { LICENSE_DIRECTORY_SNAPSHOT_MAX_AGE_MS } from "../server/license-directory.mjs";

const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
const isNonEmptyString = value => typeof value === "string" && value.length > 0;
const isTimestamp = value => typeof value === "string" && Number.isFinite(Date.parse(value));
const isNullableTimestamp = value => value === null || isTimestamp(value);
const isCount = value => Number.isSafeInteger(value) && value >= 0;
const isNullableCount = value => value === null || isCount(value);
const isNullableString = value => value === null || typeof value === "string";
const isSource = value => value === "upstream" || value === "synthetic-fixture";
const isBasisPoints = value => Number.isSafeInteger(value) && value >= 0 && value <= 10_000;
const isNullableBasisPoints = value => value === null || isBasisPoints(value);
const isNullableMicros = value => value === null || typeof value === "string" && /^(?:0|[1-9]\d{0,14})$/.test(value);
const RUN_STATES = new Set(["queued", "running", "completed", "partial", "failed", "paused"]);

const isArrayOf = (value, predicate) => Array.isArray(value) && value.every(predicate);
const optional = (value, key, predicate) => !Object.hasOwn(value, key) || predicate(value[key]);

function acceptsSchema(validator, value) {
  try { validator(value); return true; } catch { return false; }
}

function isPageInfo(value) {
  return isObject(value)
    && Number.isSafeInteger(value.page) && value.page >= 1
    && Number.isSafeInteger(value.pageSize) && value.pageSize > 0
    && isNullableCount(value.returnedCount)
    && isNullableCount(value.totalCount)
    && (value.nextPage === null || Number.isSafeInteger(value.nextPage) && value.nextPage >= 1)
    && typeof value.unavailable === "boolean";
}

function isLicenseSummary(value) {
  return value === null || isObject(value)
    && ["totalLicensesCount", "activeLicensesCount", "leasedLicensesCount", "boundLicensesCount", "recentlyValidLicensesCount"].every(key => isCount(value[key]));
}

function isLicenseGroup(value) {
  return isObject(value) && isCount(value.licenseCount)
    && optional(value, "id", isNonEmptyString)
    && optional(value, "name", isNonEmptyString);
}

function isLicenseRecord(value) {
  if (!isObject(value) || !isNonEmptyString(value.id)) return false;
  for (const key of ["alias", "nodeId", "deviceName", "activationStartAt", "activationEndAt", "leaseFrom", "leaseTo", "validationLastSuccessAt", "attestationTier", "flagReason"]) {
    if (!optional(value, key, isNullableString)) return false;
  }
  for (const key of ["isBound", "isLeased", "flagged", "attested", "isOnline", "inTransit"]) {
    if (!optional(value, key, item => item === null || typeof item === "boolean")) return false;
  }
  if (!optional(value, "uptime", item => item === null || typeof item === "number" && Number.isFinite(item))) return false;
  if (!optional(value, "chainId", item => item === null || Number.isSafeInteger(item) && item >= 0)) return false;
  if (!optional(value, "sourcePage", item => Number.isSafeInteger(item) && item >= 1)) return false;
  return optional(value, "distribution", item => item === null || isObject(item)
    && typeof item.unoPercentage === "number" && Number.isFinite(item.unoPercentage)
    && typeof item.uloPercentage === "number" && Number.isFinite(item.uloPercentage)
    && ["active-lease", "license-default"].includes(item.source));
}

function isDirectoryCoverage(value) {
  return isObject(value)
    && value.state === "complete"
    && isNullableCount(value.indexedCount)
    && isNullableCount(value.providerTotal)
    && freshTimestamp(value.indexedAt)
    && optional(value, "strategy", isNonEmptyString)
    && optional(value, "metadataComplete", item => typeof item === "boolean")
    && optional(value, "detailsComplete", item => typeof item === "boolean")
    && optional(value, "indexing", item => isObject(item) && isCount(item.indexedCount) && isNullableCount(item.providerTotal));
}

function isDirectoryCounts(value) {
  return isObject(value)
    && ["all", "reporting", "leased", "bound", "flagged", "transit"].every(key => isNullableCount(value[key]));
}

function isDashboardSummary(value) {
  return isObject(value)
    && isSource(value.source)
    && optional(value, "fetchedAt", isTimestamp)
    && isObject(value.token)
    && isNullableString(value.token.symbol)
    && (value.token.decimals === null || Number.isSafeInteger(value.token.decimals) && value.token.decimals >= 0)
    && isNullableMicros(value.balanceMicros)
    && isNullableMicros(value.pendingMicros)
    && isNullableMicros(value.recordedMicros)
    && isObject(value.rewardWindows)
    && isNullableMicros(value.rewardWindows.todayMicros)
    && isNullableMicros(value.rewardWindows.thisWeekMicros)
    && isNullableMicros(value.rewardWindows.last7DaysMicros)
    && isArrayOf(value.daily, item => isObject(item)
      && typeof item.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(item.date) && Number.isFinite(Date.parse(item.date))
      && isNullableMicros(item.amountMicros)
      && optional(item, "allocationCount", isNullableCount))
    && isArrayOf(value.withdrawals, item => isObject(item)
      && isTimestamp(item.date) && isNullableMicros(item.amountMicros)
      && isNonEmptyString(item.source) && isNonEmptyString(item.status))
    && isLicenseSummary(value.licenseSummary)
    && isObject(value.bridge)
    && isNullableCount(value.bridge.configuredChainCount)
    && isNullableCount(value.bridge.transitAssetCount)
    && isNullableCount(value.bridge.requestCount);
}

function isAccountStatus(value) {
  const optionalNullableString = item => item === null || isNonEmptyString(item);
  const isKyc = item => item === null || isObject(item)
    && ["status", "gateStatus", "reviewState", "verificationType", "createdAt", "updatedAt", "verifiedAt"].every(key => optional(item, key, optionalNullableString))
    && ["isVerified", "isBlocked", "gateEnabled", "gateBlocked"].every(key => optional(item, key, flag => typeof flag === "boolean"))
    && optional(item, "failedAttempts", isCount);
  const isWallet = item => item === null || isObject(item)
    && optional(item, "licenseLeaseDefaultSharePercentage", number => number === null || typeof number === "number" && Number.isFinite(number) && number >= 0 && number <= 100)
    && optional(item, "licenseLeaseDefaultDurationMonths", number => number === null || typeof number === "number" && Number.isFinite(number))
    && optional(item, "licenseLeaseDefaultMinUptimePercentage", number => number === null || typeof number === "number" && Number.isFinite(number) && number >= 0 && number <= 100)
    && optional(item, "licenseMarketplaceOn", flag => typeof flag === "boolean");
  const isMessaging = item => item === null || isObject(item)
    && isCount(item.conversationCount) && isCount(item.unreadCount) && isNullableTimestamp(item.lastMessageAt);
  return isObject(value)
    && isSource(value.source)
    && optional(value, "fetchedAt", isTimestamp)
    && Object.hasOwn(value, "kyc") && isKyc(value.kyc)
    && Object.hasOwn(value, "wallet") && isWallet(value.wallet)
    && Object.hasOwn(value, "messaging") && isMessaging(value.messaging)
    && Object.hasOwn(value, "optedIn") && (value.optedIn === null || typeof value.optedIn === "boolean");
}

function isRewardAllocation(value) {
  return isObject(value)
    && isNonEmptyString(value.id) && isNonEmptyString(value.type)
    && isTimestamp(value.createdAt) && isNullableMicros(value.amountMicros)
    && optional(value, "description", isNullableString)
    && optional(value, "taskKey", isNullableString)
    && optional(value, "completedAt", isNullableTimestamp)
    && optional(value, "availableAt", isNullableTimestamp);
}

function isDashboardWithdrawal(value) {
  return isObject(value) && isTimestamp(value.date) && isNullableMicros(value.amountMicros)
    && isNonEmptyString(value.source) && isNonEmptyString(value.status);
}

function isLicensePerformance(value) {
  return isObject(value)
    && isNonEmptyString(value.licenseId)
    && optional(value, "nodeId", isNonEmptyString)
    && optional(value, "alias", isNullableString)
    && optional(value, "groups", item => item === null || isArrayOf(item, group => isObject(group)
      && isNullableString(group.id) && isNullableString(group.name) && isNullableCount(group.licenseCount)))
    && typeof value.leased === "boolean" && typeof value.bound === "boolean" && typeof value.flagged === "boolean"
    && (value.uptime7d === null || typeof value.uptime7d === "number" && Number.isFinite(value.uptime7d))
    && ["ups24hMicros", "ups7dMicros", "ups30dMicros", "upsAllMicros"].every(key => isCount(value[key]));
}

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
      return isAccountStatus(data);
    case "/api/dashboard/summary":
      return isDashboardSummary(data);
    case "/api/licenses":
      return isSource(data.source)
        && isArrayOf(data.licenses, isLicenseRecord)
        && isArrayOf(data.groups, isLicenseGroup)
        && isLicenseSummary(data.summary)
        && (data.activationCredits === null || isCount(data.activationCredits))
        && isPageInfo(data.pagination);
    case "/api/licenses/inventory":
      return isSource(data.source)
        && isArrayOf(data.licenses, isLicenseRecord)
        && isLicenseSummary(data.summary)
        && isArrayOf(data.groups, isLicenseGroup)
        && optional(data, "groupsError", isNullableString)
        && (data.activationCredits === null || isCount(data.activationCredits))
        && isCount(data.providerTotal)
        && isNullableTimestamp(data.indexedAt)
        && isDirectoryCoverage(data.coverage) && data.coverage.metadataComplete === true && data.coverage.detailsComplete !== false
        && !Object.hasOwn(data.coverage, "indexing")
        && data.providerTotal === data.coverage.providerTotal
        && data.indexedAt === data.coverage.indexedAt
        && isCount(data.coverage.indexedCount) && data.coverage.indexedCount === data.licenses.length
        && data.providerTotal === data.licenses.length
        && isDirectoryCounts(data.counts)
        && isCount(data.counts.all) && data.counts.all === data.licenses.length
        && isTimestamp(data.fetchedAt);
    case "/api/licenses/index":
      return data.phase === "ready" && data.detailsComplete === true
        && isCount(data.indexedCount) && isNullableCount(data.providerTotal)
        && (data.providerTotal === null || data.providerTotal >= data.indexedCount)
        && data.pollAfterMs === null && freshTimestamp(data.indexedAt) && isTimestamp(data.fetchedAt);
    case "/api/licenses/search":
      return isSource(data.source) && typeof data.query === "string"
        && isArrayOf(data.licenses, isLicenseRecord) && isPageInfo(data.pagination)
        && data.pagination.returnedCount === data.licenses.length
        && isCount(data.pagination.totalCount) && data.pagination.totalCount >= data.pagination.returnedCount
        && isDirectoryCounts(data.counts) && isCount(data.counts.all) && data.counts.all >= data.pagination.totalCount
        && isDirectoryCoverage(data.coverage) && isCount(data.coverage.indexedCount)
        && data.coverage.indexedCount >= data.pagination.totalCount && isTimestamp(data.fetchedAt);
    case "/api/licenses/groups":
      return isSource(data.source) && typeof data.query === "string"
        && isArrayOf(data.groups, isLicenseGroup) && isDirectoryCoverage(data.coverage) && isTimestamp(data.fetchedAt);
    case "/api/rewards/allocations":
      return isSource(data.source) && isArrayOf(data.allocations, isRewardAllocation)
        && isPageInfo(data.pagination);
    case "/api/rewards/withdrawals":
      return isSource(data.source) && isArrayOf(data.withdrawals, isDashboardWithdrawal)
        && isPageInfo(data.pagination);
    case "/api/statistics/earning-licenses":
      return isSource(data.source) && data.coverage === "complete" && data.basis === "positive-net-rewards"
        && ["totalLicenses", "last24h", "last7Days", "last30Days"].every(key => isCount(data[key]))
        && isTimestamp(data.startedAt) && isTimestamp(data.fetchedAt)
        && optional(data, "history", rows => isArrayOf(rows, row => isObject(row)
          && typeof row.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(row.date)
          && isTimestamp(row.observedAt)
          && ["totalLicenses", "last24h", "last7Days", "last30Days"].every(key => isCount(row[key]))));
    case "/api/statistics/fleet-performance":
      return isSource(data.source) && data.coverage === "complete" && isCount(data.totalLicenses)
        && isTimestamp(data.startedAt) && isTimestamp(data.fetchedAt)
        && isArrayOf(data.rows, isLicensePerformance)
        && data.rows.length === data.totalLicenses
        && new Set(data.rows.map(row => row.licenseId)).size === data.rows.length
        && optional(data, "metadataCoverage", item => isObject(item)
          && ["complete", "partial"].includes(item.groups) && optional(item, "code", isNonEmptyString));
    case "/api/reference/bridge-config":
      return acceptsSchema(assertBridgeConfig, data);
    case "/api/reference/kyc-countries":
      return acceptsSchema(assertKycCountries, data);
    case "/api/dashboard-layouts":
      return Number.isSafeInteger(data.revision) && data.revision >= 0
        && acceptsSchema(value => validateLayouts(value), data.config)
        && isNullableTimestamp(data.updatedAt) && isNullableString(data.mutationId);
    case "/api/automation/status":
      return isAutomationStatus(data);
    case "/api/automation/preferences":
      return isHealthyAutomationPreferences(data);
    case "/api/reward-review/summary":
      return ["openCaseCount", "unreportedCaseCount", "waitingForSupportCount"].every(key => isCount(data[key]))
        && isNullableAutomationRun(data.latestRun)
        && typeof data.providerSemanticsVerified === "boolean"
        && (data.providerGateCode === null || typeof data.providerGateCode === "string");
    default:
      return false;
  }
}

export function healthyLicenseSearch(read, expectedLicenseId) {
  if (!healthyAccountRead("/api/licenses/search", read)) return false;
  const data = read.json.data;
  return expectedLicenseId === null
    ? data.pagination.totalCount === 0
    : isNonEmptyString(expectedLicenseId) && data.licenses.some(license => license.id === expectedLicenseId);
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

function isExpectedLicenseIndexProgress(path, read) {
  if (path !== "/api/licenses/index" || read?.status !== 200) return false;
  const body = read.json;
  if (!isObject(body) || body.version !== 1 || body.route !== path || body.state !== "partial" || !isObject(body.data)) return false;
  try { assertAppEnvelope(path, body); } catch { return false; }
  const data = body.data;
  const sources = body.sources;
  return data.source === "upstream"
    && data.phase === "indexing"
    && isCount(data.indexedCount)
    && isNullableCount(data.providerTotal)
    && (data.providerTotal === null || data.providerTotal >= data.indexedCount)
    && isNullableTimestamp(data.indexedAt)
    && typeof data.detailsComplete === "boolean"
    && Number.isSafeInteger(data.pollAfterMs) && data.pollAfterMs >= 250 && data.pollAfterMs <= 5000
    && isTimestamp(data.fetchedAt)
    && Array.isArray(sources) && sources.length === 2
    && sources[0].id === "licenses.ids" && sources[0].state === "ok"
    && sources[1].id === "licenses.list"
    && sources[1].state === (data.detailsComplete ? "ok" : "unavailable")
    && (data.detailsComplete || sources[1].code === "LICENSE_INVENTORY_BUILDING");
}

export async function waitForHealthyAccountRead(path, readOnce, {
  timeoutMs = 120_000,
  now = Date.now,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
} = {}) {
  const deadline = now() + timeoutMs;
  let attempts = 0;
  let read = null;
  while (attempts < 1_000) {
    attempts += 1;
    read = await readOnce(path);
    if (healthyAccountRead(path, read)) return { read, attempts, ready: true };
    if (!isExpectedLicenseIndexProgress(path, read)) return { read, attempts, ready: false };
    const remaining = deadline - now();
    if (remaining <= 0) return { read, attempts, ready: false };
    await sleep(Math.min(read.json.data.pollAfterMs, remaining));
  }
  return { read, attempts, ready: false };
}

function validTimestamp(value) {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) && Date.parse(value) <= Date.now() + 60_000;
}

function freshTimestamp(value) {
  return validTimestamp(value) && Date.now() - Date.parse(value) <= LICENSE_DIRECTORY_SNAPSHOT_MAX_AGE_MS;
}

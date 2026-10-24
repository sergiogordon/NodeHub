import { APP_READ_ROUTES } from "./route-registry.mjs";
import { isRequestableLicenseLeaseState } from "./license-pass-provider.mjs";
import { orderMessages } from "./message-context.mjs";

const SOURCE_STATES = new Set(["unverified", "unavailable", "ok", "error"]);
const READ_STATES = new Set(["ok", "partial", "unavailable", "error"]);

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function assertString(value, field) {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`INVALID_SCHEMA_${field.toUpperCase()}`);
  }
}

function assertBoolean(value, field) {
  if (typeof value !== "boolean") throw new Error(`INVALID_SCHEMA_${field.toUpperCase()}`);
}

function assertNumber(value, field) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`INVALID_SCHEMA_${field.toUpperCase()}`);
  }
}

function assertInteger(value, field) {
  if (!Number.isSafeInteger(value)) {
    throw new Error(`INVALID_SCHEMA_${field.toUpperCase()}`);
  }
}

// PostgREST returns int8 money as a decimal string. A safe integer and a
// canonical integer string are the same micros amount; anything else is not.
function assertMicros(value, field) {
  if (Number.isSafeInteger(value)) return;
  if (typeof value === "string" && /^-?\d{1,128}$/.test(value)) return;
  throw new Error(`INVALID_SCHEMA_${field.toUpperCase()}`);
}

function assertPercentage(value, field) {
  assertNumber(value, field);
  if (value < 0 || value > 100) throw new Error(`INVALID_SCHEMA_${field.toUpperCase()}`);
}

function assertNullableString(value, field) {
  if (value !== null) assertString(value, field);
}

function assertNullableNumber(value, field) {
  if (value !== null) assertNumber(value, field);
}

function assertOptionalString(object, field) {
  if (field in object && object[field] !== undefined) assertNullableString(object[field], field);
}

function assertOptionalNumber(object, field) {
  if (field in object && object[field] !== undefined) assertNullableNumber(object[field], field);
}

function assertOptionalPercentage(object, field) {
  if (field in object && object[field] !== undefined && object[field] !== null) assertPercentage(object[field], field);
}

function assertOptionalInteger(object, field) {
  if (field in object && object[field] !== undefined && object[field] !== null) assertInteger(object[field], field);
}

function assertOptionalBoolean(object, field) {
  if (field in object && object[field] !== undefined && object[field] !== null) assertBoolean(object[field], field);
}

function assertObjectArray(value, field) {
  if (!Array.isArray(value) || value.some((item) => !isObject(item))) {
    throw new Error(`INVALID_SCHEMA_${field.toUpperCase()}`);
  }
}

function assertTimestamp(value, field) {
  assertNullableString(value, field);
}

export function assertBridgeConfig(body) {
  if (!isObject(body) || !Array.isArray(body.chains)) throw new Error("INVALID_SCHEMA_BRIDGE_CONFIG");
  for (const chain of body.chains) {
    if (!isObject(chain)) throw new Error("INVALID_SCHEMA_BRIDGE_CHAIN");
    for (const field of ["bridgeAddress", "licenseAddress", "name", "nodeAddress"]) assertString(chain[field], field);
    assertInteger(chain.chainId, "chain_id");
    assertBoolean(chain.claimRequired, "claim_required");
  }
  return body;
}

export function assertKycCountries(body) {
  if (!isObject(body) || !Array.isArray(body.countries)) throw new Error("INVALID_SCHEMA_KYC_COUNTRIES");
  for (const country of body.countries) {
    if (!isObject(country)) throw new Error("INVALID_SCHEMA_COUNTRY");
    assertString(country.code, "country_code");
    assertString(country.name, "country_name");
  }
  return body;
}

export function assertRewardsBalance(body) {
  assertMicros(body, "rewards_balance");
  return body;
}

export function assertRewardsAllocations(body) {
  assertObjectArray(body, "rewards_allocations");
  for (const row of body) {
    assertString(row.id, "allocation_id");
    // Network-observed allocation rows always carry the subject id; the live
    // read additionally enforces that it matches the session subject.
    assertString(row.userId, "allocation_user_id");
    assertString(row.type, "allocation_type");
    assertMicros(row.amountMicros, "allocation_amount_micros");
    assertString(row.createdAt, "allocation_created_at");
    for (const field of ["description", "nodeId", "licenseId", "licenseLeaseId", "taskKey"]) assertOptionalString(row, field);
    for (const field of ["completedAt", "availableAt"]) if (field in row) assertTimestamp(row[field], `allocation_${field}`);
    // The provider emits SQL NULL when an allocation has no task metadata.
    // Preserve that absence while rejecting non-object metadata values.
    if (row.taskMetadata !== undefined && row.taskMetadata !== null && !isObject(row.taskMetadata)) throw new Error("INVALID_SCHEMA_ALLOCATION_TASK_METADATA");
  }
  return body;
}

export function assertRewardsAllocationsSummary(body) {
  if (!Array.isArray(body) || body.length > 1) throw new Error("INVALID_SCHEMA_REWARDS_ALLOCATIONS_SUMMARY");
  for (const row of body) {
    if (!isObject(row)) throw new Error("INVALID_SCHEMA_REWARDS_ALLOCATIONS_SUMMARY_ROW");
    for (const field of ["totalAmountMicros", "last7DaysAmountMicros", "thisWeekAmountMicros", "todayAmountMicros", "pendingAmountMicros"]) {
      assertMicros(row[field], `allocation_summary_${field}`);
    }
  }
  return body;
}

export function assertRewardsWithdrawals(body) {
  assertObjectArray(body, "rewards_withdrawals");
  for (const row of body) {
    assertString(row.id, "withdrawal_id");
    assertString(row.userId, "withdrawal_user_id");
    assertMicros(row.amountMicros, "withdrawal_amount_micros");
    assertBoolean(row.bypassedMinimum, "withdrawal_bypassed_minimum");
    assertString(row.createdAt, "withdrawal_created_at");
    for (const field of ["externalId", "completedAt", "failedAt"]) assertOptionalString(row, field);
    for (const field of ["request", "quote", "settlement"]) {
      if (field in row && row[field] !== null && !isObject(row[field])) throw new Error(`INVALID_SCHEMA_WITHDRAWAL_${field.toUpperCase()}`);
    }
  }
  return body;
}

export function assertDailyStatistics(body) {
  assertObjectArray(body, "daily_statistics");
  for (const row of body) {
    assertString(row.date, "daily_statistic_date");
    assertString(row.bucket, "daily_statistic_bucket");
    assertMicros(row.sumMicros, "daily_statistic_sum_micros");
    assertInteger(row.allocationCount, "daily_statistic_allocation_count");
  }
  return body;
}

export function assertLicenseGroups(body) {
  assertObjectArray(body, "license_groups");
  for (const row of body) {
    assertString(row.id, "license_group_id");
    assertString(row.name, "license_group_name");
    assertInteger(row.licenseCount, "license_group_count");
    if (!Array.isArray(row.licenseIds) || row.licenseIds.some((id) => typeof id !== "string")) throw new Error("INVALID_SCHEMA_LICENSE_GROUP_IDS");
    assertObjectArray(row.licenses, "license_group_licenses");
    assertString(row.createdAt, "license_group_created_at");
    assertString(row.updatedAt, "license_group_updated_at");
  }
  return body;
}

export function assertActivationCreditTransactionsEmpty(body) {
  if (!Array.isArray(body)) throw new Error("INVALID_SCHEMA_ACTIVATION_CREDIT_TRANSACTIONS");
  if (body.length > 0) throw new Error("INVALID_SCHEMA_ACTIVATION_CREDIT_TRANSACTIONS_ROW_SCHEMA_NOT_CAPTURED");
  return body;
}

export function assertLicenseBanListEmpty(body) {
  if (!Array.isArray(body)) throw new Error("INVALID_SCHEMA_LICENSE_BAN_LIST");
  if (body.length > 0) throw new Error("INVALID_SCHEMA_LICENSE_BAN_LIST_ROW_SCHEMA_NOT_CAPTURED");
  return body;
}

export function assertLicenseList(body) {
  assertObjectArray(body, "license_list");
  for (const row of body) {
    assertString(row.id, "license_id");
    assertOptionalString(row, "alias");
    // The provider's own Lease vocabulary, when a row reports one. A value
    // outside the observed set is a contract fault, not a new state to guess at.
    if (row.leaseState !== undefined && row.leaseState !== null && !isRequestableLicenseLeaseState(row.leaseState)) throw new Error("INVALID_SCHEMA_LICENSE_LEASE_STATE");
    for (const field of ["isBound", "attested", "isLeased", "flagged", "isOnline", "inTransit"]) assertOptionalBoolean(row, field);
    for (const field of ["ownerId", "ownerWalletAddress", "nodeId", "leaseId", "leaseUserId", "createdAt", "updatedAt", "deviceName", "activationStartAt", "activationEndAt", "leaseFrom", "leaseTo", "validationLastSuccessAt", "attestationTier", "flagReason"]) assertOptionalString(row, field);
    for (const field of ["leaseSharePercentage", "leaseMinUptimePercentage"]) assertOptionalPercentage(row, field);
    if (row.settings !== undefined && row.settings !== null) {
      if (!isObject(row.settings)) throw new Error("INVALID_SCHEMA_LICENSE_SETTINGS");
      assertOptionalPercentage(row.settings, "leaseDefaultSharePercentage");
      assertOptionalInteger(row.settings, "leaseDefaultDurationMonths");
      assertOptionalPercentage(row.settings, "leaseDefaultMinUptimePercentage");
      assertOptionalBoolean(row.settings, "marketplaceOn");
    }
    assertOptionalInteger(row, "chainId");
    assertOptionalNumber(row, "uptime");
    if (row.uptime != null && (row.uptime < 0 || row.uptime > 1)) throw new Error("INVALID_SCHEMA_LICENSE_UPTIME");
    assertOptionalInteger(row, "totalCount");
  }
  return body;
}

export function assertLicenseAnalyticsByLicense(body) {
  assertObjectArray(body, "license_analytics_by_license");
  for (const row of body) {
    assertString(row.date, "license_analytics_date");
    assertNumber(row.uptime, "license_analytics_uptime");
    if (row.uptime < 0 || row.uptime > 1) throw new Error("INVALID_SCHEMA_LICENSE_ANALYTICS_UPTIME");
  }
  return body;
}

export function assertStatisticsLicenseDaily(body) {
  assertObjectArray(body, "statistics_license_daily");
  for (const row of body) {
    assertString(row.date, "statistics_license_daily_date");
    // The live RPC can return a reward row before an uptime value is reported.
    // Preserve null as unknown; it must never be coerced to zero.
    if (row.uptime !== null) {
      assertNumber(row.uptime, "statistics_license_daily_uptime");
      if (row.uptime < 0 || row.uptime > 1) throw new Error("INVALID_SCHEMA_STATISTICS_LICENSE_DAILY_UPTIME");
    }
    assertMicros(row.sumMicros, "statistics_license_daily_sum_micros");
    assertInteger(row.allocationCount, "statistics_license_daily_allocation_count");
    if (!Array.isArray(row.buckets) || row.buckets.some((bucket) => typeof bucket !== "string")) {
      throw new Error("INVALID_SCHEMA_STATISTICS_LICENSE_DAILY_BUCKETS");
    }
  }
  return body;
}

export function assertStatisticsLicenseEventsEmpty(body) {
  if (!Array.isArray(body)) throw new Error("INVALID_SCHEMA_STATISTICS_LICENSE_EVENTS");
  if (body.length > 0) throw new Error("INVALID_SCHEMA_STATISTICS_LICENSE_EVENTS_ROW_SCHEMA_NOT_CAPTURED");
  return body;
}

export function assertLicenseSettings(body) {
  if (!Array.isArray(body) || body.length > 1) throw new Error("INVALID_SCHEMA_LICENSE_SETTINGS");
  for (const row of body) {
    if (!isObject(row)) throw new Error("INVALID_SCHEMA_LICENSE_SETTINGS_ROW");
    assertString(row.licenseId, "license_settings_license_id");
    assertPercentage(row.leaseDefaultSharePercentage, "license_settings_share_percentage");
    assertInteger(row.leaseDefaultDurationMonths, "license_settings_duration_months");
    assertPercentage(row.leaseDefaultMinUptimePercentage, "license_settings_min_uptime_percentage");
    assertBoolean(row.marketplaceOn, "license_settings_marketplace_on");
  }
  return body;
}

export function assertLeaseDetails(body) {
  if (body === null) return body;
  if (!isObject(body)) throw new Error("INVALID_SCHEMA_LEASE_DETAILS");
  assertTimestamp(body.endAt, "lease_end_at");
  assertTimestamp(body.startAt, "lease_start_at");
  assertString(body.leaseCode, "lease_code");
  assertPercentage(body.sharePercentage, "lease_share_percentage");
  assertPercentage(body.minUptimePercentage, "lease_min_uptime_percentage");
  return body;
}

export function assertLicenseIds(body) {
  assertObjectArray(body, "license_ids");
  for (const row of body) {
    assertString(row.id, "license_id");
    assertNullableString(row.alias, "license_alias");
    for (const field of ["isBound", "isLeased"]) assertBoolean(row[field], `license_${field}`);
    if (row.attested !== null) assertBoolean(row.attested, "license_attested");
    assertOptionalString(row, "attestationTier");
  }
  return body;
}

export function assertScalarNumber(body) {
  assertNumber(body, "scalar_number");
  return body;
}

export function assertLicenseSummary(body) {
  if (!Array.isArray(body) || body.length > 1) throw new Error("INVALID_SCHEMA_LICENSE_SUMMARY");
  for (const row of body) {
    if (!isObject(row)) throw new Error("INVALID_SCHEMA_LICENSE_SUMMARY_ROW");
    for (const field of ["totalLicensesCount", "activeLicensesCount", "leasedLicensesCount", "boundLicensesCount", "recentlyValidLicensesCount"]) {
      assertInteger(row[field], `license_summary_${field}`);
    }
  }
  return body;
}

export function assertKycStatus(body) {
  if (body === null) return body;
  if (!isObject(body)) throw new Error("INVALID_SCHEMA_KYC_STATUS");
  for (const field of ["status", "gateStatus", "reviewState", "verificationType", "failureReason", "createdAt", "updatedAt", "verifiedAt"]) assertOptionalString(body, field);
  for (const field of ["isVerified", "isBlocked", "gateEnabled", "gateBlocked"]) assertOptionalBoolean(body, field);
  for (const field of ["failedAttempts"]) assertOptionalInteger(body, field);
  return body;
}

export function assertWalletSettings(body) {
  if (!Array.isArray(body) || body.length > 1) throw new Error("INVALID_SCHEMA_WALLET_SETTINGS");
  for (const row of body) {
    if (!isObject(row)) throw new Error("INVALID_SCHEMA_WALLET_SETTINGS_ROW");
    assertOptionalString(row, "walletAddress");
    assertOptionalPercentage(row, "licenseLeaseDefaultSharePercentage");
    assertOptionalNumber(row, "licenseLeaseDefaultDurationMonths");
    assertOptionalPercentage(row, "licenseLeaseDefaultMinUptimePercentage");
    assertOptionalBoolean(row, "licenseMarketplaceOn");
  }
  return body;
}

export function assertMessagingConversations(body) {
  assertObjectArray(body, "messaging_conversations");
  for (const row of body) {
    for (const field of ["id", "licenseId", "licenseAlias", "unoUserId", "leaseId", "lastMessageSenderUserId", "lastMessageBody"]) assertOptionalString(row, field);
    for (const field of ["leaseStartAt", "leaseEndAt", "lastMessageAt"]) if (field in row) assertTimestamp(row[field], `conversation_${field}`);
    assertOptionalInteger(row, "unreadCount");
    assertOptionalBoolean(row, "isArchived");
  }
  return body;
}

export function assertMessagingOptIn(body) {
  assertBoolean(body, "messaging_opt_in");
  return body;
}

export function assertMessagingEligibility(body) {
  assertObjectArray(body, "messaging_eligibility");
  for (const row of body) {
    assertBoolean(row.isEligible, "messaging_eligibility_is_eligible");
    assertString(row.reason, "messaging_eligibility_reason");
    for (const field of ["activeLeaseId", "conversationId", "unoUserId", "uloUserId"]) assertOptionalString(row, field);
    for (const field of ["unoOptedIn", "uloOptedIn"]) assertBoolean(row[field], `messaging_eligibility_${field}`);
  }
  return body;
}

export function assertMessagingMassMessageRecipients(body) {
  assertObjectArray(body, "messaging_mass_message_recipients");
  if (body.length > 10_000) throw new Error("INVALID_SCHEMA_MESSAGING_MASS_MESSAGE_RECIPIENTS");
  for (const row of body) {
    assertString(row.licenseId, "mass_message_license_id");
    if (row.licenseAlias !== undefined && row.licenseAlias !== null) assertString(row.licenseAlias, "mass_message_license_alias");
    assertString(row.leaseId, "mass_message_lease_id");
    if (row.conversationId !== undefined && row.conversationId !== null) assertString(row.conversationId, "mass_message_conversation_id");
    assertString(row.uloUserId, "mass_message_ulo_user_id");
  }
  return body;
}

export function assertMessagingConversationForLease(body) {
  if (body === null) return body;
  if (!isObject(body)) throw new Error("INVALID_SCHEMA_MESSAGING_CONVERSATION_FOR_LEASE");
  // The portal RPC represents a lease with no conversation as a composite
  // with every field null, rather than JSON null. Only accept that exact
  // empty shape; partially populated identities must still fail validation.
  const emptyFields = ["id", "leaseId", "unoUserId", "uloUserId", "createdAt", "updatedAt", "unoBlockedAt", "uloBlockedAt", "unoLastReadAt", "uloLastReadAt"];
  if (emptyFields.every(field => Object.hasOwn(body, field) && body[field] === null)
    && Object.keys(body).every(field => emptyFields.includes(field))) return null;
  for (const field of ["id", "leaseId", "unoUserId", "uloUserId"]) assertString(body[field], `conversation_for_lease_${field}`);
  for (const field of ["createdAt", "updatedAt", "unoBlockedAt", "uloBlockedAt", "unoLastReadAt", "uloLastReadAt"]) {
    if (field in body) assertTimestamp(body[field], `conversation_for_lease_${field}`);
  }
  return body;
}

function assertMessageBody(value, field) {
  assertString(value, field);
  if (value.length > 5000 || /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(value)) {
    throw new Error(`INVALID_SCHEMA_${field.toUpperCase()}`);
  }
}

export function assertMessagingConversation(body) {
  if (!isObject(body) || !isObject(body.conversation) || !Array.isArray(body.messages) || body.messages.length > 100) {
    throw new Error("INVALID_SCHEMA_MESSAGING_CONVERSATION");
  }
  const conversation = body.conversation;
  for (const field of ["id", "leaseId", "unoUserId", "uloUserId"]) assertString(conversation[field], `conversation_${field}`);
  for (const field of ["licenseId", "licenseAlias"]) assertOptionalString(conversation, field);
  for (const field of ["createdAt", "updatedAt", "unoBlockedAt", "uloBlockedAt", "unoLastReadAt", "uloLastReadAt"]) {
    if (field in conversation) assertTimestamp(conversation[field], `conversation_${field}`);
  }
  for (const field of ["hasMore", "isArchived", "myOptIn", "theirOptIn"]) assertOptionalBoolean(body, field);
  assertOptionalString(body, "userRole");
  for (const message of body.messages) {
    for (const field of ["id", "sentAt", "senderUserId"]) assertString(message[field], `message_${field}`);
    assertMessageBody(message.body, "message_body");
    if ("readAt" in message) assertTimestamp(message.readAt, "message_read_at");
    if ("conversationId" in message) assertOptionalString(message, "conversationId");
  }
  return body;
}

export function assertMessagingSendResponse(body) {
  if (!isObject(body) || !isObject(body.message)) throw new Error("INVALID_SCHEMA_MESSAGING_SEND_RESPONSE");
  const message = body.message;
  for (const field of ["id", "sentAt", "senderUserId"]) assertString(message[field], `sent_message_${field}`);
  assertMessageBody(message.body, "sent_message_body");
  if ("readAt" in message) assertTimestamp(message.readAt, "sent_message_read_at");
  if ("conversationId" in message) assertOptionalString(message, "conversationId");
  return body;
}

export function assertBridgeTransitAssets(body) {
  assertObjectArray(body, "bridge_transit_assets");
  for (const row of body) {
    assertString(row.kind, "transit_asset_kind");
    assertString(row.id, "transit_asset_id");
    assertOptionalInteger(row, "licenseCount");
  }
  return body;
}

function assertStringOrNumber(value, field) {
  if ((typeof value !== "string" && typeof value !== "number") || (typeof value === "number" && !Number.isFinite(value))) {
    throw new Error(`INVALID_SCHEMA_${field.toUpperCase()}`);
  }
}

export function assertBridgeQuote(body) {
  if (!isObject(body)) throw new Error("INVALID_SCHEMA_BRIDGE_QUOTE");
  assertInteger(body.dstChainId, "bridge_quote_dst_chain_id");
  for (const field of ["gasUnits", "gasPriceWei", "estimatedCostWei", "estimatedOwedWei", "marginBps"]) assertStringOrNumber(body[field], `bridge_quote_${field}`);
  assertString(body.sampledAt, "bridge_quote_sampled_at");
  return body;
}

export function assertBridgeRequests(body) {
  assertObjectArray(body, "bridge_requests");
  for (const row of body) {
    assertString(row.requestId, "bridge_request_id");
    assertString(row.createdAt, "bridge_request_created_at");
    assertString(row.status, "bridge_request_status");
    assertString(row.assetKind, "bridge_request_asset_kind");
    assertInteger(row.licenseCount, "bridge_request_license_count");
    assertInteger(row.srcChainId, "bridge_request_src_chain_id");
    assertInteger(row.dstChainId, "bridge_request_dst_chain_id");
    for (const field of ["srcTxHash", "amountOwedWei"]) assertOptionalString(row, field);
  }
  return body;
}

export function assertIncentivesByHour(body) {
  assertObjectArray(body, "incentives_by_hour");
  for (const row of body) {
    if (!Number.isInteger(row.hourUtc) || row.hourUtc < 0 || row.hourUtc > 23) throw new Error("INVALID_SCHEMA_INCENTIVES_HOUR");
    assertMicros(row.sumMicros, "incentives_sum_micros");
    assertInteger(row.allocationCount, "incentives_allocation_count");
  }
  return body;
}

export function assertWithdrawalsSummary(body) {
  if (!Array.isArray(body) || body.length > 1) throw new Error("INVALID_SCHEMA_WITHDRAWALS_SUMMARY");
  for (const row of body) {
    if (!isObject(row)) throw new Error("INVALID_SCHEMA_WITHDRAWALS_SUMMARY_ROW");
    for (const field of ["withdrawalCount", "pendingCount"]) assertInteger(row[field], `withdrawals_summary_${field}`);
    for (const field of ["totalWithdrawnMicros", "avgWithdrawalMicros", "pendingMicros"]) assertMicros(row[field], `withdrawals_summary_${field}`);
    if (row.lastWithdrawalMicros !== null) assertMicros(row.lastWithdrawalMicros, "withdrawals_summary_lastWithdrawalMicros");
    assertNullableString(row.lastWithdrawalAt, "withdrawals_summary_last_withdrawal_at");
  }
  return body;
}

export function assertFleetSummary(body) {
  if (!Array.isArray(body) || body.length > 1) throw new Error("INVALID_SCHEMA_FLEET_SUMMARY");
  for (const row of body) {
    if (!isObject(row)) throw new Error("INVALID_SCHEMA_FLEET_SUMMARY_ROW");
    for (const field of ["availableToLease", "boundLicenses", "flaggedLicenses", "leased24h", "leasedLicenses", "leasedNotBonded", "totalLicenses"]) assertInteger(row[field], `fleet_${field}`);
    for (const field of ["ups7dMicros", "ups24hMicros", "ups30dMicros"]) assertMicros(row[field], `fleet_${field}`);
    for (const field of ["avgUptime", "bestUptime", "worstUptime"]) {
      if (typeof row[field] === "string") {
        if (!/^(?:0|1|0?\.\d+)$/.test(row[field])) throw new Error("INVALID_SCHEMA_FLEET_UPTIME");
        continue;
      }
      assertNullableNumber(row[field], `fleet_${field}`);
      if (row[field] !== null && (row[field] < 0 || row[field] > 1)) throw new Error("INVALID_SCHEMA_FLEET_UPTIME");
    }
  }
  return body;
}

export function assertLicensePerformance(body) {
  assertObjectArray(body, "license_performance");
  for (const row of body) {
    assertString(row.licenseId, "license_performance_licenseId");
    assertOptionalString(row, "alias");
    assertString(row.nodeId, "license_performance_nodeId");
    // Group membership is optional metadata on the row, so an omitted or null
    // column stays a projection-time "unavailable" instead of failing the whole
    // performance read. A present value that is not a list is still a fault.
    if (row.groups !== undefined && row.groups !== null && !Array.isArray(row.groups)) throw new Error("INVALID_SCHEMA_LICENSE_PERFORMANCE_GROUPS");
    for (const field of ["leased", "bound", "flagged"]) assertBoolean(row[field], `license_performance_${field}`);
    if (typeof row.uptime7d === "string") {
      if (!/^(?:0|1|0?\.\d+)$/.test(row.uptime7d)) throw new Error("INVALID_SCHEMA_LICENSE_PERFORMANCE_UPTIME7D");
    } else assertNullableNumber(row.uptime7d, "license_performance_uptime7d");
    assertInteger(row.totalCount, "license_performance_totalCount");
    for (const field of ["ups24hMicros", "ups7dMicros", "ups30dMicros", "upsAllMicros"]) assertMicros(row[field], `license_performance_${field}`);
  }
  return body;
}

export const OBSERVED_ROUTE_VALIDATORS = Object.freeze({
  "rewards.balance": assertRewardsBalance,
  "rewards.allocations": assertRewardsAllocations,
  "rewards.allocations-summary": assertRewardsAllocationsSummary,
  "rewards.withdrawals": assertRewardsWithdrawals,
  "rewards.daily-statistics": assertDailyStatistics,
  "statistics.incentives-by-hour": assertIncentivesByHour,
  "statistics.withdrawals-summary": assertWithdrawalsSummary,
  "statistics.fleet-summary": assertFleetSummary,
  "statistics.license-performance": assertLicensePerformance,
  "statistics.license-daily": assertStatisticsLicenseDaily,
  "statistics.license-events": assertStatisticsLicenseEventsEmpty,
  "licenses.groups": assertLicenseGroups,
  "licenses.activation-credit-transactions": assertActivationCreditTransactionsEmpty,
  "licenses.ban-list": assertLicenseBanListEmpty,
  "licenses.list": assertLicenseList,
  "license.analytics-by-license": assertLicenseAnalyticsByLicense,
  "licenses.settings": assertLicenseSettings,
  "lease.id-by-license": assertLeaseDetails,
  "licenses.ids": assertLicenseIds,
  "licenses.activation-credits": assertScalarNumber,
  "licenses.uno-summary": assertLicenseSummary,
  "kyc.status": assertKycStatus,
  "wallet.settings": assertWalletSettings,
  "messaging.conversations": assertMessagingConversations,
  "messaging.conversation": assertMessagingConversation,
  "messaging.conversation-for-lease": assertMessagingConversationForLease,
  "messaging.eligibility": assertMessagingEligibility,
  "messaging.massMessageRecipients": assertMessagingMassMessageRecipients,
  "messaging.opt-in": assertMessagingOptIn,
  "bridge.transit-assets": assertBridgeTransitAssets,
  "bridge.quote": assertBridgeQuote,
  "bridge.requests": assertBridgeRequests,
  "licenses.active-leases-by-ulo": assertScalarNumber,
});

export function assertObservedRouteShape(routeId, body) {
  const validator = OBSERVED_ROUTE_VALIDATORS[routeId];
  if (!validator) throw new Error("OBSERVED_ROUTE_SCHEMA_NOT_CAPTURED");
  return validator(body);
}

export function normalizeKycStatus(body) {
  assertKycStatus(body);
  if (body === null) return null;
  const result = {};
  // Failure text can contain provider-specific or identity-bearing detail.
  // Keep the dashboard contract to bounded status/timestamp fields only.
  for (const field of ["status", "gateStatus", "reviewState", "verificationType", "createdAt", "updatedAt", "verifiedAt", "isVerified", "isBlocked", "gateEnabled", "gateBlocked", "failedAttempts"]) {
    if (body[field] !== undefined) result[field] = body[field];
  }
  return result;
}

export function normalizeWalletSettings(body) {
  assertWalletSettings(body);
  const row = body[0];
  if (!row) return null;
  const result = {};
  for (const field of ["licenseLeaseDefaultSharePercentage", "licenseLeaseDefaultDurationMonths", "licenseLeaseDefaultMinUptimePercentage", "licenseMarketplaceOn"]) {
    if (row[field] !== undefined) result[field] = row[field];
  }
  return result;
}

export function normalizeLicenseAnalyticsByLicense(body) {
  assertLicenseAnalyticsByLicense(body);
  return body.map(({ date, uptime }) => ({ date, uptime }));
}

export function normalizeLicenseSettings(body) {
  assertLicenseSettings(body);
  const row = body[0];
  if (!row) return null;
  return {
    leaseDefaultSharePercentage: row.leaseDefaultSharePercentage,
    leaseDefaultDurationMonths: row.leaseDefaultDurationMonths,
    leaseDefaultMinUptimePercentage: row.leaseDefaultMinUptimePercentage,
    marketplaceOn: row.marketplaceOn,
  };
}

export function normalizeLeaseDetails(body) {
  assertLeaseDetails(body);
  if (body === null) return null;
  return {
    endAt: body.endAt,
    startAt: body.startAt,
    sharePercentage: body.sharePercentage,
    minUptimePercentage: body.minUptimePercentage,
  };
}

export function normalizeMessagingConversations(body) {
  assertMessagingConversations(body);
  return body.map((row) => ({
    ...(row.isArchived !== undefined ? { isArchived: row.isArchived } : {}),
    ...(row.unreadCount !== undefined ? { unreadCount: row.unreadCount } : {}),
    ...(row.lastMessageAt !== undefined ? { lastMessageAt: row.lastMessageAt } : {}),
  }));
}

export function normalizeMessagingSummary(body) {
  assertMessagingConversations(body);
  let unreadCount = 0;
  let lastMessageAt = null;
  for (const row of body) {
    if (row.unreadCount !== undefined) unreadCount += row.unreadCount;
    if (row.lastMessageAt && (!lastMessageAt || row.lastMessageAt > lastMessageAt)) lastMessageAt = row.lastMessageAt;
  }
  return { conversationCount: body.length, unreadCount, lastMessageAt };
}

export function normalizeMessagingEligibility(body) {
  assertMessagingEligibility(body);
  return body.map((row) => ({
    isEligible: row.isEligible,
    reason: row.reason,
    ...(row.unoOptedIn !== undefined ? { unoOptedIn: row.unoOptedIn } : {}),
    ...(row.uloOptedIn !== undefined ? { uloOptedIn: row.uloOptedIn } : {}),
  }));
}

export function normalizeMessagingConversationForLease(body) {
  body = assertMessagingConversationForLease(body);
  if (body === null) return null;
  const result = {};
  for (const field of ["createdAt", "updatedAt", "unoBlockedAt", "uloBlockedAt", "unoLastReadAt", "uloLastReadAt"]) {
    if (field in body) result[field] = body[field];
  }
  return result;
}

export function normalizeMessagingConversation(body, { licenseId, leaseId, subjectId } = {}) {
  assertMessagingConversation(body);
  const conversation = body.conversation;
  if (leaseId !== undefined && conversation.leaseId !== leaseId) throw new Error("MESSAGING_LEASE_MISMATCH");
  if (licenseId !== undefined && conversation.licenseId !== undefined && conversation.licenseId !== null && conversation.licenseId !== licenseId) {
    throw new Error("MESSAGING_LICENSE_MISMATCH");
  }
  if (subjectId !== undefined && conversation.unoUserId !== subjectId) throw new Error("UPSTREAM_SUBJECT_MISMATCH");
  if (body.userRole !== undefined && body.userRole !== "uno") throw new Error("MESSAGING_ROLE_MISMATCH");
  const messages = orderMessages(body.messages.map((message) => {
    if (!Number.isFinite(Date.parse(message.sentAt))) throw new Error("MESSAGING_MESSAGE_TIME_INVALID");
    if (message.conversationId !== undefined && message.conversationId !== null && message.conversationId !== conversation.id) {
      throw new Error("MESSAGING_CONVERSATION_MESSAGE_MISMATCH");
    }
    if (message.senderUserId !== conversation.unoUserId && message.senderUserId !== conversation.uloUserId) {
      throw new Error("MESSAGING_SENDER_MISMATCH");
    }
    const isMine = subjectId === undefined ? false : message.senderUserId === subjectId;
    return {
      id: message.id,
      body: message.body,
      sentAt: message.sentAt,
      readAt: message.readAt ?? null,
      isMine,
      // An omitted readAt is not the same thing as an unread message. Keep
      // that distinction visible so the UI does not invent unread state.
      readState: !Object.hasOwn(message, "readAt") ? "unknown" : message.readAt === null ? "unread" : "read",
    };
  }));
  const unreadCount = messages.some((message) => message.readState === "unknown")
    ? null
    : messages.filter((message) => !message.isMine && message.readState === "unread").length;
  return {
    createdAt: conversation.createdAt ?? null,
    updatedAt: conversation.updatedAt ?? null,
    isArchived: body.isArchived ?? null,
    myOptIn: body.myOptIn ?? null,
    theirOptIn: body.theirOptIn ?? null,
    hasMore: body.hasMore ?? null,
    unreadCount,
    messages,
  };
}

export function normalizeRewardsWithdrawals(body) {
  assertRewardsWithdrawals(body);
  return body.map((row) => {
    const result = { id: row.id, amountMicros: row.amountMicros, bypassedMinimum: row.bypassedMinimum, createdAt: row.createdAt };
    for (const field of ["completedAt", "failedAt"]) if (row[field] !== undefined) result[field] = row[field];
    return result;
  });
}

export function normalizeBridgeRequests(body) {
  assertBridgeRequests(body);
  return body.map((row) => {
    const result = {
      requestId: row.requestId,
      createdAt: row.createdAt,
      status: row.status,
      assetKind: row.assetKind,
      licenseCount: row.licenseCount,
      srcChainId: row.srcChainId,
      dstChainId: row.dstChainId,
    };
    if (row.amountOwedWei !== undefined) result.amountOwedWei = row.amountOwedWei;
    return result;
  });
}

/**
 * Stable application envelope. This validates our BFF boundary without
 * pretending that any upstream payload schema has been discovered yet.
 */
export function assertAppEnvelope(pathname, body) {
  if (!isObject(body)) throw new Error("INVALID_SCHEMA_ROOT");
  if (body.version !== 1) throw new Error("INVALID_SCHEMA_VERSION");
  if (body.route !== pathname) throw new Error("INVALID_SCHEMA_ROUTE_MISMATCH");
  if (!READ_STATES.has(body.state)) throw new Error("INVALID_SCHEMA_STATE");

  const definition = APP_READ_ROUTES[pathname];
  if (!definition) throw new Error("INVALID_SCHEMA_ROUTE");
  if (!Array.isArray(body.sources) || body.sources.length !== definition.sources.length) {
    throw new Error("INVALID_SCHEMA_SOURCES");
  }

  const sourceIds = new Set();
  for (const [index, source] of body.sources.entries()) {
    if (!isObject(source)) throw new Error("INVALID_SCHEMA_SOURCE");
    assertString(source.id, "source_id");
    if (source.id !== definition.sources[index] || sourceIds.has(source.id)) {
      throw new Error("INVALID_SCHEMA_SOURCE_MAPPING");
    }
    sourceIds.add(source.id);
    if (!SOURCE_STATES.has(source.state)) throw new Error("INVALID_SCHEMA_SOURCE_STATE");
  }

  if (body.state === "ok" && body.data === null) {
    throw new Error("INVALID_SCHEMA_OK_DATA");
  }
  if (body.state === "partial" && body.data === null) {
    throw new Error("INVALID_SCHEMA_PARTIAL_DATA");
  }
  if (body.state === "unavailable" && body.data !== null) {
    throw new Error("INVALID_SCHEMA_UNAVAILABLE_DATA");
  }
  if (body.state === "error" && body.data !== null) {
    throw new Error("INVALID_SCHEMA_ERROR_DATA");
  }
  return body;
}

export function unavailableResponse(pathname, reason = "upstream_contract_unverified") {
  const definition = APP_READ_ROUTES[pathname];
  if (!definition) throw new Error("INVALID_SCHEMA_ROUTE");

  const body = {
    version: 1,
    route: pathname,
    state: "unavailable",
    reason,
    data: null,
    sources: definition.sources.map((id) => ({ id, state: "unverified" })),
  };

  return assertAppEnvelope(pathname, body);
}

export function availableResponse(pathname, sourceId, data) {
  if (sourceId === "bridge.config") assertBridgeConfig(data);
  if (sourceId === "kyc.countries") assertKycCountries(data);

  const definition = APP_READ_ROUTES[pathname];
  if (!definition || definition.sources.length !== 1 || definition.sources[0] !== sourceId) {
    throw new Error("INVALID_SCHEMA_SOURCE_MAPPING");
  }

  return assertAppEnvelope(pathname, {
    version: 1,
    route: pathname,
    state: "ok",
    data,
    sources: [{ id: sourceId, state: "ok" }],
  });
}

export function healthResponse(mode) {
  return {
    version: 1,
    status: "ok",
    service: "unetwork-uno-dashboard-bff",
    mode,
    upstream: mode === "live" ? "session-required" : "disabled-until-contract-verification",
  };
}

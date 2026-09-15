/**
 * Request/response contracts for captured authenticated reads.
 *
 * These contracts are intentionally separate from the route registry's
 * enablement flag. A contract can be complete enough for fixture testing
 * while its general registry route remains disabled. A separate explicit
 * allowlist in live-data.mjs supports authenticated loopback integration.
 */

import {
  assertBridgeQuote,
  assertBridgeRequests,
  assertBridgeTransitAssets,
  assertDailyStatistics,
  assertFleetSummary,
  assertIncentivesByHour,
  assertLeaseDetails,
  assertLicenseAnalyticsByLicense,
  assertKycStatus,
  assertLicenseGroups,
  assertLicenseIds,
  assertLicenseList,
  assertLicenseSettings,
  assertLicenseSummary,
  assertLicensePerformance,
  assertMessagingConversation,
  assertMessagingConversationForLease,
  assertMessagingConversations,
  assertMessagingEligibility,
  assertMessagingOptIn,
  assertRewardsAllocations,
  assertRewardsAllocationsSummary,
  assertRewardsBalance,
  assertRewardsWithdrawals,
  assertScalarNumber,
  assertActivationCreditTransactionsEmpty,
  assertLicenseBanListEmpty,
  assertStatisticsLicenseDaily,
  assertStatisticsLicenseEventsEmpty,
  assertWalletSettings,
  assertWithdrawalsSummary,
} from "./schemas.mjs";

const JSON_HEADERS = Object.freeze({ "content-type": "application/json" });

function jsonRequest(body) {
  return Object.freeze({
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
  });
}

function emptyRequest() {
  return jsonRequest({});
}

function pagedRequest({ skip = 0, take = 20 } = {}) {
  if (!Number.isSafeInteger(skip) || skip < 0 || skip > 100000 || !Number.isSafeInteger(take) || take < 1 || take > 100) throw new Error("UPSTREAM_PAGINATION_INVALID");
  return jsonRequest({ skip, take });
}

function pendingAllocationsRequest({ skip = 0, take = 20 } = {}) {
  const request = JSON.parse(pagedRequest({ skip, take }).body);
  return jsonRequest({ ...request, isCompleted: false });
}

// The license list is the second paged read whose page size is a variable
// rather than a captured constant: the directory index probes for the largest
// page the provider actually honors, so the shared 100-row `pagedRequest`
// ceiling would silently cap that probe and waste it. The bound stays explicit
// and finite; it only has to admit the directory's own probe size. The body and
// the skip/take invariant are exactly the captured ones. Every other paged
// route keeps the captured contract unchanged.
export const MAX_LICENSE_LIST_PAGE_SIZE = 1000;
function licenseListRequest({ skip = 0, take = 20, licenseId, search, isLeased, isBound } = {}) {
  // Exact single-license shape used by the public portal's getLicense method.
  // The selected record is still checked against membership and owner wallet.
  if (licenseId !== undefined) {
    if (typeof licenseId !== "string" || !/^[A-Za-z0-9_-]{1,180}$/.test(licenseId)) throw new Error("UPSTREAM_LICENSE_SELECTOR_INVALID");
    return jsonRequest({ role: "uno", licenseId, skip: 0, take: 1 });
  }
  if (search !== undefined && (typeof search !== "string" || !search.trim() || search.length > 120 || /[\u0000-\u001F\u007F]/.test(search))) throw new Error("UPSTREAM_SEARCH_INVALID");
  for (const value of [isLeased, isBound]) if (value !== undefined && typeof value !== "boolean") throw new Error("UPSTREAM_FILTER_INVALID");
  if (!Number.isSafeInteger(skip) || skip < 0 || skip > 100000 || !Number.isSafeInteger(take) || take < 1 || take > MAX_LICENSE_LIST_PAGE_SIZE) throw new Error("UPSTREAM_PAGINATION_INVALID");
  if (skip % take !== 0) throw new Error("UPSTREAM_PAGINATION_INVALID");
  return jsonRequest({ role: "uno", page: skip / take + 1, pageSize: take, enabled: true, skip, take,
    ...(search !== undefined ? { search: search.trim() } : {}),
    ...(isLeased !== undefined ? { isLeased } : {}),
    ...(isBound !== undefined ? { isBound } : {}),
  });
}

// The performance table is the one paged read whose page size is a variable
// rather than a captured constant: the fleet scan probes for the largest page
// the provider actually honors, so the shared 100-row `pagedRequest` ceiling
// would silently cap every scan at 100 rows and waste the probe. The bound
// stays explicit and finite; it only has to admit the scan's own probe size.
// Every other paged route keeps the captured contract unchanged.
export const MAX_PERFORMANCE_PAGE_SIZE = 1000;
function performanceRequest({ skip = 0, take = 25 } = {}) {
  if (!Number.isSafeInteger(skip) || skip < 0 || skip > 100000 || !Number.isSafeInteger(take) || take < 1 || take > MAX_PERFORMANCE_PAGE_SIZE) throw new Error("UPSTREAM_PAGINATION_INVALID");
  return jsonRequest({ sort: "ups_all", dir: "desc", ungrouped: false, pageLimit: take, pageOffset: skip });
}

function requireEndDate(query = {}) {
  if (typeof query.endDate !== "string" || query.endDate.length === 0) {
    throw new Error("UPSTREAM_QUERY_PARAMETER_REQUIRED_ENDDATE");
  }
  return query.endDate;
}

function requireText(value, field) {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`UPSTREAM_REQUEST_PARAMETER_REQUIRED_${field.toUpperCase()}`);
  }
  return value;
}

function requireQueryText(query = {}, field) {
  return requireText(query[field], field);
}

function licenseAnalyticsRequest({ licenseId, query = {} } = {}) {
  return jsonRequest({
    licenseId: requireText(licenseId, "license_id"),
    startDate: requireQueryText(query, "startDate"),
    endDate: requireQueryText(query, "endDate"),
  });
}

function licenseIdRequest({ licenseId } = {}) {
  return jsonRequest({ licenseId: requireText(licenseId, "license_id") });
}

function licenseEventsRequest({ licenseId, day } = {}) {
  return jsonRequest({
    licenseId: requireText(licenseId, "license_id"),
    day: requireText(day, "day"),
  });
}

function leaseIdByLicenseRequest({ licenseId } = {}) {
  return jsonRequest({ licenseid: requireText(licenseId, "license_id") });
}

function activeLeasesByUloRequest({ uloUserId } = {}) {
  return jsonRequest({ uloUserId: requireText(uloUserId, "ulo_user_id") });
}

function messagingEligibilityRequest({ licenseId, role } = {}) {
  return jsonRequest({
    p_license_id: requireText(licenseId, "license_id"),
    p_role: requireText(role, "role"),
  });
}

function messagingConversationForLeaseRequest({ leaseId } = {}) {
  return jsonRequest({ p_lease_id: requireText(leaseId, "lease_id") });
}

function messagingConversationRequest({ conversationId, take = 100 } = {}) {
  if (!Number.isSafeInteger(take) || take < 1 || take > 100) throw new Error("UPSTREAM_MESSAGING_TAKE_INVALID");
  return jsonRequest({ p_conversation_id: requireText(conversationId, "conversation_id"), p_take: take });
}

function bridgeTransitRequest({ owner } = {}) {
  if (!owner) throw new Error("UPSTREAM_OWNER_MUST_BE_DERIVED_FROM_SESSION");
  return jsonRequest({ p_wallet_address: owner, p_chain_id: 1 });
}

/**
 * The manifest covers the captured non-auth RPC/function reads with a
 * structural fixture, including explicit empty-only captures. It does not
 * enable any of them.
 */
export const AUTHENTICATED_READ_CONTRACTS = Object.freeze({
  "rewards.balance": Object.freeze({ method: "POST", readOnly: true, buildRequest: emptyRequest, validate: assertRewardsBalance }),
  "rewards.allocations": Object.freeze({ method: "POST", readOnly: true, buildRequest: pagedRequest, validate: assertRewardsAllocations }),
  "rewards.pending-allocations": Object.freeze({ method: "POST", readOnly: true, buildRequest: pendingAllocationsRequest, validate: assertRewardsAllocations }),
  "rewards.allocations-summary": Object.freeze({ method: "POST", readOnly: true, buildRequest: emptyRequest, validate: assertRewardsAllocationsSummary }),
  "rewards.withdrawals": Object.freeze({ method: "POST", readOnly: true, buildRequest: pagedRequest, validate: assertRewardsWithdrawals }),
  "rewards.daily-statistics": Object.freeze({ method: "POST", readOnly: true, buildRequest: () => jsonRequest({ scope: "all" }), validate: assertDailyStatistics }),
  "statistics.incentives-by-hour": Object.freeze({ method: "POST", readOnly: true, buildRequest: ({ query } = {}) => jsonRequest({ endDate: requireEndDate(query), scope: "all" }), validate: assertIncentivesByHour }),
  "statistics.withdrawals-summary": Object.freeze({ method: "POST", readOnly: true, buildRequest: emptyRequest, validate: assertWithdrawalsSummary }),
  "statistics.fleet-summary": Object.freeze({ method: "POST", readOnly: true, buildRequest: emptyRequest, validate: assertFleetSummary }),
  "statistics.license-performance": Object.freeze({ method: "POST", readOnly: true, buildRequest: performanceRequest, validate: assertLicensePerformance }),
  "statistics.license-daily": Object.freeze({ method: "POST", readOnly: true, buildRequest: licenseAnalyticsRequest, validate: assertStatisticsLicenseDaily }),
  "statistics.license-events": Object.freeze({ method: "POST", readOnly: true, buildRequest: licenseEventsRequest, validate: assertStatisticsLicenseEventsEmpty }),
  "license.analytics-by-license": Object.freeze({ method: "POST", readOnly: true, buildRequest: licenseAnalyticsRequest, validate: assertLicenseAnalyticsByLicense }),
  "lease.id-by-license": Object.freeze({ method: "POST", readOnly: true, buildRequest: leaseIdByLicenseRequest, validate: assertLeaseDetails }),
  "licenses.groups": Object.freeze({ method: "POST", readOnly: true, buildRequest: emptyRequest, validate: assertLicenseGroups }),
  "licenses.list": Object.freeze({ method: "POST", readOnly: true, buildRequest: licenseListRequest, validate: assertLicenseList }),
  "licenses.settings": Object.freeze({ method: "POST", readOnly: true, buildRequest: licenseIdRequest, validate: assertLicenseSettings }),
  "licenses.ids": Object.freeze({ method: "POST", readOnly: true, buildRequest: emptyRequest, validate: assertLicenseIds }),
  "licenses.activation-credits": Object.freeze({ method: "POST", readOnly: true, buildRequest: emptyRequest, validate: assertScalarNumber }),
  "licenses.activation-credit-transactions": Object.freeze({ method: "POST", readOnly: true, buildRequest: pagedRequest, validate: assertActivationCreditTransactionsEmpty }),
  "licenses.ban-list": Object.freeze({ method: "POST", readOnly: true, buildRequest: () => jsonRequest({ p_page: 1, p_page_size: 20, p_sort_order: "desc" }), validate: assertLicenseBanListEmpty }),
  "licenses.uno-summary": Object.freeze({ method: "POST", readOnly: true, buildRequest: emptyRequest, validate: assertLicenseSummary }),
  "kyc.status": Object.freeze({ method: "POST", readOnly: true, buildRequest: emptyRequest, validate: assertKycStatus }),
  "wallet.settings": Object.freeze({ method: "POST", readOnly: true, buildRequest: emptyRequest, validate: assertWalletSettings }),
  "messaging.conversations": Object.freeze({ method: "POST", readOnly: true, buildRequest: emptyRequest, validate: assertMessagingConversations }),
  "messaging.conversation": Object.freeze({ method: "POST", readOnly: true, buildRequest: messagingConversationRequest, validate: assertMessagingConversation }),
  "messaging.conversation-for-lease": Object.freeze({ method: "POST", readOnly: true, buildRequest: messagingConversationForLeaseRequest, validate: assertMessagingConversationForLease }),
  "messaging.eligibility": Object.freeze({ method: "POST", readOnly: true, buildRequest: messagingEligibilityRequest, validate: assertMessagingEligibility }),
  "messaging.opt-in": Object.freeze({ method: "POST", readOnly: true, buildRequest: emptyRequest, validate: assertMessagingOptIn }),
  "licenses.active-leases-by-ulo": Object.freeze({ method: "POST", readOnly: true, buildRequest: activeLeasesByUloRequest, validate: assertScalarNumber }),
  "bridge.transit-assets": Object.freeze({ method: "POST", readOnly: true, buildRequest: bridgeTransitRequest, validate: assertBridgeTransitAssets }),
  "bridge.quote": Object.freeze({ method: "GET", readOnly: true, validate: assertBridgeQuote }),
  "bridge.requests": Object.freeze({ method: "GET", readOnly: true, validate: assertBridgeRequests }),
});

export function getAuthenticatedReadContract(routeId) {
  return AUTHENTICATED_READ_CONTRACTS[routeId] ?? null;
}

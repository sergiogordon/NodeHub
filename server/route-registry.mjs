/**
 * Server-only route inventory.
 *
 * Every authenticated upstream route is intentionally disabled until a
 * redacted capture proves its method, payload, response schema, and subject
 * boundary. The two public reference reads are enabled only because their
 * live response shapes were captured and schema-checked. Keeping the registry
 * here makes the safe default executable: an unknown or unverified route
 * cannot be proxied by accident.
 */

import { deriveOwnerFromSession } from "./auth-contract.mjs";
import { SOURCE_ONLY_UPSTREAM_ROUTES } from "./source-routes.mjs";
import { LICENSE_PASS_ROUTE_INVENTORY } from "./license-pass.mjs";

export const UPSTREAM_ORIGINS = Object.freeze({
  api: "https://api.unityedge.io",
  bridge: "https://unityedge.io/api/v1",
});

export const OBSERVED_UPSTREAM_ROUTES = Object.freeze({
  "auth.web3": { origin: "api", path: "/auth/v1/token?grant_type=web3", method: "POST", enabled: false, requestShape: "{ chain: 'ethereum', message: 'unitynodes.io SIWE template with wallet, fixed Terms statement, URI https://unitynodes.io, Version 1, connected chain ID, Issued At', signature, gotrue_meta_security?: { captcha_token } }", responseShape: "Auth exchange is expected to return session and user material; live exchange was not invoked" },
  "auth.web3-login-message": { origin: "api", path: "/rest/v1/rpc/auth_web3_login_message", method: "POST", enabled: false, requestShape: "source-observed in live portal bundle; request capture pending", responseShape: "SIWE/login message material for web3 auth; live response capture pending" },
  "auth.refresh": { origin: "api", path: "/auth/v1/token?grant_type=refresh_token", method: "POST", enabled: false, requestShape: "{ refresh_token } (network request observed; token value intentionally redacted)", responseShape: "{ access_token, refresh_token, expires_in, expires_at, token_type: 'bearer', user } (observed expires_in is 3600; token rotation, revocation, and error behavior remain unverified)" },
  "auth.logout": { origin: "api", path: "/auth/v1/logout?scope={scope}", method: "POST", enabled: false, requestShape: "empty body; source invokes scope global|local|others", responseShape: "No-content logout response; revocation behavior is unverified" },
  "auth.user": { origin: "api", path: "/auth/v1/user", method: "GET", enabled: false, responseShape: "authenticated identity object; raw identity fields are redacted" },
  "licenses.groups": { origin: "api", path: "/functions/v1/license_groups_get_all", method: "POST", enabled: false, requestShape: "empty body", responseShape: "Array<{ id, name, licenseCount, licenseIds, licenses, createdAt, updatedAt }> (contains subject-sensitive license data)" },
  "licenses.list": { origin: "api", path: "/functions/v1/licenses_get_licenses", method: "POST", enabled: false, requestShape: "{ role: 'uno', page: 1, pageSize: 20, enabled: true, skip: 0, take: 20 }", responseShape: "Array<license row> with owner/device/lease identifiers, leaseSharePercentage, leaseMinUptimePercentage, nested settings.leaseDefaultSharePercentage/leaseDefaultDurationMonths/leaseDefaultMinUptimePercentage/marketplaceOn, totalCount, and status fields" },
  "license.analytics-by-license": { origin: "api", path: "/rest/v1/rpc/license_analytics_get_by_license", method: "POST", enabled: false, requestShape: "{ licenseId, startDate, endDate }", responseShape: "Array<{ date, uptime }> (live detail response captured; license subject boundary remains unverified)" },
  "licenses.settings": { origin: "api", path: "/rest/v1/rpc/licenses_get_license_settings", method: "POST", enabled: false, requestShape: "{ licenseId }", responseShape: "Array<{ licenseId, leaseDefaultSharePercentage, leaseDefaultDurationMonths, leaseDefaultMinUptimePercentage, marketplaceOn }> (live detail response captured; subject boundary remains unverified)" },
  "lease.id-by-license": { origin: "api", path: "/rest/v1/rpc/get_lease_id_by_license", method: "POST", enabled: false, requestShape: "{ licenseid }", responseShape: "{ endAt, startAt, leaseCode, sharePercentage, minUptimePercentage } (live detail response captured; leaseCode is sensitive)" },
  "licenses.ids": { origin: "api", path: "/rest/v1/rpc/licenses_get_all_ids", method: "POST", enabled: false, requestShape: "empty body (live bootstrap)", responseShape: "Array<{ id, alias, isBound, attested, isLeased, attestationTier }>" },
  "licenses.activation-credits": { origin: "api", path: "/rest/v1/rpc/licenses_get_activation_credits_balance", method: "POST", enabled: false, requestShape: "empty body", responseShape: "scalar number" },
  "licenses.activation-credit-transactions": { origin: "api", path: "/rest/v1/rpc/licenses_get_activation_credit_transactions", method: "POST", enabled: false, requestShape: "{ skip: 0, take: 20 }", responseShape: "Empty array observed for the current authorized account; non-empty transaction row schema is not captured" },
  "licenses.ban-list": { origin: "api", path: "/rest/v1/rpc/licenses_get_ban_list", method: "POST", enabled: false, requestShape: "{ p_page: 1, p_page_size: 20, p_sort_order: 'desc' }", responseShape: "Empty array observed for the current authorized account; non-empty ban-list row schema is not captured" },
  "licenses.uno-summary": { origin: "api", path: "/rest/v1/rpc/licenses_get_uno_licenses_summary?limit=1", method: "POST", enabled: false, requestShape: "empty body; query limit=1", responseShape: "Array<{ totalLicensesCount, activeLicensesCount, leasedLicensesCount, boundLicensesCount, recentlyValidLicensesCount }>" },
  "rewards.balance": { origin: "api", path: "/rest/v1/rpc/rewards_get_balance", method: "POST", enabled: false, requestShape: "empty body", responseShape: "scalar integer micro-unit amount" },
  "rewards.allocations": { origin: "api", path: "/rest/v1/rpc/rewards_get_allocations", method: "POST", enabled: false, requestShape: "{ skip: 0, take: 20 } (optional source filters also exist)", responseShape: "Array<{ id, userId, type, description?, nodeId, licenseId, licenseLeaseId, taskKey, taskMetadata?, completedAt?, createdAt, amountMicros, availableAt? }>" },
  "rewards.pending-allocations": { origin: "api", path: "/rest/v1/rpc/rewards_get_allocations", method: "POST", enabled: false, requestShape: "{ isCompleted: false, skip: 0, take: 20 } (source-observed pending filter)", responseShape: "Array<allocation row> filtered to incomplete rewards; NodeHub verifies licenseId membership before aggregation" },
  "rewards.allocations-summary": { origin: "api", path: "/rest/v1/rpc/rewards_get_allocations_summary?limit=1", method: "POST", enabled: false, requestShape: "empty body; query limit=1", responseShape: "Array<{ totalAmountMicros, last7DaysAmountMicros, thisWeekAmountMicros, todayAmountMicros, pendingAmountMicros }>" },
  "rewards.withdrawals": { origin: "api", path: "/rest/v1/rpc/rewards_get_withdrawals", method: "POST", enabled: false, requestShape: "{ skip: 0, take: 20 } (optional isCompleted filter exists in source)", responseShape: "Array<{ id, externalId?, userId, amountMicros, bypassedMinimum, createdAt, completedAt?, failedAt?, request, settlement? }> (request contains wallet/quote data)" },
  "rewards.daily-statistics": { origin: "api", path: "/rest/v1/rpc/statistics_incentives_daily", method: "POST", enabled: false, requestShape: "{ scope: 'all' } (optional source date/node filters exist)", responseShape: "Array<{ date, bucket, sumMicros, allocationCount }>" },
  "statistics.incentives-by-hour": { origin: "api", path: "/rest/v1/rpc/statistics_incentives_by_hour", method: "POST", enabled: false, requestShape: "{ endDate, scope: 'all' } (source also supports startDate and nodeId)", responseShape: "Array<{ hourUtc, sumMicros, allocationCount }>" },
  "statistics.withdrawals-summary": { origin: "api", path: "/rest/v1/rpc/statistics_withdrawals_summary?limit=1", method: "POST", enabled: false, requestShape: "empty body; query limit=1", responseShape: "Array<{ totalWithdrawnMicros, withdrawalCount, avgWithdrawalMicros, pendingMicros, pendingCount, lastWithdrawalAt, lastWithdrawalMicros }>" },
  "statistics.fleet-summary": { origin: "api", path: "/rest/v1/rpc/statistics_fleet_summary?limit=1", method: "POST", enabled: false, requestShape: "empty body; query limit=1", responseShape: "Array<{ availableToLease, avgUptime, bestUptime, boundLicenses, flaggedLicenses, leased24h, leasedLicenses, leasedNotBonded, totalLicenses, ups7dMicros, ups24hMicros, ups30dMicros, worstUptime }>" },
  "statistics.license-performance": { origin: "api", path: "/rest/v1/rpc/statistics_license_performance", method: "POST", enabled: false, requestShape: "{ sort: 'ups_all', dir: 'desc', ungrouped: false, pageLimit: 25, pageOffset: 0 } (search/groupId optional in source)", responseShape: "Array<{ licenseId, alias, nodeId, groups, leased, bound, flagged, uptime7d, ups24hMicros, ups7dMicros, ups30dMicros, upsAllMicros, totalCount }> (alias may be null; group entries carry unverified nested membership and are projected to stable { id, name, licenseCount } references)" },
  "statistics.license-daily": { origin: "api", path: "/rest/v1/rpc/statistics_license_daily", method: "POST", enabled: false, requestShape: "{ licenseId, startDate, endDate } (license-detail request captured; observed detail used startDate 2020-01-01 and endDate 2026-09-12)", responseShape: "Array<{ date, uptime: number | null, sumMicros, allocationCount, buckets: string[] }> (null uptime observed on live reward rows; daily rows may be sparse; license subject authorization and range semantics remain unverified)" },
  "statistics.license-events": { origin: "api", path: "/rest/v1/rpc/statistics_license_events", method: "POST", enabled: false, requestShape: "{ licenseId, day } (license-detail request captured)", responseShape: "Array<unknown>; captured day returned [] with 200, while non-empty event rows and subject authorization remain unknown" },
  "kyc.status": { origin: "api", path: "/rest/v1/rpc/kyc_get_status", method: "POST", enabled: false, requestShape: "empty body; maybeSingle()", responseShape: "object with status/gate/timestamp fields plus raw PII fields (verifiedAddress, verifiedName, residenceCountry) that must be removed" },
  "kyc.countries": { origin: "api", path: "/functions/v1/kyc_countries", method: "GET", enabled: true },
  "kyc.sdk-token": { origin: "api", path: "/functions/v1/kyc_sdk_token", method: "POST", enabled: false, requestShape: "source-observed; body and provider token response not captured", responseShape: "Provider/session token; never expose or persist in the dashboard" },
  "kyc.start": { origin: "api", path: "/functions/v1/kyc_start", method: "POST", enabled: false, requestShape: "source-observed; provider payload not captured", responseShape: "Mutation response unknown" },
  "kyc.cancel": { origin: "api", path: "/functions/v1/kyc_cancel", method: "POST", enabled: false, requestShape: "empty body source-observed (`{ body: {} }`)", responseShape: "source-observed `{ cancelled: boolean }`; no dashboard action calls it" },
  "wallet.settings": { origin: "api", path: "/rest/v1/rpc/wallet_settings_get", method: "POST", enabled: false, requestShape: "empty body", responseShape: "Array<{ walletAddress, licenseLeaseDefaultSharePercentage, licenseLeaseDefaultDurationMonths, licenseLeaseDefaultMinUptimePercentage, licenseMarketplaceOn }>" },
  "wallet.settings-save": { origin: "api", path: "/rest/v1/rpc/wallet_settings_save", method: "POST", enabled: false, requestShape: "source-observed; mutation body not captured", responseShape: "Mutation response unknown" },
  "user.contacts": { origin: "api", path: "/rest/v1/rpc/user_contacts_get", method: "POST", enabled: false, requestShape: "empty body", responseShape: "Array<{ userId, type, value, ... }> (contact values are PII and must not enter the dashboard contract)" },
  "messaging.conversations": { origin: "api", path: "/rest/v1/rpc/messaging_conversations_list", method: "POST", enabled: false, requestShape: "empty body observed (role filter was not present in the live request)", responseShape: "Array<conversation summary> (wallet/license identifiers and message content are sensitive)" },
  "messaging.conversation": { origin: "api", path: "/rest/v1/rpc/messaging_conversation_get", method: "POST", enabled: false, requestShape: "{ p_conversation_id, p_cursor_sent_at?, p_cursor_id?, p_take? }", responseShape: "Message content and participant identifiers; not safe for dashboard bootstrap" },
  "messaging.conversation-for-lease": { origin: "api", path: "/rest/v1/rpc/messaging_conversation_get_for_lease", method: "POST", enabled: false, requestShape: "{ p_lease_id }", responseShape: "{ id, leaseId, unoUserId, uloUserId, createdAt, updatedAt, unoBlockedAt, uloBlockedAt, unoLastReadAt, uloLastReadAt } (live detail response captured; identifiers are subject-sensitive)" },
  "messaging.total-unread": { origin: "api", path: "/rest/v1/rpc/messaging_total_unread_count", method: "POST", enabled: false, requestShape: "empty body; page currently computes the badge from conversation rows", responseShape: "Scalar unread count; source-observed only" },
  "messaging.eligibility": { origin: "api", path: "/rest/v1/rpc/messaging_contact_eligibility_get", method: "POST", enabled: false, requestShape: "{ p_license_id, p_role }", responseShape: "Array<{ isEligible, reason, activeLeaseId, conversationId, unoUserId, uloUserId, unoOptedIn, uloOptedIn }> (live detail response captured; identifiers are subject-sensitive)" },
  "messaging.massMessageRecipients": { origin: "api", path: "/rest/v1/rpc/messaging_mass_message_recipients_get", method: "POST", enabled: false, requestShape: "empty body", responseShape: "Array<{ licenseId, licenseAlias, leaseId, conversationId, uloUserId }> (portal mass broadcast audience; ~3.5k rows observed)" },
  "licenses.active-leases-by-ulo": { origin: "api", path: "/rest/v1/rpc/licenses_count_active_leases_by_ulo", method: "POST", enabled: false, requestShape: "{ uloUserId }", responseShape: "Scalar number (live detail response captured; ULO subject boundary remains unverified)" },
  "messaging.opt-in": { origin: "api", path: "/rest/v1/rpc/messaging_opt_in_get", method: "POST", enabled: false, requestShape: "empty body", responseShape: "boolean" },
  "rewards.withdrawal-options": { origin: "api", path: "/functions/v1/rewards_withdrawal_options", method: "POST", enabled: false, requestShape: "empty body source-observed", responseShape: "Payout options; response and eligibility semantics unknown" },
  "rewards.withdrawal-quote": { origin: "api", path: "/functions/v1/rewards_request_withdrawal_quote", method: "POST", enabled: false, requestShape: "source-observed; payout quote body not captured", responseShape: "Payout quote; never treat as an authorization to submit" },
  "bank.account": { origin: "api", path: "/rest/v1/rpc/bank_account_get", method: "POST", enabled: false, requestShape: "source-observed; empty body likely, not verified", responseShape: "Bank-account PII; must remain outside the dashboard contract" },
  "bridge.transit-assets": { origin: "api", path: "/rest/v1/rpc/bridge_in_transit_assets", method: "POST", enabled: false, ownerSource: "session", requestShape: "{ p_wallet_address: <session wallet>, p_chain_id: 1 }", responseShape: "Array<transit asset row>; current authorized account returned an empty array" },
  "bridge.config": { origin: "bridge", path: "/bridge/config", method: "GET", enabled: true },
  "bridge.quote": { origin: "bridge", path: "/bridge/quote?direction={direction}&licenseCount={licenseCount}", method: "GET", enabled: false, requestShape: "query { direction: 'eth_to_wmc', licenseCount: <derived asset count> }", responseShape: "{ dstChainId, gasUnits, gasPriceWei, estimatedCostWei, estimatedOwedWei, marginBps, sampledAt }" },
  "bridge.requests": { origin: "bridge", path: "/bridge/requests?owner={walletAddress}", method: "GET", enabled: false, ownerSource: "session", requestShape: "query { owner: walletAddress derived from session }", responseShape: "Array<bridge request>; current authorized account returned an empty array" },
  ...SOURCE_ONLY_UPSTREAM_ROUTES,
});

export const VERIFIED_PUBLIC_ROUTE_CONTRACTS = Object.freeze({
  "kyc.countries": Object.freeze({ method: "GET", readOnly: true }),
  "bridge.config": Object.freeze({ method: "GET", readOnly: true }),
});

/**
 * Paths NodeHub answers from its own storage rather than from the provider.
 *
 * This inventory starts with the License Pass Widget, which is the first
 * feature whose paths were written down as a set: the widget script, the
 * anonymous descriptor, claim, and pass reads, and the three owner routes. The
 * earlier local branches (wallet sign-in, local auth, the billing webhook, the
 * alias and messaging commands) are still declared where they are handled, so
 * this is deliberately additive and not a claim of completeness.
 *
 * It is listed here, beside the upstream inventory, for the same reason that one
 * exists: the set of paths this service answers is a reviewed list rather than
 * whatever the request handler happens to branch on.
 */
export const NODEHUB_LOCAL_ROUTES = Object.freeze({
  ...LICENSE_PASS_ROUTE_INVENTORY,
  "/api/licenses/messaging/support-brain/draft": Object.freeze({ method: "GET", readOnly: true, scope: "tenant" }),
  "/api/licenses/messaging/support-brain/context": Object.freeze({ method: "GET", readOnly: true, scope: "tenant" }),
  "/api/licenses/messaging/support-brain/feedback": Object.freeze({ method: "POST", readOnly: false, scope: "tenant", humanApprovalRequired: true }),
  "/api/licenses/messaging/scan": Object.freeze({ method: "POST", readOnly: false, scope: "tenant", interactiveSessionRequired: true }),
  "/api/licenses/messaging/scan/status": Object.freeze({ method: "GET", readOnly: true, scope: "tenant" }),
  "/api/licenses/messaging/scan/retry": Object.freeze({ method: "POST", readOnly: false, scope: "tenant", interactiveSessionRequired: true }),
  // The selection action surface. Evaluate only reads the provider's holder
  // check, so it is read-only here; the group list is a read; the membership
  // write is declared but not accepted until its own source-controlled gate is
  // approved.
  "/api/licenses/evaluate": Object.freeze({ method: "POST", readOnly: true, scope: "account" }),
  "/api/licenses/groups/list": Object.freeze({ method: "POST", readOnly: true, scope: "account" }),
  "/api/licenses/groups/membership": Object.freeze({ method: "POST", readOnly: false, scope: "account", humanApprovalRequired: true, writeAccepted: false }),
  "/api/automation/ulo-reply/pending": Object.freeze({ method: "GET", readOnly: true, scope: "grok_hmac", humanApprovalRequired: false }),
  "/api/automation/ulo-reply/resolve": Object.freeze({ method: "GET", readOnly: true, scope: "grok_hmac", humanApprovalRequired: false }),
  "/api/automation/ulo-reply/queue": Object.freeze({ method: "GET", readOnly: true, scope: "grok_hmac", humanApprovalRequired: false }),
  "/api/automation/ulo-reply/reopen": Object.freeze({ method: "POST", readOnly: false, scope: "grok_hmac", humanApprovalRequired: false }),
  "/api/automation/ulo-reply/compose": Object.freeze({ method: "POST", readOnly: false, scope: "grok_hmac", humanApprovalRequired: true }),
  "/api/automation/ulo-reply/decide": Object.freeze({ method: "POST", readOnly: false, scope: "grok_hmac", humanApprovalRequired: true }),
  "/api/automation/grok-broadcast/audience": Object.freeze({ method: "GET", readOnly: true, scope: "grok_hmac", humanApprovalRequired: false }),
  "/api/automation/grok-broadcast/create": Object.freeze({ method: "POST", readOnly: false, scope: "grok_hmac", humanApprovalRequired: true }),
  "/api/automation/grok-broadcast/send": Object.freeze({ method: "POST", readOnly: false, scope: "grok_hmac", humanApprovalRequired: true }),
  "/api/automation/grok-broadcast/status": Object.freeze({ method: "GET", readOnly: true, scope: "grok_hmac", humanApprovalRequired: false }),
  // Read-only stale-lease report (leased licenses, last check-in, 90-day daily
  // uptime). Same signature, replay claim, and allowed tenant as the audience
  // route. Contract: docs/grok-stale-report.md.
  "/api/automation/grok-licenses/stale-report": Object.freeze({ method: "GET", readOnly: true, scope: "grok_hmac", humanApprovalRequired: false }),
  // Read-only single-license recent uptime/earnings (7d/30d, daily, last
  // check-in). Same signature, replay claim and tenant as the stale report.
  "/api/automation/grok-licenses/metrics": Object.freeze({ method: "GET", readOnly: true, scope: "grok_hmac", humanApprovalRequired: false }),
  // Signed bulk stale-lease audit. POST checkpoints the read-only report in D1.
  "/api/automation/grok-licenses/bulk-stale-report": Object.freeze({ method: "POST", readOnly: true, scope: "grok_hmac", humanApprovalRequired: false }),
  "/api/automation/grok-licenses/bulk-stale-report/status": Object.freeze({ method: "GET", readOnly: true, scope: "grok_hmac", humanApprovalRequired: false }),
  "/api/automation/grok-licenses/bulk-stale-report/results": Object.freeze({ method: "GET", readOnly: true, scope: "grok_hmac", humanApprovalRequired: false }),
  // Stale-lease revoke. Dry run is read-only and returns a confirm token bound
  // to the exact lease set; execute ends leases and stays disabled unless
  // GROK_STALE_REVOKE_EXECUTE_ENABLED=1. Contract: docs/grok-stale-lease-revoke.md.
  "/api/automation/grok-licenses/revoke/dry-run": Object.freeze({ method: "POST", readOnly: true, scope: "grok_hmac", humanApprovalRequired: false }),
  "/api/automation/grok-licenses/revoke/execute": Object.freeze({ method: "POST", readOnly: false, scope: "grok_hmac", humanApprovalRequired: true }),
  // Read-only signed earnings snapshot for automation callers. Query:
  // tenantId (required), date=YYYY-MM-DD (optional; defaults to yesterday in tz),
  // tz (optional; defaults to America/Chicago). Auth matches the other
  // `grok_hmac` automation routes (`x-grok-timestamp`, `x-grok-signature`).
  "/api/automation/earnings/daily": Object.freeze({ method: "GET", readOnly: true, scope: "grok_hmac", humanApprovalRequired: false }),
  // Signed lease extension for an allowlisted tenant. POST with preview:true
  // reads the current and proposed expiry. POST without preview submits only
  // lease_extension_extend. GET reads the expiry back. Wallet-session routes
  // are unchanged.
  "/api/automation/leases/extend": Object.freeze({ method: "POST", readOnly: false, scope: "grok_hmac", humanApprovalRequired: false }),
  "/api/automation/license-pass/ready-limit": Object.freeze({ method: "POST", readOnly: false, scope: "grok_hmac", humanApprovalRequired: false }),
  "/api/automation/license-pass/replenish": Object.freeze({ method: "POST", readOnly: false, scope: "grok_hmac", humanApprovalRequired: false }),
});

export const APP_READ_ROUTES = Object.freeze({
  "/api/licenses/index": Object.freeze({ sources: Object.freeze(["licenses.ids", "licenses.list"]) }),
  "/api/licenses/search": Object.freeze({ sources: Object.freeze(["licenses.ids", "licenses.list"]) }),
  "/api/licenses/groups": Object.freeze({ sources: Object.freeze(["licenses.groups"]) }),
  "/api/licenses/management": Object.freeze({ sources: Object.freeze(["licenses.ids", "licenses.list", "licenses.settings", "lease.id-by-license"]) }),
  "/api/licenses/history": Object.freeze({ sources: Object.freeze(["licenses.ids", "statistics.license-daily"]) }),
  "/api/statistics/earning-licenses": Object.freeze({ sources: Object.freeze(["licenses.ids", "statistics.license-performance"]) }),
  "/api/statistics/fleet-performance": Object.freeze({ sources: Object.freeze(["licenses.ids", "statistics.license-performance"]) }),
  "/api/session": Object.freeze({ sources: Object.freeze(["auth.user"]) }),
  "/api/dashboard/summary": Object.freeze({
    sources: Object.freeze([
      "rewards.balance",
      "rewards.allocations-summary",
      "rewards.daily-statistics",
      "licenses.uno-summary",
      "bridge.transit-assets",
      "bridge.requests",
      "rewards.withdrawals",
      "bridge.config",
    ]),
  }),
  "/api/rewards/allocations": Object.freeze({ sources: Object.freeze(["rewards.allocations"]) }),
  // Per-UTC-day earning licenses and reward value. It reads the account's own
  // allocation rows rather than the performance table, so it is a separate scan
  // from the rolling fleet route and cannot be served by it.
  "/api/rewards/daily-allocations": Object.freeze({ sources: Object.freeze(["rewards.allocations"]) }),
  "/api/rewards/task-report": Object.freeze({ sources: Object.freeze(["rewards.allocations"]) }),
  "/api/rewards/task-allocations": Object.freeze({ sources: Object.freeze(["rewards.allocations"]) }),
  "/api/rewards/withdrawals": Object.freeze({ sources: Object.freeze(["rewards.withdrawals"]) }),
  "/api/licenses": Object.freeze({
    sources: Object.freeze([
      "licenses.groups",
      "licenses.list",
      "licenses.ids",
      "licenses.activation-credits",
      "licenses.uno-summary",
    ]),
  }),
  // The complete inventory: the account's whole indexed row set, its groups, and
  // the two provider-reported account reads that sit beside it. The index itself
  // comes from the same `licenses.list` pages search uses; this route exists so
  // the client can hold one complete snapshot instead of re-reading the provider
  // for every page, filter, and sort.
  "/api/licenses/inventory": Object.freeze({
    sources: Object.freeze([
      "licenses.activation-credits",
      "licenses.groups",
      "licenses.ids",
      "licenses.list",
      "licenses.uno-summary",
    ]),
  }),
  // One bounded page of the complete account catalog, driven from the client so
  // the whole walk is not bounded by one invocation's subrequest ceiling. The
  // cursor carries the walk state; see `server/license-inventory-batch.mjs`.
  "/api/licenses/inventory/batch": Object.freeze({
    sources: Object.freeze(["licenses.list", "licenses.ids"]),
  }),
  "/api/licenses/pending-rewards": Object.freeze({ sources: Object.freeze(["licenses.ids", "rewards.pending-allocations"]) }),
  "/api/licenses/owner-rewards": Object.freeze({ sources: Object.freeze(["licenses.ids", "licenses.list", "rewards.allocations"]) }),
  "/api/bridge": Object.freeze({
    sources: Object.freeze(["bridge.config", "bridge.transit-assets", "bridge.requests"]),
  }),
  "/api/account/status": Object.freeze({
    sources: Object.freeze(["kyc.status", "wallet.settings", "messaging.conversations", "messaging.opt-in"]),
  }),
  "/api/statistics": Object.freeze({
    sources: Object.freeze([
      "statistics.incentives-by-hour",
      "statistics.withdrawals-summary",
      "statistics.fleet-summary",
      "statistics.license-performance",
      "rewards.daily-statistics",
    ]),
  }),
  "/api/reference/bridge-config": Object.freeze({ sources: Object.freeze(["bridge.config"]) }),
  "/api/reference/kyc-countries": Object.freeze({ sources: Object.freeze(["kyc.countries"]) }),
});

export function getObservedRoute(routeId) {
  return OBSERVED_UPSTREAM_ROUTES[routeId] ?? null;
}

export function getAppRoute(pathname) {
  return APP_READ_ROUTES[pathname] ?? null;
}

export function buildUpstreamUrl(routeId, { owner, session, query = {} } = {}) {
  const route = getObservedRoute(routeId);
  if (!route) {
    throw new Error("UPSTREAM_ROUTE_NOT_ALLOWLISTED");
  }

  if (route.method === null || route.enabled !== true) {
    throw new Error("UPSTREAM_ROUTE_NOT_VERIFIED");
  }

  let resolvedOwner = owner;
  if (route.ownerSource === "session") {
    if (owner !== undefined) throw new Error("CLIENT_SUBJECT_SELECTOR_NOT_ALLOWED");
    resolvedOwner = deriveOwnerFromSession(session);
  }

  const path = route.path.replace(/\{([A-Za-z0-9_]+)\}/g, (_, key) => {
    if (key === "walletAddress") {
      if (!resolvedOwner || !/^0x[a-fA-F0-9]{40}$/.test(resolvedOwner)) {
        throw new Error("UPSTREAM_OWNER_MUST_BE_DERIVED_FROM_SESSION");
      }
      return encodeURIComponent(resolvedOwner);
    }

    const value = query[key];
    if (value === undefined || value === null || String(value).length === 0) {
      throw new Error(`UPSTREAM_QUERY_PARAMETER_REQUIRED_${key.toUpperCase()}`);
    }
    return encodeURIComponent(String(value));
  });
  const base = `${UPSTREAM_ORIGINS[route.origin].replace(/\/$/, "")}/`;
  return new URL(path.replace(/^\/+/, ""), base);
}

export function listVerifiedRoutes() {
  return Object.entries(OBSERVED_UPSTREAM_ROUTES)
    .filter(([, route]) => route.enabled === true && route.method !== null)
    .map(([id]) => id);
}

# Observed request inventory — partial

Captured request and response metadata during navigation, 15 November 2026. Paths below on `https://api.unityedge.io` unless noted. All listed responses observed HTTP 200. No unredacted request or response bodies were retained; the samples below are partial, and complete schemas, cache headers, error formats and pagination behavior remain unverified. POSTs marked read-like from UI context, not a guarantee of implementation semantics. This is not an exhaustive inventory.

| Page/action | Method | Path | Classification |
|---|---|---|---|
| Common | GET | /auth/v1/user | account read |
| Common | POST | /rest/v1/rpc/kyc_get_status | read-like |
| Common | POST | /rest/v1/rpc/messaging_conversations_list | read-like |
| Common | POST | /rest/v1/rpc/wallet_settings_get | read-like |
| Home | POST | /rest/v1/rpc/news_get_feed | read-like |
| Home | POST | /rest/v1/rpc/licenses_get_uno_licenses_summary | read-like |
| Home/incentives | POST | /rest/v1/rpc/rewards_get_allocations_summary | read-like |
| Multiple | POST | /rest/v1/rpc/rewards_get_balance | read-like |
| Licenses | POST | /functions/v1/license_groups_get_all | read-like |
| Licenses | POST | /functions/v1/licenses_get_licenses | read-like |
| Licenses | POST | /rest/v1/rpc/licenses_get_all_ids | read-like |
| Licenses | POST | /rest/v1/rpc/licenses_get_activation_credits_balance | read-like |
| Detail | POST | /rest/v1/rpc/messaging_contact_eligibility_get | read-like |
| Detail | POST | /rest/v1/rpc/license_analytics_get_by_license | read-like |
| Detail | POST | /rest/v1/rpc/licenses_get_license_settings | read-like |
| Detail | POST | /rest/v1/rpc/get_lease_id_by_license | read-like; response may contain a lease credential |
| Detail | POST | /rest/v1/rpc/license_get_groups | read-like |
| Statistics | POST | /rest/v1/rpc/statistics_incentives_daily | read-like |
| Incentives | POST | /rest/v1/rpc/rewards_get_allocations | read-like |
| Withdrawals | POST | /rest/v1/rpc/rewards_get_withdrawals | read-like |
| Claim entry | GET | /functions/v1/geolocation | read-like |
| Claim entry | POST | /functions/v1/rewards_withdrawal_options | read-like |
| Claim entry | POST | /rest/v1/rpc/invoice_profile_get | read-like |
| Claim entry | POST | /rest/v1/rpc/email_canonical_claimed_for_self | read-like |
| Common | GET | https://unityedge.io/api/v1/bridge/requests | read-like |

Other observed hosts included WalletConnect, Alchemy and Web3Modal. Paths and responses were not inventoried fully. Live observations for single create, revoke, settings, alias and bulk create are recorded later in this file and in the redacted samples.

## Further captured shapes and current bundle contracts

Redacted, type-only response samples are in `network/observed-response-shapes.json`. For filtered list page 1 the observed request body was `{ role: "uno", leaseState: "not_leased", flagged: false, page: 1, pageSize: 20, enabled: true, skip: 0, take: 20 }`; response was an array of 20 with `totalCount` on each row. The first row's fields included id, nodeId, ownerWalletAddress, alias, device and lease fields, validation timestamp, uptime, settings, attestation, chain, flags, extension fields and isOnline. Types vary by row and nullability is not established globally. The companion `licenses_get_all_ids` request passed `p_lease_state` but not the displayed flagged filter. In a time-separated comparison of all four UI-requested pages (100, 100, 100 and 54 unique rows) with that all-ID result, all 351 returned IDs were among the 354 listed IDs; three listed IDs were omitted. Each omitted row had `flagged: false` and retained a holder and an expired lease window ending 8 June 2026; one also retained a device. Thus flagged=true alone does not explain the omissions. The underlying server rule and atomic consistency are unverified.

Observed additional read-like POST paths, all HTTP 200 during this pass: `statistics_incentives_by_hour` (startDate, endDate, scope); `statistics_withdrawals_summary` (empty body); `statistics_fleet_summary` (empty body); `statistics_license_performance` (sort, dir, ungrouped, pageLimit, pageOffset); `messaging_conversation_get_for_lease` (p_lease_id); `invoice_profile_get`; `bank_account_get`; `rewards_compute_available_bank_withdrawal`; and functions `kyc_countries`, `rewards_withdrawal_options`. Observed GET `functions/v1/geolocation`. `license_analytics_get_by_license` accepted licenseId, startDate, endDate; returned an array of date strings and numeric uptime in the inspected case. Query used 2025-01-01 through 2030-01-01. An empty array is possible.

Current loaded public bundle `assets/index-BksgcHWe.js` write contracts. Some were subsequently exercised; see the controlled live observations below:

| RPC suffix | Body fields |
|---|---|
| licenses_create_license_lease | durationMonths, licenseId, minUptimePercentage, sharePercentage |
| licenses_end_license_lease | licenseId |
| licenses_bulk_end_license_leases | license_ids |
| licenses_bulk_create_license_leases | license_ids, sharePercentage, minUptimePercentage, durationMonths, leaseDefaultSharePercentage, leaseDefaultMinUptimePercentage, leaseDefaultDurationMonths, marketplaceOn |
| licenses_save_license_settings | licenseId, leaseDefaultDurationMonths, leaseDefaultMinUptimePercentage, leaseDefaultSharePercentage, marketplaceOn |
| licenses_bulk_save_license_settings | license_ids, leaseDefaultSharePercentage, leaseDefaultDurationMonths, leaseDefaultMinUptimePercentage, marketplaceOn |
| licenses_update_license_alias | alias, licenseId |
| lease_extension_extend | p_licenseId, p_durationMonths |
| lease_extension_bulk_extend | licenseIds, durationMonths |

The browser sent headers named `apikey`, `authorization`, `content-type` and `x-client-info` on the observed list call; values were not retained. This pass did not establish credential lifetime, refresh behavior, rate limits, caching headers or full schemas. HTTP POST alone is not evidence of mutation.

The 15 November source maps lease filter labels to `not_leased`, `awaiting_claim`, `leased`, `leased_no_device`, and `leased_device`. Sort uses `sortBy: uptime` and `sortOrder: asc` or `desc`. The observed nonempty search added `search` to the list request; no private search terms are retained. The code passes lease state, grouped and attestation filters to both list and all-ID queries, but passes flagged only to the list query. In the inspected list response headers, no Cache-Control, ETag, Retry-After or X-RateLimit header was exposed; this is limited to that capture and does not establish a server policy.

Additional observed incentive contract: `POST /rest/v1/rpc/rewards_get_allocations` with `skip` and `take` numbers; `rewards_get_balance` with `{}` returning a number; and `rewards_get_allocations_summary` with `{}` returning an array of summary records. `network/incentives-shapes.json` records the sampled field types. At Settings, `invoice_profile_get` and `kyc_get_status` received empty JSON bodies; `kyc_countries` was GET. These are observations, not exhaustive schemas.

Further current-client source-only routes, not submitted: extension request `/rest/v1/rpc/lease_extension_request` with `p_licenseId`, `p_durationMonths`; approve, decline and cancel RPCs take `requestId`. Withdrawal invokes functions `rewards_request_withdrawal`, `rewards_request_withdrawal_bank`, or `rewards_request_withdrawal_paypal` according to type. A crypto request is constructed with `type`, `chain`, `walletAddress`, `asset`, `assetAmount`, `quote`, and `invoiceAgreed`; an optional challenge header can be supplied. Quote functions include `rewards_request_withdrawal_quote` and `withdrawal_quote_bank` (method, amountMicros, destinationCurrency, bankCountry). These are code observations only; no quote or withdrawal was deliberately submitted in this pass.

## Captured sample detail

This table indexes the redacted per-endpoint samples. Types and fields describe only the observed example; requiredness, alternate response variants and server limits are not established. A dash means unavailable. See the linked JSON files for nested shape details.

| Endpoint | Method | Request fields seen | Response example | Status |
|---|---|---|---|---|
| [`/functions/v1/license_groups_get_all`](network/functions_v1_license_groups_get_all.json) | POST | — | array of object: id, name, createdAt, updatedAt, licenseCount, licenseIds, licenses | 200 |
| [`/functions/v1/licenses_get_licenses`](network/functions_v1_licenses_get_licenses.json) | POST | — | unavailable | 200 |
| [`/rest/v1/rpc/get_lease_id_by_license`](network/rest_v1_rpc_get_lease_id_by_license.json) | POST | licenseid | object: endAt, startAt, leaseCode, sharePercentage, minUptimePercentage | 200 |
| [`/rest/v1/rpc/kyc_get_status`](network/rest_v1_rpc_kyc_get_status.json) | POST | {} | object: status, failedAttempts, failureReason, country, verificationUrl, startedAt, resolvedAt, identityVerified, addressVerified, nextScope, residenceCountry, verifiedAddress, verifiedName, gateBlocked, gateEnabled, lifetimeMicros, thresholdMicros, verificationType, provider, verified, reverifyBy, reverifyReason | 200 |
| [`/rest/v1/rpc/license_analytics_get_by_license`](network/rest_v1_rpc_license_analytics_get_by_license.json) | POST | licenseId, startDate, endDate | array of object: date, uptime | 200 |
| [`/rest/v1/rpc/licenses_get_all_ids`](network/rest_v1_rpc_licenses_get_all_ids.json) | — | — | unavailable | — |
| [`/rest/v1/rpc/licenses_get_license_settings`](network/rest_v1_rpc_licenses_get_license_settings.json) | POST | licenseId | unavailable | 200 |
| [`/rest/v1/rpc/messaging_contact_eligibility_get`](network/rest_v1_rpc_messaging_contact_eligibility_get.json) | — | — | unavailable | — |
| [`/rest/v1/rpc/messaging_conversation_get_for_lease`](network/rest_v1_rpc_messaging_conversation_get_for_lease.json) | — | — | unavailable | — |
| [`/rest/v1/rpc/messaging_conversations_list`](network/rest_v1_rpc_messaging_conversations_list.json) | POST | {} | array of object: id, leaseId, unoUserId, uloUserId, createdAt, updatedAt, unoBlockedAt, uloBlockedAt, isArchived, lastMessageBody, lastMessageAt, lastMessageSenderUserId, leaseStartAt, leaseEndAt, licenseId, licenseAlias, unreadCount | 200 |
| [`/rest/v1/rpc/rewards_get_allocations`](network/rest_v1_rpc_rewards_get_allocations.json) | POST | skip, take | array of object: id, userId, type, description, nodeId, licenseId, licenseLeaseId, taskKey, taskMetadata, completedAt, createdAt, amountMicros, availableAt | 200 |
| [`/rest/v1/rpc/rewards_get_allocations_summary`](network/rest_v1_rpc_rewards_get_allocations_summary.json) | POST | — | array of object: totalAmountMicros, last7DaysAmountMicros, thisWeekAmountMicros, todayAmountMicros, pendingAmountMicros | 200 |
| [`/rest/v1/rpc/rewards_get_balance`](network/rest_v1_rpc_rewards_get_balance.json) | POST | — | number | 200 |
| [`/rest/v1/rpc/rewards_get_withdrawals`](network/rest_v1_rpc_rewards_get_withdrawals.json) | POST | isCompleted, skip, take | array of object: id, externalId, userId, request, settlement, completedAt, failedAt, createdAt, amountMicros, bypassedMinimum | 200 |
| [`/rest/v1/rpc/statistics_fleet_summary`](network/rest_v1_rpc_statistics_fleet_summary.json) | POST | {} | array of object: totalLicenses, leasedLicenses, availableToLease, leased24h, boundLicenses, leasedNotBonded, flaggedLicenses, ups24hMicros, ups7dMicros, ups30dMicros, avgUptime, bestUptime, worstUptime | 200 |
| [`/rest/v1/rpc/statistics_incentives_by_hour`](network/rest_v1_rpc_statistics_incentives_by_hour.json) | POST | startDate, endDate, scope | array of object: hourUtc, sumMicros, allocationCount | 200 |
| [`/rest/v1/rpc/statistics_incentives_daily`](network/rest_v1_rpc_statistics_incentives_daily.json) | POST | scope | array of object: date, bucket, sumMicros, allocationCount | 200 |
| [`/rest/v1/rpc/statistics_license_performance`](network/rest_v1_rpc_statistics_license_performance.json) | POST | sort, dir, ungrouped, pageLimit, pageOffset | array of object: licenseId, alias, nodeId, groups, leased, bound, flagged, uptime7d, ups24hMicros, ups7dMicros, ups30dMicros, upsAllMicros, totalCount | 200 |
| [`/rest/v1/rpc/statistics_withdrawals_summary`](network/rest_v1_rpc_statistics_withdrawals_summary.json) | POST | {} | array of object: totalWithdrawnMicros, withdrawalCount, avgWithdrawalMicros, pendingMicros, pendingCount, lastWithdrawalAt, lastWithdrawalMicros | 200 |
| [`/rest/v1/rpc/wallet_settings_get`](network/rest_v1_rpc_wallet_settings_get.json) | POST | {} | array of object: walletAddress, licenseLeaseDefaultSharePercentage, licenseLeaseDefaultDurationMonths, licenseLeaseDefaultMinUptimePercentage, licenseMarketplaceOn | 200 |

## Statistics card mapping

Current loaded client `index-BksgcHWe.js` reads `statistics_incentives_daily` with `scope: all` for Overview, groups rows by `date` across `bucket`, and sums `sumMicros`. Its Last 7 and Last 30 cards include dates on or after UTC today minus 6 and 29 days respectively. These client windows include today and are calendar-date based. The Licenses section separately reads `statistics_fleet_summary` and renders its `ups24hMicros`, `ups7dMicros`, and `ups30dMicros` fields. No server implementation, per-row coverage or exact fleet-window boundary was established. A difference in observed card values is therefore not by itself proof of an error.

## Sample response headers

During a normal UI navigation to Licenses on 15 November, two observed HTTP 200 response events for `/functions/v1/licenses_get_licenses` exposed `Vary: Accept-Encoding`; the browser event and extra-info headers for those events did not show `Cache-Control`, `ETag`, `Retry-After` or `X-RateLimit-*`. The events can include a preflight as well as the actual request. This is a narrow sample of visible headers, not proof of server cache policy or rate limits. No 429 was induced.


## Filter and export contracts from the client

The current Licenses list passes `role`, `leaseState`, `isGrouped`, `attestation`, `flagged`, `sortBy`, `sortOrder`, `page`, `pageSize`, and optional `search` to its list hook. All options are single-select within each group. The all-ID RPC maps related fields to `p_search`, `p_is_grouped`, `p_attestation`, `p_lease_state` and others, but does not include `flagged`. Backend filter composition and complete accepted enums were not proven.

Source-only, not executed here: the CSV button calls POST function `/functions/v1/export_licenses` with `activationFilter`, `leaseFilter`, and optionally `leaseState`; the handler receives only `leaseState` from the list's current filter state. Search, flagged, grouped, attestation, sort and pagination are not explicitly sent by that button. The returned CSV schema and server defaults remain unverified; this is a source-derived contract, not an observed response.

The loaded client gives both the paged list and all-ID query a 120-second `staleTime`; this is client cache freshness, not proof of a two-minute polling interval. Effective bulk selection is intersected against the available all-ID result. A UI check selected 18 after the menu offered 20 on the current page; no write was submitted.

Source-derived bulk result expectations (two successful create rows were subsequently observed): create rows are read as `license_id`, `success`, `lease_id`, `error`; revoke rows as `license_id`, `success`, `error`; bulk extend as an object with `extendedCount`. Nullish create/revoke data becomes an empty array and missing extend count becomes zero in the client. Complete schemas and provider guarantees remain unknown.

Source-only claim contract: POST function `/functions/v1/licenses_claim_lease` receives `licenseLeaseId` and may receive a challenge header. One pre-auth ULO entry validates UUID-shaped input before storing it for sign-in; the client can initiate the claim after authentication. No request was made in this research, and result/error schemas and server validation are unverified.


## Client storage references and inspection limit

The loaded client source references local storage names `filters/licenses` and `filters/licenses-sort` for persisted list filters and sort, and `user-role` for the selected role associated with the signed-in user. The source also contains a debugging-name reference for the authentication library’s lock mechanism; its presence in source does not prove it exists in this session. The filter and sort persistence was independently observed across reloads. No stored values were retained.

The available browser diagnostic interface did not support the storage-inspection commands needed to enumerate local storage, session storage, databases or browser-managed site data. This is therefore a partial source-derived inventory, not an enumeration or proof of absence of other names. The portal was left signed in.

In a sequential read-only check, 20 of 20 first-page Flagged-filter rows reported `flagged: true`, and their IDs were all in the subsequent 5,005-unique-ID all-page response. Values and full identifiers were not retained. This supports the flagged-filter omission risk; it does not prove an atomic snapshot or all flagged IDs.

## Controlled live observations — 15 November

On user-approved test `0x11…dbe1`, the client POSTed `licenses_save_license_settings` with the five fields above and received HTTP 200 JSON true; it then POSTed `licenses_create_license_lease` with the four fields above and received HTTP 200 with an object containing `id`, `licenseId`, `userId` (null), `sharePercentage`, `minUptimePercentage`, `startAt` and `endAt`. The client fetched `get_lease_id_by_license` (POST body `licenseid`), receiving HTTP 200 with the same lease terms and a code. The returned credential's value was not retained. A later alias POST returned HTTP 200 JSON true. The end-lease POST with `licenseId` returned HTTP 200 JSON true; subsequent selected-lease POSTs returned HTTP 200 JSON null. See the redacted samples in `network/` and `live-tests.md` for sequence and limits. These observations do not define error handling or other response variants.

A controlled bulk-create POST with two exact selected IDs returned HTTP 200 and two per-license success rows, each with `license_id`, `success`, `lease_id` and `error` (null). Both new leases were separately revoked and selected-license reads returned null. This successful example does not establish mixed-result atomicity. The raw result view exposed codes in the computer-use tool output; no code values were saved to the research folder.

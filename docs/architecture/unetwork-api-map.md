# Unetwork API map

Reference for the official Unetwork operator API that NodeHub reads, and for
the endpoints the official portal calls that NodeHub does not. This is a
contract map, not a proxy and not a permission to call the live API.

## How this was built

Captured on 2026-10-23 UTC from two sources only:

1. This repository: `server/route-registry.mjs`, `server/source-routes.mjs`,
   `server/read-contracts.mjs`, `server/schemas.mjs`, and the read adapters
   those contracts feed.
2. The anonymously fetched public portal at `https://manage.unetwork.io`.
   The HTML (502 bytes, `last-modified` 2026-10-13) loads one script,
   `/assets/index-GQeSp9_f.js` (4,431,969 bytes, `last-modified`
   2026-10-13 16:34:23 GMT). That bundle has no `sourceMappingURL`. A request
   for `index-GQeSp9_f.js.map` returns the SPA HTML shell, not a source map.

No signed-in call was made. No HAR was replayed. No token, cookie, or wallet
was used. `api.unityedge.io` was not called.

The bundle's literal `client.rpc("…")` and `functions.invoke("…")` names are
exactly the 124 `/rest/v1/rpc/` and `/functions/v1/` paths already in
`OBSERVED_UPSTREAM_ROUTES` (96 RPC reads/writes + 28 edge functions). One
write family is assembled in a variable and is therefore invisible to a
literal scan. It is recorded under withdrawals below.

## Calling convention

| Item | Value |
| --- | --- |
| API origin | `https://api.unityedge.io` |
| Bridge origin | `https://unityedge.io/api/v1` |
| RPC | `POST /rest/v1/rpc/<name>` with a JSON object body. PostgREST `.limit(1)` is the query `?limit=1`. |
| Edge function | `POST /functions/v1/<name>` (or `GET` for `kyc_countries`) with `{ body }` on invoke. |
| Auth | Supabase session bearer on the API origin. NodeHub never stores or forwards that token to the browser. |
| Money | Integer micros. Both clients divide by `1_000_000` for display. The portal rewards header uses 2 decimal places; an allocation row uses 4. NodeHub formats the same micros as USD via `formatRewardsUsd`. A negative allocation is a debit. |
| Uptime | Fraction in `[0, 1]`, not a percent. The portal statistics table shows `(uptime7d * 100).toFixed(1) + "%"`. |
| Read vs write | `read` returns data and is safe to retry. `write` changes provider state. NodeHub keeps writes disabled unless a separate reviewed adapter exists. This page redesign does not add or change any write. |

Pagination has three shapes:

- `skip` / `take` — allocations, withdrawals, activation-credit transactions, and `licenses_get_licenses`. The portal rewards list uses `skip = page * 20`, `take = 20`, and treats a full page as "there is a next page" (it does not read `totalCount` for that list).
- `page` + `pageSize` together with `skip` / `take` — `licenses_get_licenses`. `skip = (page - 1) * pageSize`, `take = pageSize`. Each row repeats `totalCount`.
- `pageOffset` / `pageLimit` — `statistics_license_performance`. The SDK defaults are `pageLimit = 50`, `pageOffset = 0`, `sort = "ups_all"`, `dir = "desc"`, `ungrouped = false`. The statistics screen uses `pageLimit = 25`. `totalCount` is on each row.

## Time

These windows are not interchangeable.

| Field | Meaning |
| --- | --- |
| `statistics_incentives_daily.date` | UTC calendar day. `sumMicros` and `allocationCount` are that day's recorded incentives. NodeHub sends `{ scope: "all" }` and does not pass `startDate` / `endDate` / `nodeId`, which the portal SDK accepts. |
| `statistics_incentives_by_hour.hourUtc` | Hour `0`–`23` inside the requested range. NodeHub requires `endDate` and sends `scope: "all"`. The portal SDK also sends optional `startDate` and `nodeId`. |
| `ups24hMicros`, `ups7dMicros`, `ups30dMicros` | Rolling windows ending at the read, not UTC calendar days. A scan at 03:00 UTC covers 03:00 yesterday through 03:00 today for the 24h column. `upsAllMicros` is lifetime. |
| `uptime7d` | Rolling 7-day uptime fraction. |
| `rewards_get_allocations_summary` | `todayAmountMicros` and `thisWeekAmountMicros` are provider UTC buckets. `last7DaysAmountMicros` is the provider's 7-day figure. `pendingAmountMicros` is the account-wide delayed total, not a sum of the current page. |
| `availableAt` | Absolute timestamp. A value strictly after the client clock means the allocation is earned and not withdrawable yet. The portal compares with `Date.now()` and prints the local calendar date. NodeHub labels the UTC day. `completedAt` does not override a future `availableAt` (Extended Telemetry can carry both). |
| `createdAt` | When the allocation row was recorded. Not the unlock. |

## Tasks and allocations

The official portal has no Tasks page and never reads `taskKey`. Its rewards
screen (`getBalance` + `getAllocationsSummary().limit(1)` + infinite
`getAllocations`) shows one row per allocation. The label is `description`,
or else the humanized `type` plus `" Incentive"`. A future `availableAt`
prints "Available from". The header shows available balance, pending, and
lifetime earned.

NodeHub's Tasks page is a projection on top of that same allocation table.
A null or blank `taskKey` is the Extended Telemetry family. `cli_task` is
Caller ID Testing. Any other key uses a readable name when one exists in
the portal bundle; otherwise the raw key is title-cased (`synthetic-bandwidth`
→ Synthetic Bandwidth, `snr_roaming` → S&R Roaming). Real families are not
labelled unverified. There is no provider aggregate for calls-per-task,
task rank, or task trend. Those stay gated.

The Tasks page does not mix `rewards_get_allocations_summary` into a selected
window. `/api/rewards/task-report` walks `rewards_get_allocations` once per
session, caches the rows, and serves 1D (the current America/Chicago day,
hourly), 7D and 30D (Central Time days), and All-Time (Central Time weeks)
from that cache. The strip, the stacked chart, and the By task table are the
same window: earned is window total minus pending, pending is `amountMicros`
whose `availableAt` is after the report instant, and the next unlock is the
earliest future `availableAt`. Tiny families other than Extended Telemetry
and Caller ID Testing fold into Other on the chart only. `/api/rewards/task-allocations`
pages that same cache, so task, status, and search cover the window rather
than one provider page. Export reads the filtered cache. Row status is
Pending unlock when `availableAt` is after now, otherwise Completed. Amounts
render as USD and UP through `formatRewardsUsd` / `formatRewards` (1 UP = $1).

### `POST /rest/v1/rpc/rewards_get_allocations` — read

NodeHub id: `rewards.allocations`. Also `rewards.pending-allocations` when
`isCompleted` is set.

Portal SDK body, all optional:

| Param | Type | Default | Notes |
| --- | --- | --- | --- |
| `nodeId` | string | omitted | Portal passes it through. NodeHub does not send it. |
| `licenseId` | string | omitted | NodeHub sends it only on the owned-license allocation walk. Pattern `[A-Za-z0-9_-]{1,128}`. |
| `licenseLeaseId` | string | omitted | Portal passes it through. NodeHub does not send it. |
| `isCompleted` | boolean | omitted | `false` is the pending filter (`rewards.pending-allocations`). |
| `skip` | integer | `0` | NodeHub allows `0` … `210000`. |
| `take` | integer | portal UI `20` | NodeHub page size is 20. The daily and task-family walks probe up to `500`, which is the page size the reference client is documented to honor. |

Response: array of rows. NodeHub validates:

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | string | Allocation id. |
| `userId` | string | Subject. The live read checks it against the session. |
| `type` | string | Allocation kind (`node_reward`, and others). Not the task family. |
| `amountMicros` | integer | Signed micros. |
| `createdAt` | string | Record time. |
| `description` | string, optional | Portal display label when present. |
| `nodeId`, `licenseId`, `licenseLeaseId` | string, optional | Subject links. |
| `taskKey` | string, optional | Family discriminator. Null or absent means Extended Telemetry. The Oct 2026 portal bundle does not read this field. |
| `taskMetadata` | object or null | Provider emits SQL null when there is none. NodeHub does not put metadata on the task-family wire. |
| `completedAt` | timestamp or null | Present means the provider marked the row complete. |
| `availableAt` | timestamp or null | Unlock. Future means pending unlock. |

The response does not include a total. A short page is the only "no next
page" signal the portal uses. NodeHub's own pagination wrapper adds
`returnedCount`, `totalCount` when a row repeats it, and `nextPage`.

### `POST /rest/v1/rpc/rewards_get_allocations_summary?limit=1` — read

NodeHub id: `rewards.allocations-summary`. Empty JSON body. The portal
passes the summary argument object through and takes `.limit(1)`.

One row, all integer micros: `totalAmountMicros`, `last7DaysAmountMicros`,
`thisWeekAmountMicros`, `todayAmountMicros`, `pendingAmountMicros`.

`pendingAmountMicros` is what the Tasks page used to render as the yellow
"Account pending rewards" banner. It is the right account-level number.
Summing `availableAt` on the current 20-row page is not.

### `POST /rest/v1/rpc/rewards_get_balance` — read

Empty body. Scalar integer micros (the portal coerces a missing body to
`0`, which is a display choice, not proof the account has a zero balance).
NodeHub keeps a missing balance unavailable instead of inventing zero.

### What the tasks page should not do

- There is no bulk "task families" RPC. Account-wide family totals only
  exist by walking `rewards_get_allocations`. NodeHub already does that
  once, through `/api/rewards/daily-allocations`, at the probed page size
  (up to 500) rather than 20. The Tasks page's own table is a separate
  20-row read so paging stays cheap. Those two reads are the same RPC at
  two page sizes. They are not an N+1.
- `rewards.pending-allocations` (`isCompleted: false`) is the provider's
  pending filter. The Tasks page does not need it for the account pending
  figure; the summary already returns `pendingAmountMicros` in one call.
  Page-local "pending unlock" is `availableAt` in the future, which is a
  different predicate from `isCompleted`.
- `cli_task_get_user_enrollments`, `cli_task_admin_get_calls`, and
  `cli_task_admin_get_calls_summary` are Caller ID enrollment and call
  logs, not the reward-family table. Admin call reads take
  `{ skip, take, dateFrom, dateTo, status, search }`. They are
  source-only. Wiring them would be a new subject boundary, not a faster
  version of the allocation walk.

## Licenses

The official licenses screen does not download the account. It asks
`licenses_get_licenses` for one filtered, sorted page, and
`licenses_get_all_ids` only when it needs the id list for the same filter
(group select-all). The statistics screen asks
`statistics_license_performance` for one sorted page of 25, with server
search and group filter.

NodeHub's Licenses page keeps a cached complete catalog
(`licenses_get_licenses` walked, plus `licenses_get_all_ids`) so alias and
id search, status chips, and sort run locally, and a separate complete
`statistics_license_performance` walk for the live uptime and reward
overlay. That is heavier than the portal's one-page read on first build.
It is the opposite of an N+1: after the snapshot, filter, sort, search,
export, and row focus do not call the provider again. Rebuilding is one
walk, and the refresh control stays disabled until that walk finishes so a
second click cannot start another.

Per-license reads that are still one-id calls, by provider shape:

| Call | When NodeHub uses it | Bulk alternative the portal has |
| --- | --- | --- |
| `license_analytics_get_by_license` `{ licenseId, startDate, endDate }` | License detail history | `license_analytics_get_by_licenses` `{ p_license_ids, p_since }` returns `data ?? []` with no client-side shape. NodeHub keeps it source-only. It is not a drop-in for `statistics_license_daily`, which also returns `sumMicros`, `allocationCount`, and `buckets`. |
| `licenses_get_license_settings` `{ licenseId }` | Opened license | `licenses_bulk_save_license_settings` is a write. There is no bulk settings read. |
| `get_lease_id_by_license` `{ licenseid }` | Opened lease | No bulk lease-id read. Response includes `leaseCode`; NodeHub must not log or render it. |
| `license_holder_last_seen` | Evaluate, one license per call, captcha header | No bulk holder-health function. NodeHub caps a selection at the provider batch window. |
| `license_groups_get_by_id` | One group | `license_groups_get_all` already returns every group in one call. NodeHub uses that for the group picker. |

`licenses_get_by_ids` `{ p_ids: string[] }` is the bulk row fetch. NodeHub
does not need it while the catalog walk is the source of rows.

### `POST /functions/v1/licenses_get_licenses` — read

NodeHub id: `licenses.list`.

Portal `getLicenses` sends the caller object plus `skip` and `take`, then
strips `totalCount` off each row and returns `{ rows, total }`.
`getLicense` sends the same function with `skip: 0, take: 1`.
`getLicenseByDevice` sends `{ role: "ulo", skip: 0, take: 1, deviceId }`.

Body fields the portal list hook forwards:

| Param | Type | Notes |
| --- | --- | --- |
| `role` | `"uno"` or `"ulo"` | NodeHub list requests use `role: "uno"`. |
| `licenseId` | string | Single-license read. NodeHub then sends `skip: 0, take: 1` and does not send the list filters. |
| `page` | integer | 1-based. NodeHub sets `page = skip / take + 1`. |
| `pageSize` | integer | NodeHub sets it equal to `take`. |
| `enabled` | boolean | Captured NodeHub bootstrap sends `true`. On the portal this flag is also the React Query `enabled` option and is spread into the body when the caller set it. |
| `skip`, `take` | integers | NodeHub requires `skip % take === 0`, `take` from 1 to 1000, `skip` up to 100000. The directory probe is what needs a take above the old 100-row cap. |
| `search` | string | Portal debounces about 350ms. NodeHub accepts a trimmed string up to 120 characters when a caller sets it. The Licenses page searches the cached catalog locally instead of re-querying per keystroke. |
| `sortBy` | string | Portal sort dialog only offers `uptime` with `sortOrder` `asc` or `desc`. Omitting both is "Default". This is not the statistics sort key. |
| `sortOrder` | `"asc"` or `"desc"` | Paired with `sortBy`. |
| `isActive` | boolean | Optional. |
| `isLeased` | boolean | Optional. |
| `isBound` | boolean | Optional. |
| `isGrouped` | boolean | Optional. |
| `groupId`, `excludeGroupId` | string | Optional. |
| `attestation` | string | Portal UI: `attested`, `unattested`, `unknown`. `"all"` is not sent. |
| `flagged` | boolean or the portal's `"flagged"` / `"not_flagged"` | The portal filter chips use those two strings. NodeHub's list builder only forwards a boolean `isBound` / `isLeased`. It does not yet forward `flagged`, `attestation`, `sortBy`, `groupId`, or `isGrouped`. |
| `leaseState` | enum | Portal chips: `not_leased`, `awaiting_claim`, `leased`, `leased_no_device`, `leased_device`. NodeHub accepts that same set and derives it locally when the row does not carry it. `"all"` is not sent. |
| `deviceId` | string | ULO device lookup only. |

Validated row fields: `id`, optional `alias`, `leaseState`, booleans
`isBound`, `attested`, `isLeased`, `flagged`, `isOnline`, `inTransit`,
strings `ownerId`, `ownerWalletAddress`, `nodeId`, `leaseId`,
`leaseUserId`, `createdAt`, `updatedAt`, `deviceName`,
`activationStartAt`, `activationEndAt`, `leaseFrom`, `leaseTo`,
`validationLastSuccessAt`, `attestationTier`, `flagReason`, percentages
`leaseSharePercentage` and `leaseMinUptimePercentage`, nested `settings`
(`leaseDefaultSharePercentage`, `leaseDefaultDurationMonths`,
`leaseDefaultMinUptimePercentage`, `marketplaceOn`), `chainId`, `uptime`
in `[0, 1]`, and repeated `totalCount`. Owner wallet and lease identifiers
are subject data. NodeHub does not render a raw wallet on the inventory
table.

### `POST /rest/v1/rpc/licenses_get_all_ids` — read

NodeHub id: `licenses.ids`. Empty body unless a lease filter is set.

Portal body (snake_case, unlike the edge function):

| Param | Maps from |
| --- | --- |
| `is_activated` | `isActive` |
| `is_leased` | `isLeased` |
| `p_search` | `search` |
| `p_group_id` | `groupId` |
| `p_exclude_group_id` | `excludeGroupId` |
| `p_is_bound` | `isBound` |
| `p_is_grouped` | `isGrouped` |
| `p_attestation` | `attestation` |
| `p_lease_state` | `leaseState` |

NodeHub sends `p_lease_state` only. Response rows NodeHub validates:
`{ id, alias, isBound, attested, isLeased, attestationTier }`.

### `POST /rest/v1/rpc/statistics_license_performance` — read

NodeHub id: `statistics.license-performance`.

| Param | Type | Default | Notes |
| --- | --- | --- | --- |
| `sort` | enum | `"ups_all"` | Portal columns: `uptime`, `ups_24h`, `ups_7d`, `ups_30d`, `ups_all`. Clicking the active column flips `dir`. |
| `dir` | `"asc"` or `"desc"` | `"desc"` | |
| `search` | string | omitted | Portal placeholder: "Search license id or alias". NodeHub's contract builder does not forward `search` yet. |
| `groupId` | string | omitted | A real group id. |
| `ungrouped` | boolean | `false` | Portal sends `true` for the "Ungrouped" option. |
| `pageLimit` | integer | SDK `50`, UI `25` | NodeHub allows 1 … 1000 so the fleet probe can discover the provider's real page size. The fleet scan falls back to 25 when a larger probe is ignored. |
| `pageOffset` | integer | `0` | |

Row: `licenseId`, `alias` (nullable), `nodeId`, `groups` (list or null),
`leased`, `bound`, `flagged`, `uptime7d` (nullable fraction),
`ups24hMicros`, `ups7dMicros`, `ups30dMicros`, `upsAllMicros`,
`totalCount`. Rolling windows, as in the time table. NodeHub projects
group entries to `{ id, name, licenseCount }` when they are objects.

The portal statistics page also calls `statistics_fleet_summary` once
(`.limit(1)`, empty body) for the account tiles: `totalLicenses`,
`leasedLicenses`, `availableToLease`, `leased24h`, `boundLicenses`,
`leasedNotBonded`, `flaggedLicenses`, `ups24hMicros`, `ups7dMicros`,
`ups30dMicros`, `avgUptime`, `bestUptime`, `worstUptime`. NodeHub already
reads that summary for fleet views. The Licenses page counts chips from
the catalog snapshot so the chips and the rows cannot disagree. It does
not issue a second fleet-summary call.

### `POST /functions/v1/export_licenses` — read of a file, not a mutation of licenses

Portal `exportLicensesCsv(body)` returns CSV text. NodeHub builds the
filtered CSV in the browser from the snapshot it already holds, so export
does not call this function and does not re-walk the catalog.

### `POST /functions/v1/license_groups_get_all` — read

Empty invoke body. Rows: `{ id, name, licenseCount, licenseIds, licenses,
createdAt, updatedAt }`. Nested `licenses` are subject data. NodeHub uses
the group list for the inventory group picker.

### `POST /functions/v1/license_groups_get_by_id` — read

Body forwarded as the caller's object: `groupId`, `search`, `isActive`,
`isLeased`, `isBound`, `leaseState`, `sortBy`, `sortOrder`, `take`.
Source-only in NodeHub. The inventory does not open a group by paging this
function.

### Other license reads NodeHub already validates

| Id | Method and path | Body | Response |
| --- | --- | --- | --- |
| `licenses.uno-summary` | `POST /rest/v1/rpc/licenses_get_uno_licenses_summary?limit=1` | `{}` | One row: `totalLicensesCount`, `activeLicensesCount`, `leasedLicensesCount`, `boundLicensesCount`, `recentlyValidLicensesCount`. |
| `licenses.settings` | `POST /rest/v1/rpc/licenses_get_license_settings` | `{ licenseId }` | One row of default share, duration months, min uptime, `marketplaceOn`. |
| `lease.id-by-license` | `POST /rest/v1/rpc/get_lease_id_by_license` | `{ licenseid }` | `{ endAt, startAt, leaseCode, sharePercentage, minUptimePercentage }` or null. `leaseCode` stays off the page and out of logs. |
| `license.analytics-by-license` | `POST /rest/v1/rpc/license_analytics_get_by_license` | `{ licenseId, startDate, endDate }` | `{ date, uptime }`. Uptime is required and in `[0, 1]`. |
| `statistics.license-daily` | `POST /rest/v1/rpc/statistics_license_daily` | `{ licenseId, startDate, endDate }` | `{ date, uptime \| null, sumMicros, allocationCount, buckets[] }`. Dates are UTC days. Null uptime is unknown, not zero. |
| `statistics.license-events` | `POST /rest/v1/rpc/statistics_license_events` | `{ licenseId, day }` | Empty array was captured. A non-empty row shape is not. |
| `licenses.activation-credits` | `POST /rest/v1/rpc/licenses_get_activation_credits_balance` | `{}` | Scalar number. |
| `licenses.activation-credit-transactions` | `POST /rest/v1/rpc/licenses_get_activation_credit_transactions` | `{ skip, take }` default `0`, `20` | Only the empty array is validated. |
| `licenses.ban-list` | `POST /rest/v1/rpc/licenses_get_ban_list` | `{ p_page, p_page_size, p_sort_order: "desc", p_from?, p_to? }` | Only the empty array is validated. Portal reads `rows[0].totalCount`. |
| `licenses.active-leases-by-ulo` | `POST /rest/v1/rpc/licenses_count_active_leases_by_ulo` | `{ uloUserId }` | Scalar number. |

License writes exist on the portal and stay source-only here: activate,
ban, unban, bulk unban, create and end lease, bulk create and end leases,
save and delete settings, bulk save settings, device binding create and
end, alias update, group create, update, delete, member toggle, and bulk
member add. Lease create body, source-observed:
`{ durationMonths, licenseId, minUptimePercentage, sharePercentage }` with
portal control bounds 1–12 months and 0–100 for share and uptime.
Marketplace visibility clamps share to at least 50. This redesign does not
call any of them.

## Rewards, statistics, and account reads

| Id | Path | Kind | Body | Response |
| --- | --- | --- | --- | --- |
| `rewards.withdrawals` | `POST /rest/v1/rpc/rewards_get_withdrawals` | read | `{ isCompleted?, skip, take }` default skip 0, take 20 | `{ id, userId, amountMicros, bypassedMinimum, createdAt, externalId?, completedAt?, failedAt?, request?, quote?, settlement? }`. Request and settlement can carry payout destinations. |
| `rewards.daily-statistics` | `POST /rest/v1/rpc/statistics_incentives_daily` | read | NodeHub `{ scope: "all" }`. Portal also `startDate`, `endDate`, `nodeId` | `{ date, bucket, sumMicros, allocationCount }`. `date` is a UTC day. |
| `statistics.incentives-by-hour` | `POST /rest/v1/rpc/statistics_incentives_by_hour` | read | `{ endDate, scope: "all" }` plus portal `startDate`, `nodeId` | `{ hourUtc, sumMicros, allocationCount }`. |
| `statistics.withdrawals-summary` | `POST /rest/v1/rpc/statistics_withdrawals_summary?limit=1` | read | `{}` | `{ totalWithdrawnMicros, withdrawalCount, avgWithdrawalMicros, pendingMicros, pendingCount, lastWithdrawalAt, lastWithdrawalMicros }`. |
| `statistics.fleet-summary` | `POST /rest/v1/rpc/statistics_fleet_summary?limit=1` | read | `{}` | See the licenses section. Uptime fields are nullable fractions. |
| `kyc.status` | `POST /rest/v1/rpc/kyc_get_status` | read | `{}` | Status and timestamps. Raw name, address, and country are stripped before the dashboard. |
| `kyc.countries` | `GET /functions/v1/kyc_countries` | read | none | `{ countries: [{ code, name }] }`. Public. The only enabled upstream route of this kind besides bridge config. |
| `wallet.settings` | `POST /rest/v1/rpc/wallet_settings_get` | read | `{}` | Default lease share, duration, min uptime, marketplace flag. Wallet address is not part of the dashboard contract. |
| `messaging.conversations` | `POST /rest/v1/rpc/messaging_conversations_list` | read | `{}` | Conversation summaries. |
| `messaging.conversation` | `POST /rest/v1/rpc/messaging_conversation_get` | read | `{ p_conversation_id, p_take }` take 1…100, default 100. Portal also has cursor fields | Messages. |
| `messaging.conversation-for-lease` | `POST /rest/v1/rpc/messaging_conversation_get_for_lease` | read | `{ p_lease_id }` | `{ id, leaseId, unoUserId, uloUserId, createdAt, updatedAt, unoBlockedAt, uloBlockedAt, unoLastReadAt, uloLastReadAt }`. |
| `messaging.eligibility` | `POST /rest/v1/rpc/messaging_contact_eligibility_get` | read | `{ p_license_id, p_role }` | `{ isEligible, reason, activeLeaseId, conversationId, unoUserId, uloUserId, unoOptedIn, uloOptedIn }`. |
| `messaging.massMessageRecipients` | `POST /rest/v1/rpc/messaging_mass_message_recipients_get` | read | `{}` | `{ licenseId, licenseAlias, leaseId, conversationId, uloUserId }`. Large. |
| `messaging.opt-in` | `POST /rest/v1/rpc/messaging_opt_in_get` | read | `{}` | boolean. |
| `messaging.total-unread` | `POST /rest/v1/rpc/messaging_total_unread_count` | read | `{}` | Scalar. Source-only. NodeHub counts unread from conversation rows. |
| `bridge.transit-assets` | `POST /rest/v1/rpc/bridge_in_transit_assets` | read | `{ p_wallet_address, p_chain_id: 1 }` wallet from the session, never from the client | Transit rows. |
| `bridge.config` | `GET /bridge/config` | read | none | Public bridge configuration. |
| `bridge.quote` | `GET /bridge/quote?direction&licenseCount` | read | query | `{ dstChainId, gasUnits, gasPriceWei, estimatedCostWei, estimatedOwedWei, marginBps, sampledAt }`. |
| `bridge.requests` | `GET /bridge/requests?owner` | read | owner from the session | Request rows. |

### Withdrawals the literal scan misses

`functions.invoke` is called with a variable:

- `rewards_request_withdrawal` — default
- `rewards_request_withdrawal_bank` — `type === "bank"`
- `rewards_request_withdrawal_paypal` — `type === "paypal"`

Body is the quote/submit object. A Turnstile token is sent as
`x-turnstile-token` when present. These are writes. They are not in
NodeHub's route registry and this work does not add them.

Related reads and quotes, all disabled:

| Path | Kind | Body |
| --- | --- | --- |
| `POST /functions/v1/rewards_withdrawal_options` | read | empty invoke |
| `POST /functions/v1/rewards_request_withdrawal_quote` | read of a quote, not a submit | portal body object |
| `POST /functions/v1/withdrawal_quote_bank` | read of a quote | `{ method: "bank" default, amountMicros, destinationCurrency, bankCountry }` |
| `POST /rest/v1/rpc/rewards_compute_available_bank_withdrawal` | read | source-only, body not captured |
| `POST /rest/v1/rpc/bank_account_get` | read | empty. PII. Not a dashboard contract. |
| `POST /rest/v1/rpc/bank_account_save` | write | source-only |

## Catalog

Every name below was present as a literal in the 2026-10-13 portal bundle
unless marked dynamic. `read` / `write` follows the portal SDK: a get,
list, summary, or quote is a read; create, save, end, ban, send, enroll,
claim, and submit are writes. "NodeHub" is the route id when one exists.
"source-only" means the name is registered and disabled, with no response
validator. "validated" means `server/read-contracts.mjs` checks the body.

### Edge functions

| Name | Kind | NodeHub | Request |
| --- | --- | --- | --- |
| `cli_task_enroll` | write | source-only | body plus optional Turnstile header |
| `cli_task_verify_call` | write | source-only | not captured |
| `cli_task_verify_phone_number` | write | source-only | not captured |
| `email_validate` | read | source-only | not captured |
| `export_licenses` | read | source-only | body object, response text |
| `geolocation` | read | source-only | not captured |
| `kyc_cancel` | write | `kyc.cancel` | `{}` → `{ cancelled }` |
| `kyc_countries` | read | `kyc.countries` | GET, public |
| `kyc_sdk_token` | write | `kyc.sdk-token` | provider token. Do not store it |
| `kyc_start` | write | `kyc.start` | not captured |
| `license_activation_credits_purchase` | write | source-only | not captured |
| `license_groups_get_all` | read | `licenses.groups` validated | empty |
| `license_groups_get_by_id` | read | source-only | group id plus filters |
| `license_holder_last_seen` | read | evaluate adapter | body plus optional Turnstile header |
| `licenses_claim_lease` | write | source-only | body plus optional Turnstile header |
| `licenses_claim_marketplace` | write | source-only | not captured |
| `licenses_get_licenses` | read | `licenses.list` validated | see licenses section |
| `merge_account` | write | source-only | not captured |
| `messaging_mass_message_send` | write | separate reviewed send adapter, not this map's pages | body object |
| `messaging_send_message` | write | source-only route; a narrow adapter exists elsewhere | `{ leaseId, body }` body trimmed, 5000-character portal cap |
| `rewards_request_withdrawal_quote` | read | `rewards.withdrawal-quote` | body object |
| `rewards_withdrawal_options` | read | `rewards.withdrawal-options` | empty |
| `rewards_request_withdrawal` | write | not registered (dynamic) | submit body |
| `rewards_request_withdrawal_bank` | write | not registered (dynamic) | submit body |
| `rewards_request_withdrawal_paypal` | write | not registered (dynamic) | submit body |
| `sms_task_verify_message` | write | source-only | not captured |
| `submit_support_ticket` | write | source-only | multipart: email, subject, description, optional userType, wallet, licenseId |
| `survey_task_get_matches` | read | source-only | `{ deviceId, locale }` → `surveys` |
| `survey_task_start_session` | write | source-only | `{ deviceId, surveyId, locale }` → `{ entryLink, sessionId }` |
| `ugrid_enrol` | write | source-only | not captured |
| `withdrawal_quote_bank` | read | source-only | `{ method, amountMicros, destinationCurrency, bankCountry }` |

### RPC

| Name | Kind | NodeHub | Request |
| --- | --- | --- | --- |
| `bank_account_get` | read | registered, disabled | empty. PII |
| `bank_account_save` | write | source-only | not captured |
| `bridge_in_transit_assets` | read | `bridge.transit-assets` validated | `{ p_wallet_address, p_chain_id: 1 }` |
| `cli_task_admin_get_calls` | read | source-only | `{ skip, take, dateFrom, dateTo, status, search }` |
| `cli_task_admin_get_calls_summary` | read | source-only | empty, first row |
| `cli_task_admin_get_enrollments` | read | source-only | `{ p_skip, p_take, p_phone_number_country_code, p_is_active, p_search }` |
| `cli_task_get_device_state` | read | source-only | `{ p_device_id }` |
| `cli_task_get_user_enrollments` | read | source-only | empty |
| `cli_task_pause` | write | source-only | not captured |
| `cli_task_resume` | write | source-only | not captured |
| `cli_task_unenroll` | write | source-only | not captured |
| `communication_prefs_get` | read | source-only | not captured |
| `communication_pref_set` | write | source-only | not captured |
| `deregister_device_push_notification_tokens` | write | source-only | not captured |
| `email_canonical_claimed_for_self` | read | source-only | not captured |
| `get_lease_id_by_license` | read | `lease.id-by-license` validated | `{ licenseid }` |
| `invoice_profile_get` | read | source-only | empty |
| `invoice_profile_save` | write | source-only | not captured |
| `invoices_for_withdrawal` | read | source-only | not captured |
| `invoices_regenerate` | write | source-only | not captured |
| `kyc_get_status` | read | `kyc.status` validated | `{}` |
| `lease_extension_approve` | write | source-only | not captured |
| `lease_extension_bulk_extend` | write | source-only | not captured |
| `lease_extension_cancel` | write | source-only | not captured |
| `lease_extension_decline` | write | source-only | not captured |
| `lease_extension_extend` | write | source-only | not captured |
| `lease_extension_request` | write | source-only | not captured |
| `license_analytics_get_by_license` | read | `license.analytics-by-license` validated | `{ licenseId, startDate, endDate }` |
| `license_analytics_get_by_licenses` | read | source-only | `{ p_license_ids, p_since }` |
| `license_get_groups` | read | source-only | `{ p_license_id }` |
| `license_group_members_add_bulk` | write | source-only | `{ p_group_ids, p_license_ids }` |
| `license_group_members_toggle` | write | source-only | `{ p_group_ids, p_license_ids }` |
| `license_groups_create` | write | source-only | `{ p_name, p_license_ids? }` |
| `license_groups_delete` | write | source-only | `{ groupId }` |
| `license_groups_update` | write | source-only | `{ groupId, name }` |
| `license_owner_contact_get` | read | source-only | `{ p_licenseId }`. Contact PII |
| `licenses_activate_license` | write | source-only | not captured |
| `licenses_ban_ulo` | write | source-only | not captured |
| `licenses_bulk_create_license_leases` | write | source-only | not captured |
| `licenses_bulk_end_license_leases` | write | source-only | not captured |
| `licenses_bulk_save_license_settings` | write | source-only | not captured |
| `licenses_bulk_unban_ulo` | write | source-only | not captured |
| `licenses_count_active_leases_by_ulo` | read | `licenses.active-leases-by-ulo` validated | `{ uloUserId }` |
| `licenses_create_license_device_binding` | write | source-only | not captured |
| `licenses_create_license_lease` | write | source-only | `{ durationMonths, licenseId, minUptimePercentage, sharePercentage }` |
| `licenses_delete_license_settings` | write | source-only | not captured |
| `licenses_end_license_device_bindings` | write | source-only | not captured |
| `licenses_end_license_lease` | write | source-only | not captured |
| `licenses_get_activation_credit_transactions` | read | validated empty | `{ skip, take }` |
| `licenses_get_activation_credits_balance` | read | `licenses.activation-credits` validated | `{}` |
| `licenses_get_all_ids` | read | `licenses.ids` validated | see licenses section |
| `licenses_get_ban_ids` | read | source-only | not captured |
| `licenses_get_ban_licenses` | read | source-only | `{ p_ban_id }` observed at the call site |
| `licenses_get_ban_list` | read | validated empty | `{ p_page, p_page_size, p_from?, p_to?, p_sort_order }` |
| `licenses_get_by_ids` | read | source-only | `{ p_ids }` |
| `licenses_get_license_settings` | read | `licenses.settings` validated | `{ licenseId }` |
| `licenses_get_marketplace_licenses` | read | source-only | `{ limit, inputCursor, isActive, maxUptime, minLeaseDuration, minUloShare, search }` |
| `licenses_get_uno_licenses_summary` | read | `licenses.uno-summary` validated | `{}` plus `limit=1` |
| `licenses_save_license_settings` | write | source-only | not captured |
| `licenses_unban_ulo` | write | source-only | not captured |
| `licenses_update_license_alias` | write | narrow alias adapter elsewhere | not the generic registry route |
| `messaging_contact_eligibility_get` | read | `messaging.eligibility` validated | `{ p_license_id, p_role }` |
| `messaging_conversation_block` | write | source-only | not captured |
| `messaging_conversation_get` | read | `messaging.conversation` validated | `{ p_conversation_id, p_take }` |
| `messaging_conversation_get_for_lease` | read | validated | `{ p_lease_id }` |
| `messaging_conversation_mark_read` | write | source-only | not captured |
| `messaging_conversations_list` | read | `messaging.conversations` validated | `{}` |
| `messaging_mass_message_recipients_get` | read | validated | `{}` |
| `messaging_opt_in_get` | read | `messaging.opt-in` validated | `{}` |
| `messaging_opt_in_set` | write | source-only | not captured |
| `messaging_total_unread_count` | read | registered, disabled | `{}` |
| `news_get_feed` | read | source-only | not captured |
| `news_get_post` | read | source-only | not captured |
| `register_device_push_notification_token` | write | source-only | not captured |
| `rewards_compute_available_bank_withdrawal` | read | source-only | not captured |
| `rewards_get_allocations` | read | `rewards.allocations` validated | see tasks section |
| `rewards_get_allocations_summary` | read | validated | `{}` plus `limit=1` |
| `rewards_get_balance` | read | `rewards.balance` validated | `{}` |
| `rewards_get_withdrawals` | read | validated | `{ isCompleted?, skip, take }` |
| `sms_task_pause` | write | source-only | not captured |
| `sms_task_resume` | write | source-only | not captured |
| `statistics_fleet_summary` | read | validated | `{}` plus `limit=1` |
| `statistics_incentives_by_hour` | read | validated | `{ endDate, scope, startDate?, nodeId? }` |
| `statistics_incentives_daily` | read | `rewards.daily-statistics` validated | `{ scope, startDate?, endDate?, nodeId? }` |
| `statistics_license_daily` | read | validated | `{ licenseId, startDate, endDate }` |
| `statistics_license_events` | read | validated empty | `{ licenseId, day }` |
| `statistics_license_performance` | read | validated | see licenses section |
| `statistics_withdrawals_summary` | read | validated | `{}` plus `limit=1` |
| `survey_get_sessions` | read | source-only | portal passes `{}` or the caller object |
| `ugrid_enrolment_end` | write | source-only | not captured |
| `ugrid_list` | read | source-only | not captured |
| `ugrid_summary` | read | source-only | not captured |
| `user_contacts_get` | read | registered, disabled | `{}`. PII |
| `user_contacts_save` | write | source-only | not captured |
| `wallet_settings_get` | read | `wallet.settings` validated | `{}` |
| `wallet_settings_save` | write | registered, disabled | not captured |

### Protocol forwarding (2026-11-28 bundle, source-only)

Seen as literals in the live portal bundle on 2026-11-28. All are registered
disabled as `write-unknown` with no adapter, proxy, validator or contract.

| Name | Kind | NodeHub |
| --- | --- | --- |
| `protocol_forwarding_get_state`, `_opt_in`, `_pause`, `_resume`, `_get_current`, `_accept`, `_decline` (RPC) | unknown | source-only, not captured |
| `protocol_forwarding_offer_share`, `protocol_forwarding_report` (edge functions) | unknown | source-only, not captured |

### Auth, not in the bundle as RPC names

| Id | Path | Kind |
| --- | --- | --- |
| `auth.web3` | `POST /auth/v1/token?grant_type=web3` | write. Session exchange. Not called from this map. |
| `auth.refresh` | `POST /auth/v1/token?grant_type=refresh_token` | write |
| `auth.logout` | `POST /auth/v1/logout?scope=` | write |
| `auth.user` | `GET /auth/v1/user` | read |

## Page controls

Tasks (`#/tasks`) and Licenses (`#/licenses`) after this pass. No control
on either page calls a write.

### Tasks

| Control | Calls |
| --- | --- |
| Shell Refresh | Account summary, including `rewards_get_allocations_summary` for `pendingAmountMicros`, then the page re-reads allocations. |
| Allocation page (Previous / Next) | `POST /rest/v1/rpc/rewards_get_allocations` with `skip` / `take` 20. |
| Search | No request. Filters the loaded page. Changing the query does not reset the page, so it does not refetch. |
| Export page | No request. CSV of the visible rows. |
| Family chips, including All | No request. The account-wide counts come from the single `/api/rewards/daily-allocations` walk, which pages `rewards_get_allocations` at the probed size. |
| Pending info | No request. Tooltip over the one status line. |
| Gated-analytics info | No request. There is no per-task aggregate to call. |
| Retry | Same allocation page read and the same family walk. |
| Review reward history, Inspect license history | In-app navigation only. |

Removed as controls that were not actions: the empty "Workspace context"
banner, the two yellow essays (account pending, pending unlocks), the four
large metric cards, the task-family card, the gated-analytics card, and the
workspace-actions card. Their facts are the slim strip, one status line,
and the info buttons.

### Licenses

| Control | Calls |
| --- | --- |
| Shell Refresh | Account summary. Does not by itself restart the catalog walk. |
| Refresh inventory | One catalog rebuild: paged `licenses_get_licenses` plus `licenses_get_all_ids`. Disabled while that walk is in progress. |
| Fleet scan control | One `statistics_license_performance` walk for the live uptime and reward overlay. Auto-starts beside the catalog. |
| Search, status chips, sort menu, column sort, reward window, UNO / ULO / Both, mask ids, clear | No request. They run on the snapshot and the overlay. |
| Select, shift-click, select-all, clear selection | No request. |
| Export CSV | No request. The filtered rows already on screen. `export_licenses` is not called. |
| Row focus | No request. Opens the detail drawer. |
| Close drawer, Escape | No request. |
| Open full workspace | No provider call from the click. The detail route then reads settings, lease id, and daily stats for that one license. |
| View rewards, View trends | Navigation. |
| Copy ID | Clipboard only. |
| Add to pool | In-app handoff to License Pass. No provider write. |
| Evaluate | `POST /api/licenses/evaluate`, which reads `license_holder_last_seen` once per license, capped. |
| Add to group | `license_groups_get_all` to list groups. The membership write stays on its existing unapproved gate and is not sent from this page. |
| Alias, settings, revoke, extend | Open the existing license workspace. Those writes were not changed. |

Dead controls: none. Evaluate reports unavailable when the provider route
cannot answer; it is not a button wired to nothing. The group membership
write is still refused by the approval gate. The empty workspace-context
banner was noise, not an action, and it is no longer shown when nothing is
focused.

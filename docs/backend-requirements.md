# UNO Dashboard backend requirements

Status: draft, based on a read-only review of the authorized Unetwork portal and
its browser bundle/network surface plus anonymous public-route probes. Last
reviewed: 2026-09-13.

Current implementation update: provider-audience Web3/session and 23 captured
account reads are wired in explicit **loopback-only** live mode. Comet/Coinbase
signing and the server-held session path were accepted by the provider. The
upstream accepts replay of a still-valid signed message, so NodeHub's local
one-use challenge remains a required control; this is not production readiness
or complete populated-account proof. Historical inventory rows below describe
evidence levels; they do not override the separate local live-read allowlist.

This document separates what is known from what is only proposed. A route name
is not an API contract: request method, headers, body, response schema, tenant
boundary, and permission behavior still need a redacted capture before the
route can be enabled.

## 1. Product boundary

The first backend milestone is a read-only server-side adapter for the rewards
dashboard. It should provide a stable application API to the React frontend and
keep upstream details, credentials, and session material off the browser.

The backend must not currently:

- submit withdrawals or bridge transfers;
- send or modify messages, opt-ins, wallet settings, or KYC data;
- guess a SIWE payload, nonce, token format, or upstream write endpoint;
- accept an arbitrary upstream URL, wallet owner, or user id from the client;
- persist or log raw access tokens, refresh tokens, signatures, cookies, KYC
  documents, or message bodies.

The UI does not import a client-side financial dataset. It requires a real
Unetwork session to load account data through the live BFF. `BFF_MODE=fixture`
remains a synthetic HTTP test harness, not a way to authenticate the product
UI. The default backend mode remains disabled. `src/lib/api-contract.ts` is
an evidence register; `server/live-data.mjs` is the explicit local live-read
adapter, and `server/wallet-session.mjs` owns the real exchange/session flow.

The local adapter also supports bounded `page` queries for license inventory,
fleet performance, rewards payouts, and allocations. `server/read-query.mjs`
maps these to captured page/offset fields and rejects other client filters.
The UI distinguishes unavailable histories from successful empty results.
These paths have contract, HTTP, and render tests; populated-account live paging
still belongs to acceptance. Selected-license lease/settings reads additionally
recheck current membership and the explicit owner wallet, redact lease codes,
and return partial state when optional detail sources fail. Lease mutations are
not enabled.

This is a behavioral, clean-room implementation boundary: use only public
Unetwork information and observations from the owner's authorized account. Do
not copy another dashboard's source, static assets, branding, bundled code, or
proprietary text, and do not probe other accounts or bypass access controls.

## 2. Evidence levels

| Level | Meaning | How it may be used |
| --- | --- | --- |
| Confirmed/observed | A host, route, browser request, or source behavior was observed during the portal review. | Record it in the allowlist and use it to plan the next capture. Do not infer its payload or permission model. |
| Proposed | A safe design choice for our backend, such as a server-side adapter or a normalized dashboard response. | Implement behind tests and feature flags. It is not evidence about Unetwork. |
| Unknown/gated | The value is needed for a production integration but has not been verified. | Keep the capability disabled and add a capture/owner decision to the acceptance checklist. |

## 3. Known upstream origins

| Role | Origin | Known surface |
| --- | --- | --- |
| Portal | `https://manage.unetwork.io` | Browser application and wallet sign-in flow. |
| Primary API | `https://api.unityedge.io` | Supabase-style Auth, REST/RPC, Edge Functions, and Realtime traffic. |
| Bridge API | `https://unityedge.io/api/v1` | Bridge configuration and owner-scoped request history. |
| Realtime transport | `wss://api.unityedge.io/realtime/v1/websocket` | Signed-in WebSocket handshake observed; it joins a user-scoped messaging topic, but event and recovery contracts remain unknown. |

One read-only function response exposed permissive CORS headers during review.
That is not a complete CORS policy. Our application backend must use an explicit
frontend-origin allowlist and must not copy an upstream `Access-Control-Allow-Origin: *`
policy to the dashboard.

## 4. Observed endpoint inventory

The following routes are known by name. A live signed-in capture now supplies
request/method/status evidence for the rows marked network-observed below. The
explicit loopback adapter enables only the separately tested read allowlist;
source-only routes and all mutations remain disabled.

| Area | Upstream route | Evidence | Safety state |
| --- | --- | --- | --- |
| Auth | `POST /auth/v1/token?grant_type=web3` | Source-observed | Auth-sensitive; gated until exact exchange and replay protections are verified. |
| Auth | `POST /auth/v1/token?grant_type=refresh_token` | Network-observed + source-observed | Signed-in DevTools log shows the refresh grant; body shape is `{ refresh_token }` from the bundle, but rotation/expiry/error behavior remains unknown. |
| Auth | `POST /auth/v1/logout?scope={scope}` | Source-observed | Supabase auth client invokes logout with `scope` `global`, `local`, or `others`; revocation and session invalidation are unverified. |
| Auth | `GET /auth/v1/user` | Network-observed | Signed-in `200` read observed; identity response is deliberately not stored. |
| Licenses | `POST /functions/v1/license_groups_get_all` | Network-observed | Signed-in `200`; returns group records with nested subject-sensitive license rows. |
| Licenses | `POST /functions/v1/license_groups_get_by_id` | UI-surface observed + source-observed | Opening a group renders a paginated license view, but the exact function payload, non-empty response schema, and group subject boundary were not captured. It remains source-only. |
| Licenses | `POST /functions/v1/licenses_get_licenses` | Network-observed | Signed-in `200`; live bootstrap body is `{ role: "uno", page: 1, pageSize: 20, enabled: true, skip: 0, take: 20 }`. |
| Licenses | `POST /rest/v1/rpc/licenses_get_all_ids` | Network-observed | Signed-in `200`; live bootstrap body is `{}` and returns compact ID/status rows. |
| Licenses | `POST /rest/v1/rpc/licenses_get_activation_credits_balance` | Network-observed | Signed-in `200`; empty body and scalar response observed. |
| Licenses | `POST /rest/v1/rpc/licenses_get_activation_credit_transactions` | Network-observed, empty-only | Settings page sends `{ skip: 0, take: 20 }` and the current account returns `[]`; non-empty transaction schema and balance semantics are still unknown. |
| Licenses | `POST /rest/v1/rpc/licenses_get_uno_licenses_summary?limit=1` | Network-observed | Signed-in `200`; empty body, `limit=1`, and count fields observed. |
| Licenses | `POST /rest/v1/rpc/licenses_get_ban_list` | Network-observed, empty-only | Signed-in `200`; live body is `{ p_page: 1, p_page_size: 20, p_sort_order: "desc" }` and the current account returned `[]`; non-empty row schema remains unknown. |
| License detail | `POST /rest/v1/rpc/license_analytics_get_by_license` | Network-observed | License detail `200`; body is `{ licenseId, startDate, endDate }`; response is an array of `{ date, uptime }` rows. Subject binding remains unverified. |
| License detail | `POST /rest/v1/rpc/licenses_get_license_settings` | Network-observed | License detail `200`; body is `{ licenseId }`; response contains lease-policy fields and a license ID. Subject binding remains unverified. |
| License detail | `POST /rest/v1/rpc/get_lease_id_by_license` | Network-observed | Lease tab `200`; body uses lowercase `{ licenseid }`; response includes a sensitive `leaseCode` and lease dates/policy. |
| License detail | `POST /rest/v1/rpc/licenses_count_active_leases_by_ulo` | Network-observed | Settings tab `200`; body is `{ uloUserId }`; scalar response observed, but ULO subject authorization remains unverified. |
| License detail | `POST /rest/v1/rpc/license_get_groups` | Network-observed empty | Settings tab sends `{ p_license_id }` and the current account returned `[]`; non-empty group schema remains unknown. |
| Licenses | `POST /rest/v1/rpc/licenses_get_uno_licenses_summary` | Source-observed | Read-only route observed; schema and authorization unknown. |
| Rewards | `POST /rest/v1/rpc/rewards_get_balance` | Network-observed | Signed-in `200`; empty body and scalar integer micro-unit response observed. |
| Rewards | `POST /rest/v1/rpc/rewards_get_allocations` | Network-observed | Signed-in `200`; live bootstrap body is `{ skip: 0, take: 20 }`; rows contain subject/license/node identifiers. |
| Rewards | `POST /rest/v1/rpc/rewards_get_allocations_summary?limit=1` | Network-observed | Signed-in `200`; empty body, `limit=1`, and five-metric summary row observed. |
| Rewards | `POST /rest/v1/rpc/rewards_get_withdrawals` | Network-observed | Signed-in `200`; live bootstrap body is `{ skip: 0, take: 20 }`; top-level and nested history fields are captured below. |
| Rewards | `POST /rest/v1/rpc/statistics_incentives_daily` | Network-observed | Signed-in `200`; the Statistics “All” view sends `{ scope: "all" }` and returns daily rows. |
| Statistics | `POST /rest/v1/rpc/statistics_incentives_by_hour` | Network-observed | Signed-in `200`; Generated Incentives sends `{ endDate, scope: "all" }` and returns `{ hourUtc, sumMicros, allocationCount }` rows. |
| Statistics | `POST /rest/v1/rpc/statistics_withdrawals_summary?limit=1` | Network-observed | Signed-in `200`; Account sends `{}` with `limit=1` and receives one aggregate row. |
| Statistics | `POST /rest/v1/rpc/statistics_fleet_summary?limit=1` | Network-observed | Signed-in `200`; Licenses sends `{}` with `limit=1` and receives one fleet aggregate row. |
| Statistics | `POST /rest/v1/rpc/statistics_license_performance` | Network-observed | Signed-in `200`; Licenses sends `{ sort: "ups_all", dir: "desc", ungrouped: false, pageLimit: 25, pageOffset: 25 }` on the second page and receives license performance rows; `alias` may be `null`. |
| Statistics | `POST /rest/v1/rpc/statistics_license_daily` | Network-observed | License detail sends `{ licenseId, startDate, endDate }`; response rows contain `{ date, uptime, sumMicros, allocationCount, buckets }`. Rows can be sparse; license authorization and range semantics remain unverified. |
| Statistics | `POST /rest/v1/rpc/statistics_license_events` | Network-observed, empty-only | License detail sends `{ licenseId, day }`; the captured day returned `[]` with 200. Non-empty event rows and license authorization remain unknown. |
| KYC | `POST /rest/v1/rpc/kyc_get_status` | Network-observed | Signed-in `200`; raw response contains KYC PII and must be reduced to a minimal status projection. |
| KYC | `GET /functions/v1/kyc_countries` | Public-read probe | Returns `{ countries: [{ code, name }] }` structurally; values are not stored. |
| Wallet | `POST /rest/v1/rpc/wallet_settings_get` | Network-observed | Signed-in `200`; empty body; response includes a wallet address plus license policy fields. |
| Wallet | `POST /rest/v1/rpc/user_contacts_get` | Network-observed | Signed-in `200`; empty body; response includes contact values and user IDs, so it is PII-sensitive. |
| Messaging | `POST /rest/v1/rpc/messaging_conversations_list` | Network-observed | Signed-in `200`; live body is `{}`; conversation summaries include sensitive message context. |
| Messaging | `POST /rest/v1/rpc/messaging_conversation_get` | Source-observed | Message-detail route exists with cursor parameters; raw message content is outside the dashboard contract. |
| Messaging | `POST /rest/v1/rpc/messaging_total_unread_count` | Source-observed | Bundle exposes the RPC, but the current page computes its badge from conversation rows and did not call it. |
| Messaging | `POST /rest/v1/rpc/messaging_contact_eligibility_get` | Network-observed | License detail `200`; body is `{ p_license_id, p_role }`; response includes eligibility plus lease/conversation/user IDs, so subject boundary remains unverified. |
| Messaging | `POST /rest/v1/rpc/messaging_conversation_get_for_lease` | Network-observed | License detail `200`; body is `{ p_lease_id }`; metadata response contains lease, conversation, UNO, and ULO identifiers. Message content was not returned. |
| Messaging | `POST /rest/v1/rpc/messaging_opt_in_get` | Network-observed | Signed-in `200`; empty body and boolean response observed. |
| Wallet/KYC | `POST /functions/v1/kyc_sdk_token` | Source-observed | Provider token route exists in the bundle; token handling and provider contract are unknown and remain disabled. |
| Wallet/KYC | `POST /functions/v1/kyc_start` | Source-observed | KYC start mutation exists in the bundle; provider payload, webhook, and retention contract are unknown. |
| Wallet/KYC | `POST /functions/v1/kyc_cancel` | Source-observed | The 2026-09-15 bundle calls this edge function from `cancelPending()` with `{ body: {} }` and reads `cancelled`; it replaced the `/rest/v1/rpc/kyc_cancel_pending` call, and stays disabled. |
| Wallet | `POST /rest/v1/rpc/bank_account_get` | Source-observed | Bank-account read exists in the bundle; it is financial PII and cannot enter the dashboard contract. |
| Wallet | `POST /rest/v1/rpc/wallet_settings_save` | Source-observed | Wallet policy mutation exists in the bundle; exact body, CSRF, audit, and confirmation behavior are unknown. |
| Rewards | `POST /functions/v1/rewards_withdrawal_options` | Source-observed | Payout-option read exists in the bundle; eligibility and provider semantics are unknown. |
| Rewards | `POST /functions/v1/rewards_request_withdrawal_quote` | Source-observed | Payout quote route exists in the bundle; it is not a withdrawal authorization or submit contract. |
| Bridge | `POST /rest/v1/rpc/bridge_in_transit_assets` | Network-observed | Signed-in `200`; live body contains session-derived wallet plus chain ID; current response was empty. |
| Bridge | `GET /bridge/config` | Public-read probe | Returns `{ chains: [{ bridgeAddress, chainId, claimRequired, licenseAddress, name, nodeAddress }] }` structurally; values are not stored. |
| Bridge | `GET /bridge/quote?direction={direction}&licenseCount={licenseCount}` | Network-observed | Signed-in `200`; live bridge detail view requested `eth_to_wmc` with a derived asset count and returned gas/cost/margin/timestamp fields. |
| Bridge | `GET /bridge/requests?owner={walletAddress}` | Network-observed | Signed-in `200` empty response observed; owner is client-supplied upstream and must be derived server-side by our BFF. |
| Realtime | `/realtime/v1/websocket` | Network-observed | Signed-in `101` handshake joins `realtime:messaging:user:<subject>` with an auth-bearing Phoenix `phx_join`; only join reply and heartbeat frames were observed. Application event schema, authorization changes, replay, reconnect, and missed-event recovery remain unknown. |

### 4.1 Current probe evidence

On 2026-09-12, anonymous `GET` probes returned:

- `https://unityedge.io/api/v1/bridge/config` → `200` JSON;
- `https://api.unityedge.io/functions/v1/kyc_countries` → `200` JSON;
- `https://api.unityedge.io/rest/v1/rpc/rewards_get_balance` → `401` JSON.

The same anonymous `GET` probe returned `401` for the other Auth, License,
Rewards, KYC-status, Wallet, Messaging, and Bridge-status routes. This confirms
that those surfaces are not public, but does not prove their authenticated
request method or body. An `OPTIONS` probe advertised `POST, OPTIONS` for the
two license Edge Functions above; they remain disabled until an authorized
capture verifies the complete contract.

Only the first two public response shapes are enabled. The signed-in route
shapes are represented by synthetic structural examples in
`server/fixtures/authenticated-reads.redacted.json` and validated in
`server/bff.test.mjs`; those fixtures do not enable authenticated reads. The
`401` result is evidence that a rewards read requires an authenticated
contract; it is not evidence of the correct auth header or request method.

### 4.1.1 Signed-out wallet entry

An isolated signed-out in-app tab confirmed the portal navigation path
`/` → `/auth/role` → `/auth/wallet-connect?role=uno`. The final page presents
“Connect Wallet” and “No wallet connected”. No wallet connection, signature,
nonce request, or account action was invoked during this check, so it does not
resolve the SIWE exchange contract.

### 4.1.2 Controlled disposable-wallet authentication

On 2026-09-12, a newly created, unfunded wallet in an isolated Chrome profile
was connected to the portal and approved one wallet-authentication signature.
The portal prompted MetaMask to add World Mobile Chain (`chainId: 869`) and
then displayed this redacted SIWE-like message:

```text
unitynodes.io wants you to sign in with your Ethereum account:
<redacted test wallet address>

I accept the Unetwork Terms of Service: https://unitynodes.io/terms
URI: https://unitynodes.io
Version: 1
Chain ID: 869
Issued At: <captured timestamp, redacted>
```

MetaMask identified the requesting site as `manage.unetwork.io`, so the live
request has a `manage.unetwork.io` to `unitynodes.io` domain/URI mismatch. The
message contained no nonce, expiration, request ID, or resources field. The
signature succeeded and the portal redirected to `/wizard/step-1`, which
showed empty-account marketplace defaults. With explicit authorization for the
disposable test account, the defaults were continued and saved: 50%/50% share,
six-month lease duration, 99% minimum uptime, and marketplace visibility
enabled. The portal then opened `/home` and reported `0.00` total network
incentives, `0.00` today, `0.00` for the last seven days, and zero total,
leased, and bound licenses. The Network Incentives page also reported zero
available, pending, and earned values; the Bridge and Statistics pages had no
populated account data. This confirms the empty-account dashboard path and
real zero-value behavior, but not enough to enable the auth broker or any
authenticated BFF route.

### 4.2 Signed-in read capture

On 2026-09-12, an authorized Comet session was used to navigate the portal
pages and inspect only completed read requests. No form, save, withdrawal,
bridge transfer, message, QR-generation, logout, or KYC action was invoked.
The following completed with `200 OK` in the signed-in session:

| Route | Live request shape | Observed response shape | Boundary |
| --- | --- | --- | --- |
| `GET /auth/v1/user` | No body | Authenticated identity object | Do not persist raw identity fields. |
| `POST /auth/v1/token?grant_type=refresh_token` | `{ refresh_token: <redacted> }` | Refresh grant request observed; response contains session material and was not retained | Rotation, expiry margin, failure behavior, and browser/session binding remain open. |
| `POST /rest/v1/rpc/rewards_get_balance` | `{}` | Scalar integer micro-unit amount | Token metadata/precision policy remains open. |
| `POST /rest/v1/rpc/rewards_get_allocations` | `{ skip: 0, take: 20 }` | Allocation rows with amount, timestamps, task, node/license, and subject IDs | Strip or hash identifiers in fixtures and logs. |
| `POST /rest/v1/rpc/rewards_get_allocations_summary?limit=1` | `{}` | Five integer micro-unit summary metrics | Do not convert to USD without an authoritative rate/source. |
| `POST /rest/v1/rpc/statistics_incentives_daily` | `{ scope: "all" }` | Rows `{ date, bucket, sumMicros, allocationCount }` | Date timezone/boundary semantics remain open. |
| `POST /rest/v1/rpc/statistics_incentives_by_hour` | `{ endDate: <current date>, scope: "all" }` | Rows `{ hourUtc, sumMicros, allocationCount }` | Source also supports `startDate`/`nodeId`; hour timezone and range semantics remain open. |
| `POST /rest/v1/rpc/statistics_withdrawals_summary?limit=1` | `{}` | One row `{ totalWithdrawnMicros, withdrawalCount, avgWithdrawalMicros, pendingMicros, pendingCount, lastWithdrawalAt, lastWithdrawalMicros }` | Payout status/eligibility semantics remain open. |
| `POST /rest/v1/rpc/statistics_fleet_summary?limit=1` | `{}` | One row with fleet counts, uptime values, and `ups*Micros` aggregates | Whether this is account-scoped, fleet-scoped, or role-scoped needs authorization evidence. |
| `POST /rest/v1/rpc/statistics_license_performance` | `{ sort: "ups_all", dir: "desc", ungrouped: false, pageLimit: 25, pageOffset: 0 }` | Rows `{ licenseId, alias, nodeId, groups, leased, bound, flagged, uptime7d, ups24hMicros, ups7dMicros, ups30dMicros, upsAllMicros, totalCount }` | `alias` may be `null`; identifiers and group data require normalization; search/group filters remain unverified. |
| `POST /rest/v1/rpc/statistics_license_daily` | `{ licenseId, startDate, endDate }` | Rows `{ date, uptime: number or null, sumMicros, allocationCount, buckets: string[] }`; observed detail response contained sparse daily rows and live null uptime | Null uptime means unknown, not zero. Date-range semantics, owner-reward attribution, pending inclusion, row authorization, and subject binding remain open. |
| `POST /rest/v1/rpc/rewards_get_withdrawals` | `{ skip: 0, take: 20 }` | Withdrawal rows include `id`, `externalId`, `userId`, `amountMicros`, `bypassedMinimum`, timestamps, nested request/quote, and settlement fields | Nested request data includes a wallet address and payout quote; normalize/redact it. History only; no submit contract was found. |
| `POST /rest/v1/rpc/kyc_get_status` | `{}` | Status/gate/timestamp fields plus raw identity/address fields | BFF must remove `verifiedAddress`, `verifiedName`, residence details, raw verification URLs, and free-form provider failure text. |
| `POST /rest/v1/rpc/wallet_settings_get` | `{}` | Wallet address plus license policy fields | Return policy flags only until wallet-address handling is approved. |
| `POST /rest/v1/rpc/messaging_conversations_list` | `{}` | Conversation summaries containing wallet/license context and message previews | The live request did not include a role filter; never include message bodies in dashboard bootstrap. |
| `POST /rest/v1/rpc/messaging_opt_in_get` | `{}` | Boolean | Read is observed; mutation is still unknown and disabled. |
| `POST /rest/v1/rpc/user_contacts_get` | `{}` | Array of `{ userId, type, value, ... }` | Contact values are PII; do not expose them in the dashboard contract. |
| `POST /rest/v1/rpc/bridge_in_transit_assets` | `{ p_wallet_address: <session wallet>, p_chain_id: 1 }` | Array; empty for the current account | Wallet must be derived from the authenticated subject. |
| `GET /bridge/requests?owner=<session wallet>` | Owner query parameter | Array; empty for the current account | Upstream request showed no visible bearer header; this does not prove public access or safe subject binding. |
| `POST /rest/v1/rpc/licenses_get_licenses` | `{ role: "uno", page: 1, pageSize: 20, enabled: true, skip: 0, take: 20 }` | Rich license rows with owner/device/lease/settings/status fields | Normalize and redact before returning anything. |
| `POST /rest/v1/rpc/licenses_get_all_ids` | `{}` | Compact ID/alias/bound/attestation/lease rows | IDs and aliases are subject-sensitive. |
| `POST /rest/v1/rpc/licenses_get_activation_credits_balance` | `{}` | Scalar number | Do not treat the value as spendable until its semantics are verified. |
| `POST /rest/v1/rpc/licenses_get_ban_list` | `{ p_page: 1, p_page_size: 20, p_sort_order: "desc" }` | Array; empty for the current account | Pagination and row schema still need a non-empty redacted fixture. |
| `POST /functions/v1/license_groups_get_all` | POST with no meaningful body observed | Group rows `{ id, name, licenseCount, licenseIds, licenses, createdAt, updatedAt }` | The nested `licenses` data is rich and sensitive; do not enable as a generic groups proxy. |

The signed-in RPC requests carried a browser bearer token and publishable
client key. Those values were used only to establish the observation and were
not copied into this repository. The bridge history request included a wallet
owner query and permissive upstream CORS headers; our BFF must still derive the
owner from its authenticated subject and must never forward a client-supplied
wallet selector.

The current Comet trace makes the host boundary explicit: the portal’s auth
and RPC calls use `https://api.unityedge.io`, while bridge configuration and
request history use `https://unityedge.io/api/v1`. The signed-in refresh grant
and user lookup both returned `200`; this establishes session continuity only,
not refresh rotation, logout revocation, or a safe wallet-to-subject mapping.
No raw bearer value, cookie, wallet address, identity object, or message body
was retained.

A fresh signed-in reload of `/home` recorded the dashboard bootstrap as the
known auth/user, KYC-status, messaging-summary, wallet-settings, rewards,
license-summary, bridge-history, and Realtime calls above. It did not request a
token symbol/decimals endpoint, a USD price/rate endpoint, or a notification
feed. Web3Modal configuration/project-limit requests were sent to the external
WalletConnect service and are not Unetwork account APIs.

The live captures also resolve several source-versus-runtime differences:
the current allocations bootstrap uses only `skip`/`take`, the Statistics “All”
view uses only `scope: "all"`, the licenses list sends an explicit paging/body
object, and the allocation summary uses `limit=1` with an empty body. Optional
filters found in source remain unverified until exercised with a redacted
fixture.

The same sweep found client infrastructure that is not part of the Unetwork
BFF contract: Web3Modal configuration and project-limit reads, WalletConnect
chain RPC reads, and an injected-wallet relay websocket. Their identifiers and
keys were not retained. They should remain browser/provider concerns unless a
separate provider integration is intentionally approved. Cloudflare Turnstile
assets also load when the account email-change flow opens; no challenge was
solved and no email-change request was submitted.

The signed-in Notifications page was then loaded with a cleared network log:
it rendered an empty state and made no application read beyond cached/static
browser resources. The Support page likewise rendered a client-side report
form without a read API; its submit action remains the source-only
`submit_support_ticket` mutation and was not invoked.

The current bundle-to-registry audit also found 74 additional source-only RPC
and Edge Function names covering CLI tasks, lease extensions, license
management, push tokens, news/surveys, support, bank/withdrawal helpers, and
messaging actions. They are recorded in `server/source-routes.mjs` and merged
into the server inventory, but every one remains disabled because its exact
request, response, authorization, and side-effect contract is unverified.
This prevents a future generic proxy from accidentally exposing a route merely
because its name appeared in the client bundle.

The current entry bundle and 84 fetched same-origin lazy JavaScript assets were
also scanned recursively. The scan found 88 distinct RPC literals and 26 Edge
Function literals, all represented in the registry with zero unregistered
names. Runtime page captures for Licenses, Messages, Withdrawals, Network
Incentives, Statistics (including the 24-hour view), Bridge, Settings, and
Notifications matched the recorded route inventory. WalletConnect/Reown
configuration and chain-RPC traffic, wallet-relay websockets, and the mobile
QR-login signing flow remain provider/browser or mutation boundaries; they are
not BFF routes. The QR page was inspected but its wallet-signing action was not
invoked.

The Settings surface exposes additional capabilities whose writes were not
invoked: notification-preference saves, contact-sharing/messaging opt-in
saves, email change with verification codes, account deletion, and invoice
downloads from withdrawal history. These remain separate gated contracts. The
read-only sweep also showed that messaging and license bootstrap responses can
be very large and contain identifiers or message context, reinforcing the need
for pagination, field projection, response-size limits, and sensitive-data
redaction before any authenticated BFF route is enabled.

The current signed-in portal pass also confirmed that the Withdrawals surface
renders previous-withdrawal history with invoice-download controls, while the
Statistics Account and Licenses views render additional profile and aggregate
metrics. The invoice URL/file contract (route, method, authorization, expiry,
content type, and audit trail) and the minimum safe profile projection are not
captured. Do not proxy invoice files, export account email, or reproduce the
portal's display-only unit/valuation labels until those contracts and privacy
decisions are documented.

A later focused sweep of the signed-in Settings, License Activation Credits,
Banned ULOs, and License Management surfaces found no new Unetwork application
origin beyond the inventory above. Activation-credit balance/history and ban
list reads returned successful empty results for the current account, so their
non-empty row schemas remain unverified. Communication settings confirmed the
`user_contacts_get` and `messaging_opt_in_get` reads; contact values remain PII
and are excluded from the dashboard contract. Notification preferences did not
make a separate read request during the sweep, so their persisted-state source
and save mutation are still unknown. The signed-in page bootstrap also opened
the already-known auth-sensitive Realtime WebSocket. Web3Modal, WalletConnect,
wallet-relay, and Turnstile traffic remained external provider/browser
infrastructure and was not added to the BFF allowlist.

The signed-out in-app flow was also checked without connecting a wallet. The
landing page routes to `/auth/role`; choosing Node Operator routes to
`/auth/wallet-connect?role=uno`, which presents a `CONNECT WALLET` action and
no password/email alternative. This confirms the UNO login entry point, but no
provider connection, wallet signature, SIWE submission, credential, or session
response was invoked or retained.

A separate read-only sweep of one License Details page captured six additional
known-origin calls: `license_analytics_get_by_license`,
`licenses_get_license_settings`, `get_lease_id_by_license`,
`licenses_count_active_leases_by_ulo`, `messaging_contact_eligibility_get`,
and `messaging_conversation_get_for_lease`. The request bodies and structural
responses are now recorded in the route registry, contracts, and synthetic
fixture, but all six remain disabled. The first four accept license/ULO
identifiers or return lease codes; the two messaging reads return user and
conversation identifiers. None is safe to expose through a generic BFF until
subject binding and field projection are proven. `license_get_groups` was also
exercised, but returned an empty array, so its non-empty schema remains
unknown.

The follow-up read-only pass also opened a license from the Statistics table
and a group from the Licenses > Groups tab. The Statistics detail page issued
`statistics_license_daily` and its request/response shape is now captured in
the registry, contract, and synthetic fixture. The group detail page rendered a
paginated license list but issued no additional `license_groups_get_by_id`
request, so that function remains source-only. The Statistics daily route is
still disabled because license authorization, date-range semantics, and error
behavior are not yet verified. The same 24H range also issued
`statistics_license_events` with `{ licenseId, day }` and returned an empty
array; its non-empty row schema remains unknown. The Bridge asset detail still
exposes a `BRIDGE TO WMC` action; it was not clicked. Settings modals showed
notification/communication `SAVE CHANGES` controls, and the Notifications page
was empty; no save, message, wallet, bridge, or logout mutation was invoked.

### 4.3 Portal source contract evidence

The current portal bundle exposes additional request-level evidence without
exposing any credential:

- Supabase `client.rpc(...)` calls use `POST` JSON RPC requests.
- Supabase `functions.invoke(...)` calls use `POST` by default; the portal
  explicitly requests `GET` for `kyc_countries`.
- `signInWithWeb3` sends `POST` to the Web3 grant with `{ chain, message,
  signature }` and may add `gotrue_meta_security.captcha_token`.
- The bundled Supabase auth client derives the Ethereum SIWE fields from the
  current URL and wallet: `domain` is the URL host, `uri` is the full URL,
  `address` is the first `eth_requestAccounts` result, and `chainId` is
  caller-supplied or read from `eth_chainId`. Its generic builder accepts
  optional `nonce`, `issuedAt`, `expirationTime`, `notBefore`, `requestId`, and
  `resources` fields before invoking `personal_sign`; the current portal
  template does not visibly supply a nonce or expiration. This remains source
  evidence, not proof of the server's replay or policy checks.
- The bundled auth client refreshes with `POST /auth/v1/token?grant_type=refresh_token`
  and body `{ refresh_token }`; it has automatic refresh/retry logic, but the
  provider's rotation and revocation semantics are not yet verified.
- The bundled auth client's logout method posts to
  `/auth/v1/logout?scope=global|local|others`; this is source evidence only,
  not proof that a given scope revokes the upstream session.
- The portal constructs the Ethereum message in `AVt(...)`, signs it with
  `personal_sign`, then passes the raw message and signature to the auth client.
- Summary RPC calls apply a one-row limit client-side; pagination fields are
  passed to allocations, withdrawals, license lists, and statistics reads.

Source-derived read request shapes are recorded in
`src/lib/api-contract.ts` and `server/route-registry.mjs`. The signed-in
capture above confirms the initial bootstrap calls, but it does not replace
redacted response fixtures, validators, error captures, or subject-boundary
tests.

The bundle also projects these response shapes before handing them to the UI:

| Source | Observed client projection | Remaining verification |
| --- | --- | --- |
| `rewards_get_balance` | Scalar balance, falling back to `0`. | Decimal precision, token metadata, and zero-versus-error semantics. |
| `rewards_get_allocations` | Array returned unchanged. | Live row fields are known; optional filters, ownership scope, and pagination behavior remain. |
| `rewards_get_allocations_summary` | First row or `null`. | Live five-metric row is known; authoritative meaning and filter behavior remain. |
| `rewards_get_withdrawals` | Array returned unchanged. | Live top-level/nested fields are known; payout status semantics, redaction, and pagination behavior remain. |
| `statistics_incentives_daily` | Array returned unchanged. | Live daily fields are known; timezone and date-boundary semantics remain. |
| `licenses_get_licenses` | Array rows with `totalCount` removed plus a numeric total. | Live fields are known; ownership scope, redaction, and numeric precision remain. |
| `license_analytics_get_by_license` | Array of date/uptime points used by the License Details chart. | License selector binding, date-range semantics, and uptime units need verification. |
| `licenses_get_license_settings` | First license-policy row or `null`. | License selector binding and field redaction remain. |
| `get_lease_id_by_license` | Lease summary object used by the Lease tab. | Lease-code handling, subject binding, and no-active-lease behavior remain. |
| `licenses_get_uno_licenses_summary` | First row or `null`. | Live count fields are known; authoritative meaning and zero/error semantics remain. |
| `kyc_get_status` | A normalized object with the fields listed above, or `null`. | Enum values, privacy policy, redaction, and subject binding. |
| `wallet_settings_get` | First row or `null`. | Live policy fields are known; wallet-address handling and mutable counterpart remain. |
| `user_contacts_get` | Used to populate communication settings. | Contact PII policy and secure normalization remain. |
| `messaging_conversations_list` | Array returned unchanged. | Full row/cursor behavior and message-content policy remain. |
| `messaging_contact_eligibility_get` | Eligibility flags are available, but identifier fields must be projected out. | License/role ownership and identifier redaction remain. |
| `messaging_conversation_get_for_lease` | Lease/conversation metadata is available; message content is not returned by this call. | Lease ownership, participant binding, and future detail-route separation remain. |
| `bridge_in_transit_assets` | Array mapped into node/license status sets by the portal. | Item schema, owner binding, and chain semantics remain. |
| `licenses_get_ban_list` | Array used by the Banned ULOs page. | Non-empty row schema and mutation counterpart remain. |

These projections tell us what to capture; they are not permission to treat
unverified values as authoritative or to store raw upstream records.

The source also reveals future mutation surfaces that remain disabled: reward
withdrawal functions (`rewards_request_withdrawal*`), wallet settings save,
messaging send/opt-in mutation, KYC start/cancel, license lease operations, and
on-chain bridge calls (`bridgeOutNode`, `bridgeOutLicenses`, and `claim`).

### 4.4 Missing and not-yet-safe APIs

The signed-in navigation filled in one additional Statistics response shape,
but it did not make the route production-ready. It remains disabled in the
route registry and is covered only by a synthetic structural fixture. The next
evidence needed is representative errors, date-range semantics, and a
subject-isolation check. In particular:

- `statistics_license_daily` now has a network-observed body and row schema,
  but the exact authorization boundary, sparse-date semantics, uptime units,
  and error behavior remain unknown. `statistics_license_events` has an
  observed body and empty-only response, but non-empty row schema and
  authorization remain unknown.
- `license_groups_get_by_id` is required by the group-detail UI, but its exact
  function payload, pagination, non-empty row schema, and group authorization
  are missing.
- The Messages page called `messaging_conversations_list` and
  `messaging_opt_in_get`. It did not call `messaging_total_unread_count`; the
  current unread badge is computed from conversation rows. The license-detail
  sweep captured lease-scoped conversation metadata and eligibility, but their
  identifier ownership and message/privacy policy remain unverified.
- Notifications made no network read during the signed-in check. Its settings
  are local browser state, so there is no confirmed notification-feed API to
  integrate yet.
- The dashboard bootstrap has no observed token metadata or valuation route.
  Token symbol/decimals, authoritative USD pricing, valuation timestamp/source,
  and rounding rules are missing; the design must not recreate the mock USD
  cards until those contracts are provided.
- The Withdrawals page exposes invoice-download controls, but no invoice
  endpoint, signed-file mechanism, access check, expiry, content type, or
  audit behavior has been captured. Treat invoice export as a separate
  authenticated file contract, not as part of withdrawal history.
- Statistics Account and Licenses views expose additional profile/aggregate
  fields, but the minimum safe account projection, email/identity privacy
  policy, and CSV/export contract remain unverified. Keep those fields out of
  the BFF until their exact read and redaction rules are approved.
- The Support page has no confirmed read API. `submit_support_ticket` is
  source-observed only; its payload, attachment handling, delivery result,
  abuse controls, and audit behavior remain unknown.
- `rewards_withdrawal_options`, `rewards_request_withdrawal_quote`, and
  `bank_account_get` are payout-sensitive source surfaces. They are not a
  reason to expose a Withdraw button, and their exact eligibility, quote
  freshness, bank-data, and idempotency rules are unknown.
- `kyc_sdk_token`, `kyc_start`, `kyc_cancel`, and
  `wallet_settings_save` require provider, privacy, CSRF, audit, and explicit
  confirmation decisions before any UI action can call them.
- The bundle subscribes to a user-scoped messaging realtime channel. The
  signed-in reload confirmed a Phoenix `phx_join`/reply and heartbeat-only
  exchange on `realtime:messaging:user:<subject>`. Authorization changes,
  application event schema, replay behavior, reconnect recovery, and missed
  event handling are still missing.

The source-only list is intentionally an inventory of unknowns, not a generic
proxy plan. Unknown route names are not enabled, and no raw message, wallet,
KYC, account, token, or signature data is stored in the repository.

`npm run audit:contracts` checks the two generally enabled public reads and
the separate 23-route local-session allowlist for read-only contracts, fixtures,
and no mutation/source-only classification. The research registry never
becomes a generic proxy. The production auth evidence register remains
incomplete; live mode is separately restricted to loopback development.

## 5. Proposed backend shape

Implement a backend-for-frontend (BFF) with fixed upstream origins and an
allowlisted route adapter:

```text
Browser UI
   │  same-origin app requests; no upstream token
   ▼
UNO Dashboard BFF
   ├─ session boundary and CSRF protection
   ├─ subject/owner derivation from the authenticated session
   ├─ fixed route allowlist and schema validation
   ├─ bounded timeout, response-size limits, redaction, and correlation IDs
   └─ normalized dashboard responses
       │
       ├─ https://api.unityedge.io
       └─ https://unityedge.io/api/v1
```

The frontend-facing routes below are proposed application routes, not claims
about the upstream API. They should return normalized data only after the
corresponding upstream fixture has been captured and validated:

| App route | Upstream sources | Initial behavior |
| --- | --- | --- |
| `GET /api/session` | Auth user/session | Return the minimum signed-in subject and session state. |
| `GET /api/dashboard/summary` | Rewards balance, allocation summary, daily statistics, license summary, bridge status | Aggregate read-only cards; partial source failures must be explicit. |
| `GET /api/rewards/allocations` | Rewards allocations | Return typed decimal strings and stable timestamps. |
| `GET /api/rewards/withdrawals` | Rewards withdrawals | Return history only; no action URL or submit capability. |
| `GET /api/licenses` | License functions/RPCs | Return only the fields needed by the UI after schema review. |
| `GET /api/licenses/history?licenseId=<id>&days=<n>` | License membership + daily history | Recheck membership, return sparse per-license uptime/reward history, and reject foreign selectors. |
| `GET /api/licenses/management?licenseId=<id>&page=<n>` | License membership + inventory + settings + lease detail | Recheck explicit owner, redact lease codes, and surface optional-source partial state; never mutate. |
| `POST /api/licenses/management/preview` | Fresh account-scoped management read | Accept only typed end/extend/settings previews; bind a short-lived preview to the server session and exact target; return redacted before/proposed facts; never call a mutation RPC while `liveAccepted` is false. |
| `GET /api/statistics/earning-licenses` | License membership + paged license performance | Return only complete positive-net-reward counts for 24h/7d/30d; do not treat allocation counts as unique licenses. |
| `GET /api/statistics/fleet-performance` | License membership + every paged license-performance row | On-demand complete-fleet analytics only; recheck membership before and after, reject duplicates/substitutions/partial pages, and return only the sanitized operational fields needed for rankings and pagination. |
| `GET /api/bridge` | Bridge config, transit assets, quote, request history | Read-only status; quote parameters and owner are derived from verified session/config state. |
| `GET /api/account/status` | KYC, wallet, messaging summary, messaging opt-in | Return minimal status flags/counts; exclude KYC documents, identifiers, and message content. |

Every app route must have an explicit upstream dependency list. There should be
no generic proxy such as `GET /api/proxy?url=...`.

The repository now contains a small server runtime under `server/`. It exposes
`GET /api/health` by default and returns explicit unavailable envelopes for
unverified reads. `BFF_MODE=public` enables only the two public routes whose
shape has been captured:

- `GET /api/reference/bridge-config`;
- `GET /api/reference/kyc-countries`.

No authenticated route is enabled by this mode, and no upstream token is
accepted or forwarded by these public handlers.

## 6. Runtime configuration

Safe configuration values may be checked into local development defaults only
when they contain no credential:

```text
UNETWORK_PORTAL_ORIGIN=https://manage.unetwork.io
UNETWORK_API_ORIGIN=https://api.unityedge.io
UNETWORK_BRIDGE_ORIGIN=https://unityedge.io/api/v1
UNETWORK_ALLOWED_ORIGINS=http://localhost:5173
BFF_MODE=disabled
BFF_LOCAL_AUTH=0
UNETWORK_UPSTREAM_TIMEOUT_MS=<deployment choice>
UNETWORK_UPSTREAM_MAX_RESPONSE_BYTES=<deployment choice>
NODEHUB_SESSION_STORE_PATH=<absolute path for an optional single-process encrypted session file>
NODEHUB_SESSION_STORE_KEY=<32-byte deployment secret encoded as 64 hex characters>
```

The default BFF session store is process-local. For a single-process host,
the two `NODEHUB_SESSION_STORE_*` settings enable an AES-256-GCM envelope with
atomic replacement and restrictive file permissions; provider access and
refresh tokens remain server-side and are never returned to the browser. This
adapter is intentionally not a multi-instance solution: a horizontally scaled
deployment needs an encrypted transactional session store with atomic refresh,
logout, TTL pruning, and subject-bound rows.

For a local wallet-signing smoke test only, run `npm run dev:bff:local-auth`.
This opt-in mode accepts only the configured loopback development origin,
verifies a local SIWE-shaped message and one-time nonce, and issues an
in-memory opaque HttpOnly session. It never forwards the local signature or
session to Unetwork and is disabled automatically when `NODE_ENV=production`.
It is a test harness for our integration boundary, not a workaround for the
production SIWE domain/origin mismatch.

The current runtime bounds `UNETWORK_UPSTREAM_TIMEOUT_MS` to 100–60,000 ms
and `UNETWORK_UPSTREAM_MAX_RESPONSE_BYTES` to 1 KiB–8 MiB. It does not retry
upstream requests automatically; retry behavior requires a separate review
because some observed reads use POST and future mutations must never be
retried implicitly.

If an upstream client key is required, inject it as a deployment secret only
after a redacted capture proves the requirement. Never expose a service-role or
secret key in Vite/React environment variables, HTML, browser storage, or
client bundles. Do not commit any key, cookie, JWT, signature, or wallet
private key.

## 7. Authentication and SIWE requirements

The current public bundle contains the wallet-entry message builder. It formats
this SIWE-like message, signs it with the connected Ethereum wallet, and passes
the raw message/signature to the Web3 auth service:

```text
unitynodes.io wants you to sign in with your Ethereum account:
<lowercase wallet address>

I accept the Unetwork Terms of Service: https://unitynodes.io/terms
URI: https://unitynodes.io
Version: 1
Chain ID: <connected chain id>
Issued At: <ISO timestamp>
```

The application code uses the connected chain ID and supplies no nonce,
expiration time, or request ID in this template. The source-level request body
is `{ chain: "ethereum", message, signature }` with optional
`gotrue_meta_security.captcha_token` from Cloudflare Turnstile. The underlying
Supabase auth library can format additional SIWE fields when callers provide
them, but that does not prove this portal obtains or validates them.

The portal bundle also configures the Supabase client with automatic refresh
and persisted browser sessions; its browser fallback is `localStorage`. That
is an observation of the existing portal, not a design recommendation. The
new dashboard must keep upstream tokens server-side and use a reviewed,
short-lived `HttpOnly`/`Secure` session cookie instead.

That is a security gap to resolve, not permission to omit replay protection in
our service. Before production wallet-authentication acceptance, verify:

1. exact HTTP method, headers, body, and response for
   `/auth/v1/token?grant_type=web3`;
2. whether the upstream itself supplies and validates a nonce;
3. domain/origin binding (`unitynodes.io`, `manage.unetwork.io`, or another
   canonical value) and URI binding;
4. allowed chain IDs and whether the connected chain must match the account;
5. `issuedAt` clock tolerance, expiration behavior, and one-time replay
   invalidation;
6. EOA and contract-wallet signature verification behavior;
7. wallet-address normalization and account/subject binding;
8. optional Turnstile token requirements and verification location;
9. access-token expiry, refresh rotation, logout, revocation, and session
   invalidation behavior; and
10. how an authenticated session maps to owner-scoped bridge/rewards data.

The app should use a short-lived, `HttpOnly`, `Secure`, same-site session cookie
after the upstream exchange. Raw upstream tokens must remain server-side. If a
future architecture requires browser-held tokens, it needs an explicit security
review and a documented reason; localStorage is not an acceptable default for
these credentials.

### 7.1 Executable authentication gate

`server/auth-contract.mjs` encodes production-readiness evidence. It remains
separate from the general registry and local live integration mode. It does
not automatically approve any item because its implementation tests pass.
Production acceptance must supply affirmative evidence for:

- the exact Web3/SIWE exchange capture;
- challenge issuance and validation (NodeHub issues its own challenge; a
  separate upstream nonce route is not assumed or required);
- nonce creation, replay detection, and one-time invalidation;
- domain/URI and chain policy;
- EOA and contract-wallet signature behavior;
- CAPTCHA/Turnstile requirements and verification location;
- access-token format, authorization-header construction, and token expiry;
- refresh rotation and expiry behavior;
- logout scope and actual revocation behavior;
- immutable session-to-subject/owner binding; and
- the separate bridge access policy without forwarding primary API tokens;
- reviewed upstream transport/CORS behavior; and
- the reviewed server-side session-cookie design.

The same module provides the future adapter's subject-boundary helpers: owner
derivation requires an internal session wallet, and resource reads must match
the authenticated subject. These helpers are tested with synthetic identities;
they do not accept a client-provided wallet selector and do not store live
wallets, signatures, or tokens.

## 8. Upstream client requirements

- Build the base URL from fixed server configuration, never from request input.
- Allow only the exact routes in `observedEndpoints`; add a route only with a
  redacted capture and an owner-approved purpose.
- Derive `owner` from the authenticated subject. Ignore or reject a client-
  supplied owner, wallet, user id, or account selector unless the route's
  verified contract explicitly permits it.
- Apply a finite timeout and bounded response size to every upstream call.
- The current adapter does not retry upstream requests. A future adapter may
  add retries only for idempotent, verified reads after an explicit policy and
  test; wallet auth, token refresh, and mutations must never be retried
  automatically.
- Validate response JSON against a versioned schema before returning it to the
  UI. Preserve upstream error status internally but return a stable, redacted
  app error shape.
- Attach an internal correlation ID to every request. Redact authorization
  headers, cookies, signatures, tokens, wallet addresses where appropriate,
  and sensitive response fields before logging.
- Treat missing/partial sources as explicit `unavailable` states; do not turn a
  failed read into zero balances or an empty successful history.
- Keep token amounts as decimal strings until token decimals and rounding rules
  are verified. Do not use JavaScript floating point for balances or payouts.

## 9. Data contract requirements

The dashboard design needs these conceptual objects, but their exact upstream
fields are still unknown:

| Concept | Minimum normalized contract to settle |
| --- | --- |
| Subject/session | Stable subject id, wallet address policy, session expiry, auth state. |
| Reward balance | Available, pending, total, token symbol, token decimals, valuation timestamp/source. |
| Allocation | Allocation id, source, amount, token, earned timestamp, status. |
| Daily statistic | Day boundary/timezone, amount, source, cumulative semantics. |
| Withdrawal history | Id, amount, destination policy, requested/completed timestamps, status, failure reason policy. |
| License summary | Counts, active state, source/lease relationship, revenue fields if authoritative. |
| Bridge status | Config version, supported chains/assets, transit amount, request id, status, timestamps. |
| KYC status | Minimal enum, review state, last-updated timestamp; no raw documents. |
| Messaging summary | Count/last-updated/opt-in only until a separate secure messaging workflow exists. |

The adapter must preserve authoritative numeric and timestamp values and label
derived values. USD conversions, trend percentages, display labels, and
“available to withdraw” eligibility should not be presented as authoritative
until their source and calculation rules are confirmed.

## 10. Capability gates

| Capability | Current state | Enablement requirement |
| --- | --- | --- |
| Read dashboard data | Planned | Redacted fixtures for every dependency, schema validation, subject-boundary tests. |
| Web3/SIWE sign-in | Disabled | Exact exchange capture plus nonce/replay, domain, chain, signature, and session verification. |
| Token refresh/logout | Disabled | Rotation, expiry, revocation, and failure behavior captured. |
| Withdrawal request | Disabled | Exact upstream write route, confirmation UX, idempotency key, policy/eligibility, and owner approval. |
| Bridge transfer | Disabled | Exact route, chain/asset validation, transaction lifecycle, idempotency, and recovery behavior. |
| Message send / opt-in mutation | Disabled | Exact route, authorization, content handling, audit trail, and explicit send confirmation. |
| KYC submission | Disabled | Provider contract, privacy/compliance review, document handling, and webhook verification. |
| Realtime updates | Disabled | Auth handshake, channel authorization, event schema, reconnect, and missed-event recovery. |

A route that contains `rpc` in its name is not automatically safe to call as a
write. The backend must retain the disabled state until method and semantics are
verified.

## 11. Security and privacy requirements

If the backend stores any app-owned sessions, replay nonces, cache entries, or
audit records in Supabase/Postgres:

- enable RLS on every exposed table;
- use explicit owner predicates in addition to `TO authenticated`;
- do not use editable user metadata for authorization decisions;
- keep privileged functions out of exposed schemas and avoid `SECURITY DEFINER`
  unless a reviewed design requires it;
- treat views as potentially bypassing RLS and use an explicit security-invoker
  design where supported;
- separate authentication from row/object authorization and test both.

For the BFF itself:

- use an explicit CORS allowlist, secure headers, and a restrictive CSP;
- use CSRF protection for every future state-changing cookie-authenticated route;
- apply IP, session, and subject rate limits to auth and sensitive reads;
- audit login attempts and future mutations without recording secrets or raw
  message/KYC content;
- make cache keys subject-scoped and never serve one wallet's data to another;
- encrypt provider credentials and session material at rest using deployment
  facilities;
- return generic authentication errors so they do not become a wallet/account
  enumeration oracle;
- define retention and deletion rules before persisting KYC, wallet, or message
  data.

## 12. Required tests and acceptance criteria

The backend is ready for a read-only pilot only when all of the following pass:

1. Every enabled route has a redacted request/response fixture and a versioned
   schema test.
2. A route allowlist test rejects arbitrary hosts, paths, methods, and owner
   parameters.
3. Subject A cannot read Subject B's rewards, bridge requests, KYC status,
   wallet settings, or messages (BOLA/IDOR tests).
4. The authentication readiness gate rejects incomplete SIWE/session evidence,
   and owner derivation rejects missing or invalid internal session subjects.
5. Auth headers, cookies, JWTs, signatures, and sensitive bodies are absent
   from logs and client bundles.
6. Upstream timeout, 401/403, 404, 409, 429, 5xx, malformed JSON, and partial
   aggregate failures map to stable app errors without false zero values.
7. Decimal amounts and timestamps round-trip without precision or timezone
   drift.
8. The browser has no upstream credential in localStorage, sessionStorage,
   HTML, or JavaScript bundles.
9. No test or smoke check triggers a withdrawal, bridge transfer, message send,
   opt-in mutation, or KYC submission.
10. Realtime is either disabled or has an explicit reconnect and missed-event
   test before it is exposed to the UI.
11. A redacted, signed-in live canary confirms that provider/deployment behavior
   matches the fixtures without changing upstream state.

## 13. Implementation sequence

### Phase 0 — contract and safety (current)

- Keep the route registry and this requirements document versioned.
- Keep the frontend behind the BFF; synthetic fixture data is allowed only in
  explicit fixture mode and must be labeled as non-authoritative.
- Keep the withdrawal panel non-submitting.
- Add no upstream secret or browser auth token.

### Phase 1 — authorized read capture

- Completed for the two anonymous public reference reads: method, status, and
  structural response fixtures are validated.
- Core signed-in portal reads are now captured for method, status, bootstrap
  body, and safe structural response shape. Still required before enablement:
  redacted fixtures, complete field enumeration, representative error behavior,
  and subject-isolation evidence for each route.
- Capture the authenticated subject/owner relationship without retaining a raw
  token or wallet address in the repository.
- Capture whether the dashboard can use one session for both API origins.

### Phase 2 — read-only BFF

- Add a server runtime with fixed origins, session boundary, route allowlist,
  timeout/retry policy, schema validation, and normalized response types.
- Add fixture, authorization-boundary, and negative/error tests before enabling
  the live adapter.
- The credential-free public canary now passes against both enabled reads
  (`kyc.countries` and `bridge.config`). An authenticated live canary remains
  gated on the unverified session broker and subject-binding contract.
- Replace synthetic fixture projections one source at a time, retaining
  explicit unavailable states and never converting unknown token units to USD.

### Phase 3 — authentication hardening

- Implement SIWE only after nonce/replay and domain/chain/session behavior is
  verified.
- Prefer a server-side session cookie and keep upstream credentials off the
  browser. The repository now includes an unwired `__Host-` opaque-session
  cookie helper with `Secure`, `HttpOnly`, `SameSite=Lax`, `Path=/`, bounded
  lifetime, duplicate-cookie rejection, and an explicit clearing path. This is
  scaffolding only; it does not approve or implement the upstream session
  broker.
- Run a live login/logout/refresh canary with no state-changing actions.

### Phase 4 — separately reviewed mutations

- Treat withdrawals, bridge transfers, messaging, KYC, and wallet settings as
  separate products with separate contracts and confirmation gates.
- Add idempotency, audit trails, policy checks, and recovery behavior before
  exposing any action button.

## 14. Open unknowns that block production

1. Exact HTTP methods, headers, client-key requirements, request bodies, error
   behavior, and complete response schemas for the still-gated routes and
   optional filters. The core signed-in read methods and bootstrap bodies are
   now observed and covered by synthetic structural fixtures, but they are not
   enabled.
2. The non-empty response schema, pagination semantics, and spend/adjustment
   meaning of activation-credit transaction history and ban-list rows. The
   repository records both as empty-only disabled contracts.
3. Whether the separate bridge origin accepts the same authenticated session or
   uses another credential/owner proof.
4. The actual Web3 auth exchange payload and response, including optional
   Turnstile handling.
5. The nonce/challenge endpoint has not been observed. Do not invent a route;
   capture its existence, method, response, and replay semantics together
   with signature verification, message domain, chain allowlist, refresh
   rotation, logout, and revocation behavior.
6. The authoritative source and calculation rules for rewards, USD values,
   pending balances, payout eligibility, and trend percentages.
7. Subject/owner authorization for every RPC/function and whether any route
   accepts user-controlled selectors.
8. Bridge config schema, chain/asset safety rules, request state machine, and
   the exact transfer-submit route (if one exists).
9. Message content/privacy policy, contact/settings mutation routes, KYC
   provider/data retention rules, QR-login generation/exchange behavior, and
   audit requirements.
10. Realtime channel names, topic authorization, event schema, replay/missed
   event handling, notification-feed behavior, and whether polling is the
   supported fallback.

Until these are resolved, the correct implementation boundary is a documented,
fixture-backed read-only adapter with all auth and mutation paths gated.

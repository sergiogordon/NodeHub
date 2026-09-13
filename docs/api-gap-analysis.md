# API gap analysis

Updated 2026-09-12 from the redacted portal inventory, signed-in read-only
browser inspection, and the executable BFF contract audit. This document is a
planning artifact, not an instruction source for enabling routes.

## Current boundary

Only these upstream routes are enabled for live reads:

| Route | Origin | Evidence | Current use |
| --- | --- | --- | --- |
| `GET /functions/v1/kyc_countries` | `api.unityedge.io` | Public response shape captured and schema-validated | Reference data only |
| `GET /bridge/config` | `unityedge.io/api/v1` | Public response shape captured and schema-validated | Reference configuration only |

The BFF can serve redacted fixture data for the dashboard summary, license
aggregates, bridge quote/request projections, sanitized account status, and
statistics. Those application routes remain unavailable in live mode because
the wallet session broker and authenticated subject binding are not verified.

The front-end now consumes those fixture-backed envelopes as read-only
surfaces. It does not call the upstream APIs, display wallet addresses or
message content, or provide a mutation path.

### Controlled wallet evidence (not enabled in the BFF)

An isolated disposable wallet completed one live login on 2026-09-12. The
portal connected the wallet, prompted for World Mobile Chain (`chainId: 869`),
displayed a SIWE-style message, and redirected to the empty-account setup
wizard. The authorized test saved the displayed defaults and reached `/home`.
The live portal then reported zero total network incentives, zero today/last-
seven-day earnings, and zero total/leased/bound licenses; the Network
Incentives page reported zero available, pending, and earned values. The
message used `unitynodes.io` as both domain and URI even though MetaMask
identified the requesting site as `manage.unetwork.io`; it also had no nonce or
expiration field. This proves the UI exchange and empty-account dashboard path,
but it is not sufficient evidence to enable authentication or any
authenticated BFF route.

## Missing or blocked contracts

### 1. Wallet authentication and session broker — blocking

Before any authenticated BFF read can be enabled, capture and verify all of
the following against the actual portal and both upstream origins:

- exact challenge/nonce route and response, if one exists;
- the wallet-confirmed plaintext SIWE message, including domain, URI, chain,
  timestamps, expiration, nonce, resources, and statement;
- EOA and contract-wallet signature behavior;
- exchange request headers, response fields, access-token scheme, and expiry;
- nonce uniqueness, replay rejection, refresh rotation, logout revocation, and
  failure behavior;
- immutable subject-to-wallet/owner binding;
- CAPTCHA policy and where verification is enforced;
- whether the API and bridge origins accept the same session; and
- the approved opaque server-side session-cookie design.

The first controlled signature now provides a concrete blocker: the live
message domain/URI does not match the requesting portal host, and no nonce was
present. Replay, refresh, logout, and subject-isolation behavior remain
untested.

The source inventory currently identifies the Web3 exchange, refresh, user, and
logout paths, but that is not enough evidence to implement them safely. They
remain disabled in `server/auth-contract.mjs` and `server/route-registry.mjs`.

The latest signed-in Comet trace confirms that `api.unityedge.io` is the live
auth/RPC host and that `unityedge.io/api/v1` is the separate bridge host. The
existing session successfully refreshed, resolved `/auth/v1/user`, and
completed the portal’s account reads; bridge config and owner-scoped request
history also returned `200`. These are reachability findings only. The browser
still supplies the bridge owner selector, and the trace intentionally avoided
logout, fresh signing, replay, and cross-account tests, so the BFF remains
disabled for authenticated reads.

### 2. Authenticated read enablement — blocked by item 1

These are known enough to keep redacted fixtures and validators, but not to
proxy live:

| Application surface | Known upstream areas | Remaining proof |
| --- | --- | --- |
| `/api/dashboard/summary` | reward balance, allocation summary, daily statistics, license summary, transit assets, bridge requests | live session, subject isolation, pagination/range semantics, error behavior |
| `/api/licenses` | groups, list, IDs, activation-credit balance, license summary | non-empty redacted rows, subject authorization, pagination, safe identifier projection |
| `/api/bridge` | bridge config, transit assets, quote, request history | authenticated origin/session behavior, quote freshness, owner binding, request semantics |
| `/api/account/status` | KYC status, wallet preferences, messaging summary, opt-in | privacy projection approval, identity binding, stale/error semantics |
| `/api/statistics` | hourly incentives, withdrawal summary, fleet summary, license performance, license daily | account/fleet scope, date/timezone semantics, pagination, safe aggregation rules |

The statistics envelope explicitly declares `statistics.license-daily` because
that source contributes the daily projection. No source should be omitted from
an application envelope when its data crosses the BFF boundary.

### 3. Portal features with no safe application contract yet

These features were visible or source-inventoried, but their exact request,
response, privacy, or side-effect behavior is still incomplete:

- withdrawal invoice download: URL/file route, authorization, expiry, content
  type, audit trail, and whether a proxy is permitted;
- Statistics Account/Licenses detail: minimum safe profile projection and any
  CSV/export endpoint;
- notification feed: the page showed an empty state, but no confirmed read
  API was captured;
- messaging realtime: WebSocket join/heartbeat evidence exists, but event
  names, payloads, replay, reconnect, authorization changes, and missed-event
  recovery are unknown;
- support: no confirmed read API; `submit_support_ticket` is a separate
  mutation and is disabled;
- news, survey, device/CLI enrollment, and push-notification surfaces; and
- bank/payout helpers, which are financially sensitive and must not be pulled
  into the dashboard without a separate policy decision.

### 4. Mutations — intentionally disabled

The source inventory includes withdrawal quotes/submission helpers, bridge
transfer-related operations, wallet preference saves, KYC start/cancel,
license activation/lease/binding/group operations, messaging sends/read state,
support tickets, contact changes, account merge, and push-token registration.
None should be enabled from source strings alone. Each needs a separately
captured request and response, authorization/ownership proof, idempotency and
replay behavior, audit semantics, error mapping, and an explicit product
approval gate.

## Recommended evidence order

1. Resolve the canonical authentication host/domain mismatch and capture any
   challenge/nonce route or confirm that the service intentionally has none.
2. With disposable test identities, capture the exchange/refresh/logout
   lifecycle without retaining signatures, token values, wallet addresses, or
   identity payloads; separately prove replay rejection and subject binding.
3. Build a server-only session broker and prove subject A/B isolation with
   redacted fixtures before enabling any authenticated read.
4. Enable one low-risk read, beginning with a sanitized account-independent
   reference or aggregate, then run live canaries for 200, 401, 403, 404, 409,
   429, 5xx, malformed, partial, and oversized responses.
5. Capture the remaining read contracts one at a time; keep invoices, exports,
   realtime, and all writes behind separate approvals.

## Safe completion definition

The product is not fully fledged until the live authenticated read canary,
subject-isolation tests, schema/error tests, secret scan, deployment/provider
checks, and mutation-specific approvals all pass. A green fixture build alone
does not prove access to the portal account or to the upstream APIs.

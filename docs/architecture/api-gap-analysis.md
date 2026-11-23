# API gap analysis

Updated 2026-09-13 from the redacted portal inventory, signed-in read-only
browser inspection, and the executable BFF contract audit. This document is a
planning artifact, not an instruction source for enabling routes.

## Current boundary

The default BFF remains disabled. Opt-in loopback live mode now enables the
provider-audience SIWE broker and 23 explicitly allowlisted account reads after
fresh membership, identity, and wallet binding checks. It also exposes a
selected-license management read that redacts lease codes. The public reference
reads remain enabled in their own modes:

| Route | Origin | Evidence | Current use |
| --- | --- | --- | --- |
| `GET /functions/v1/kyc_countries` | `api.unityedge.io` | Public response shape captured and schema-validated | Reference data only |
| `GET /bridge/config` | `unityedge.io/api/v1` | Public response shape captured and schema-validated | Reference configuration only |

The BFF can serve redacted fixture data for the dashboard summary, license
aggregates, bridge quote/request projections, sanitized account status, and
statistics. Fixture mode deliberately keeps per-license history, earning-count
scans, and lease management unavailable because they require real account
membership and must not invent data.

The front-end consumes same-origin live envelopes when the live mode is running,
and renders partial/unavailable states when an upstream source is missing. It
does not display wallet addresses, message content, provider tokens, or lease
codes, and it provides no generic mutation path.

### Controlled wallet evidence

Provider-audience SIWE was accepted by the actual Web3 exchange, including a
NodeHub-bound origin resource, server challenge, expiry, wallet identity check,
refresh, local replay rejection, and logout. The provider itself accepts a
still-valid signed message more than once, so NodeHub treats the signature as a
short-lived credential and never logs or persists it. Disposable-wallet tests
also passed empty-account reads and account isolation. A successful login does
not prove every populated page, provider-wide nonce consumption, or mutation
authorization.

## Missing or blocked contracts

### 1. Wallet authentication and session broker — implemented with caveats

The implemented broker covers the core exchange and server-held session path.
The following remain acceptance items before external hosting:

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

The source inventory still identifies provider behavior that cannot be made
stronger by NodeHub alone: the upstream does not consume its SIWE nonce, and
EOA/contract-wallet coverage plus provider error policy need further acceptance.
The exact evidence and limitations are recorded in
[provider-audience-login.md](../unetwork-api/provider-audience-login.md).

### 2. Authenticated read enablement — enabled only in loopback live mode

These are enabled only through the explicit local allowlist and still require
populated-account, pagination, and failure-recovery acceptance:

| Application surface | Known upstream areas | Remaining proof |
| --- | --- | --- |
| `/api/dashboard/summary` | reward balance, allocation summary, daily statistics, license summary, transit assets, bridge requests | populated-account period reconciliation and later-page/error behavior |
| `/api/licenses` | groups, list, IDs, activation-credit balance, license summary | later-page behavior and complete populated-account acceptance |
| `/api/bridge` | bridge config, transit assets, quote, request history | quote semantics and owner-bound request history acceptance |
| `/api/account/status` | KYC status, wallet preferences, messaging summary, opt-in | populated response/error behavior and privacy projection acceptance |
| `/api/statistics` | hourly incentives, withdrawal summary, fleet summary, license performance, license daily | populated period/timezone semantics and pagination/error behavior |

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

1. Re-run the provider-audience authentication canary after backend restarts
   and capture any changed challenge/nonce behavior without retaining secrets.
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

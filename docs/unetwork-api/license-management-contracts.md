# License management: discovered requests and remaining acceptance

> Approval update (2026-10-16): the direct lease-extension provider path is
> source-reviewed for live submission alongside `licenses.update-alias` and
> `licenses.save-settings`. Its authority is the per-command
> `liveAccepted: true` flag in `server/license-alias.mjs` and
> `server/lease-actions.mjs` combined with the `UNETWORK_LIVE_MUTATIONS=1`
> deployment opt-in, and `server/contract-audit.mjs` pins that allowlist so any
> other command stays `liveAccepted: false`. The extension is limited to the
> direct `lease_extension_extend` RPC, an active wallet-owned license, and the
> provider-observed 1–12 month range. NodeHub requires a second explicit
> confirmation after disclosing that price is not reported. Its D1 claim is
> one-use, separates recoverable preflight from the submit fence, and blocks
> another attempt for the same owner/license/lease-end baseline if the outcome
> is uncertain. End/request/approve/decline/cancel and
> settings reset remain review-only; License Pass issuance keeps its separate
> `LICENSE_PASS_WRITE_APPROVED` gate.

> PR #15 update (2026-09-17): a controlled safe-test lease generation was
> captured and is documented in
> [provider-lease-code-contract.md](../provider-lease-code-contract.md). The
> narrow internal adapter now uses the verified two-write sequence plus the
> selected-license readback. Public issuing and lease mutation paths without
> their own live approval remain disabled; the historical observations below
> predate the direct-extension approval recorded above.

Observed 2026-10-16 UTC in the official public JavaScript:
https://manage.unetwork.io/assets/index-GQeSp9_f.js

The contracts below are distinguished by source/runtime evidence. No alias was
renamed, lease was revoked or extended, or license settings were saved during
this investigation; no persistent lease change was observed. NodeHub's direct
extension executor is enabled behind the owner confirmation and deployment
gates, but no real provider mutation was used to test it.

## Direct extension source and runtime evidence

Read-only inspection of the signed-in provider page and its public JavaScript
bundle on 2026-10-16 found the owner-facing `Extend Lease` modal. It offers a
duration control from 1 through 12 months, previews a tentative new lease end,
and exposes an `EXTEND NOW` action. The page did not show a price. The client
method submits `POST /rest/v1/rpc/lease_extension_extend` with exactly
`{ p_licenseId, p_durationMonths }`; it only branches on the returned `error`
and does not use response data as an updated lease record.

The page's date preview uses JavaScript `Date.setMonth`, which follows the
browser's local timezone and overflows month-end dates. NodeHub computes a
deterministic UTC estimate for its review. The provider's persisted date rule
and whether it matches that estimate remain unverified; NodeHub labels the date
tentative and requires exact fresh readback before reporting a verified result.

This establishes the request path, body, direct action, and duration bounds.
It does not establish provider-side role/RLS behavior, price, billing,
notification or other side effects, provider idempotency, or the exact resulting
lease date. NodeHub therefore states that the price is not reported and other
effects remain unverified, asks the owner to check provider pricing and terms,
and calls the RPC once only after confirmation. A fresh account-scoped lease
read is required to report success. The provider UI was not submitted during
inspection and no customer's lease was changed.

## Implemented lease detail read

`GET /api/licenses/management?licenseId=<id>&page=<inventory-page>` is a
separate same-origin, live-mode read for the selected license. Before it asks
for settings or lease details, the backend fetches fresh
`licenses_get_all_ids` membership and the selected page of
`licenses_get_licenses`. The inventory row must contain an explicit owner wallet
equal to the server-held session wallet; membership or owner failures stop the
read before any scoped detail request.

The response normalizes the current alias/bound/leased flags, current lease
dates/share/minimum uptime, and future lease defaults/marketplace visibility.
`leaseCode` is intentionally removed at the NodeHub boundary. Settings and
lease-detail reads may independently return an unavailable source, in which
case the application envelope is `partial` and the UI says which facts were not
reported. The route cannot accept an owner, provider token, RPC name, or write
payload, and fixture mode returns `real_account_required` rather than fabricating
lease state.

| Intended action | RPC | Exact body keys |
| --- | --- | --- |
| Rename alias | `licenses_update_license_alias` | `alias`, `licenseId` |
| End lease | `licenses_end_license_lease` | `licenseId` |
| Extend lease directly | `lease_extension_extend` | `p_licenseId`, `p_durationMonths` |
| Update future lease defaults / marketplace settings | `licenses_save_license_settings` | `leaseDefaultDurationMonths`, `leaseDefaultMinUptimePercentage`, `leaseDefaultSharePercentage`, `licenseId`, `marketplaceOn` |
| Reset selected-license settings | `licenses_delete_license_settings` | `licenseId` |

The shipped client also exposes the extension-request lifecycle:
`lease_extension_request` accepts the selected license plus a 1–12 month
duration, while `lease_extension_approve`, `lease_extension_decline`, and
`lease_extension_cancel` accept `requestId`. NodeHub keeps these request
lifecycle actions review-only because the provider does not reveal actor
authorization, request state transitions, notifications, or exact post-action
semantics in the public client. The direct extension command is handled
separately above.

The repository keeps these lease commands in an explicit typed registry in
`server/lease-actions.mjs`. The direct extension entry is `liveAccepted: true`
after the read-only client/UI contract above was reviewed; on a deployment it
still submits only when the loopback `providerWritesOptedIn` gate is on.
Single-license end-lease is also `liveAccepted: true`, and it is the one
command that may submit in production when `UNETWORK_LIVE_MUTATIONS=1`, the
session is that tenant's owner wallet, the confirm repeats the preview id, and
the body contains the exact acknowledgement `REVOKE LEASE`. Request, approve,
decline, cancel, and settings reset remain review-only. This approval does not
assert provider-side role authorization, cost, or unobserved side effects.

`POST /api/automation/leases/extend` is a separate signed route for Grok Bot.
It uses the same HMAC and stored tenant provider session as
`/api/automation/earnings/daily`. The body is `{ tenantId, licenseId,
durationMonths?, preview?, idempotencyKey? }`. `durationMonths` defaults to 12
and must be 1–12. `preview: true` returns the current expiry and the UTC
month-add proposal and does not call the provider. A real call sends only
`lease_extension_extend` and only when every reported cost is integer zero; a
nonzero cost is returned as `LEASE_EXTEND_COST_UNAPPROVED` and is not submitted.
`GET` with `tenantId` and `licenseId` reads the expiry back. The wallet preview
and confirm routes are unchanged.

The provider's selected-license settings editor was opened read-only in Comet
on 2026-09-13. Its visible controls are `Share % (ULO)` with a `0–100` range,
`Duration of Lease (Months)` with a `1–12` range, `Uptime Requirement
(Minimum)` with a `0–100` range, and a Marketplace Visibility switch. NodeHub
now mirrors those bounds in the lease-settings preview. The values are
displayed only when the corresponding upstream settings read succeeds; no
default is invented when that source is unavailable.

In a fresh read-only pass over the same signed-in account, the provider showed
5,005 licenses and the selected license's Settings tab reported `No Alias`,
`Share UNO 45% / ULO 55%`, `Duration 12 months`, `Min. Uptime 60%`, and
Marketplace Visibility `Hidden`. Its Lease tab reported `No active lease` and
offered only `Generate a Lease`. NodeHub therefore disables end/extend reviews
when the current account-scoped read does not report `isLeased: true`; it does
not turn an inactive license into a lease-action target. Generating a lease is
outside the requested end/extend/revoke flow and remains unimplemented until
its authorization and side-effect contract is separately verified.

A second read-only selection on the same account showed the complementary live
case: an active lease ending `Apr 17, 2028`, with a `15% UNO / 85% ULO` split
and a `15%` minimum uptime requirement. The portal exposed `REVOKE LEASE` for
that record. NodeHub's management view uses the same current `isLeased` fact to
make the end/extend review available. This historical read did not establish
the direct extension contract; the later read-only provider UI and client
inspection are recorded above. A production revoke sends
`licenses_end_license_lease` once, only after the owner types `REVOKE LEASE`
on the preview's confirmation, and only when a fresh owner read shows the
lease is gone.

### Focused provider detail read (2026-09-13 UTC)

The authorized provider session was opened to one license detail route without
editing any field. The native detail surface exposes `Overview`, `Activity`,
`Lease`, and `Settings` tabs. Overview reports total/today/last-seven-day
incentives plus today/7-day/30-day uptime; Activity can legitimately be empty;
Lease reports start/end, minimum uptime, and UNO/ULO share when active; and
Settings reports alias, group, per-license share, duration, minimum uptime, and
marketplace visibility.

For a selected license whose Settings tab showed alias `Zina - IPhone`, no
assigned group, `0% UNO / 100% ULO`, 12 months, 0% minimum uptime, and hidden
marketplace visibility, the Lease tab reported `No active lease` and exposed a
`Generate a Lease` control. Activating that control produced a transient
active-lease-looking view without asking for typed terms in the visible state;
after a page reload and fresh Lease read, the same license again reported
`No active lease`. NodeHub therefore treats lease generation as an
unverified mutation path and does not implement or call it. This observation
also reinforces that a visible provider button is not sufficient evidence of a
safe request body, confirmation boundary, or persistent result.

The provider's Settings tab also exposed `RESET TO WALLET SETTINGS` and a
`BAN ULO` danger-zone action. Neither was activated. They are not aliases for
NodeHub's requested alias, lease-end, extension, or future-default workflows;
their authorization and side effects remain outside the verified contract.

The current public portal bundle was also rechecked read-only on this date. It
still calls `licenses_end_license_lease` with `{ licenseId }`,
`lease_extension_extend` and `lease_extension_request` with
`{ p_licenseId, p_durationMonths }`, `licenses_save_license_settings` with the
five typed settings fields, and `licenses_update_license_alias` with
`{ alias, licenseId }`. These are source-observed request shapes, not proof
that a NodeHub session is authorized to submit them or that every response is
safe to interpret.

### Fresh signed-in provider read (redacted)

In the authorized signed-in browser session on 2026-09-13, the provider's
License Management → Nodes view showed one attached node with 205 licenses;
the Licenses inventory showed 5,005 licenses. A selected license (identifier
redacted to its ending) reported a lease from 2026-06-22 through 2028-06-22,
60% minimum uptime, and a 45% UNO / 55% ULO share. Its Overview reported
26.95% uptime for today, 7.02% for the last 7 days, and 41.98% for the last
30 days. These values are read-only observations used to validate field
projection and formatting; they are not repository fixtures or fabricated
dashboard data.

Opening the provider's **Revoke Lease** control showed a confirmation dialog
that described the action as permanent, displayed the selected license and
expiry, and required an explicit irreversible-action checkbox before enabling
the final button. The checkbox was not selected and the final button was not
submitted. No lease state changed.

The official client treats these operations as successful when no RPC error
is returned; it then invalidates license queries. The mutation methods return
no authoritative changed-license record. A success response alone is
therefore not proof of the intended resulting state. NodeHub's executor makes
one attempt and reads the selected license again: an end is verified only when
the lease is no longer reported, an extension only when the reported end
exactly matches its tentative preview date, and settings only when every
requested setting reads back exactly. A lost response is never retried.

## Implemented alias flow

The public alias dialog truncates the input to 24 JavaScript string units and
trims it on save; an empty string clears it. NodeHub matches that limit/trim
behavior and additionally rejects control characters.

Three same-origin POST routes exist only in loopback live mode:

- `/api/licenses/alias/preview`: `{ licenseId, page, alias }`. Reads fresh
  membership and the selected UNO inventory page, requires the explicit owner
  wallet column to match the session, and returns a two-minute before/after
  preview plus the current live-acceptance flag.
- `/api/licenses/alias/confirm`: `{ confirmationId }`. Consumes the random
  confirmation once, verifies it belongs to this exact server session, rechecks
  ownership/current alias, and makes one upstream RPC attempt only after the
  command contract is explicitly marked live-accepted. `licenses.update-alias`
  is approved (`liveAccepted: true`) and the deployment opts in with
  `UNETWORK_LIVE_MUTATIONS=1`, so a confirmed rename is submitted and then
  verified by readback before it can report `verified`; either gate missing
  keeps the route failing closed with `LIVE_MUTATION_NOT_ACCEPTED`. An ambiguous
  result is `unconfirmed`.
- `/api/licenses/alias/status`: `{ licenseId, page }`. Performs an owned read
  without another mutation, for resolving an ambiguous save.

The browser never submits an owner, provider token, arbitrary RPC name, or
replacement payload with its confirmation. Cross-origin requests, non-JSON
requests, extra fields and query parameters fail closed. Lease-extension
previews expire after two minutes and require a durable D1 one-use claim. A
unique owner/license/current-lease baseline prevents parallel previews from
becoming separate writes across Worker isolates. Preflight claims cannot write
and can be replaced after expiry; only an atomic transition to `submitting`
allows the single provider request. A `submitting` or unconfirmed attempt stays
locked because the upstream method has no idempotency key. An expired or
replayed confirmation cannot write.

## Server-bound lease-action previews and opt-in execution

`POST /api/licenses/management/preview` accepts only the typed `end`, `extend`,
`request`, and `settings` preview shapes. The BFF re-reads the selected management record
through the same fresh membership and explicit owner checks used by the detail
page, rejects partial or mismatched records, and returns a two-minute opaque
preview ID bound to the verified Unetwork subject, wallet, and exact target.
Lease extensions persist their claim in D1; other review actions retain their
existing in-isolate preview. It returns only
redacted before/proposed facts; it never returns a provider token or lease code
and never calls a mutation RPC. The response carries
`confirmationRequired: true`, `readbackRequired: true`, and an explicit
`liveAccepted` flag. That flag is per action: it is `true` for `settings` and
the direct `extend` command when the deployment opt-in is set; it remains
`false` for `end` and `request`.

`POST /api/licenses/management/confirm` accepts only `{ confirmationId }`.
The `UNETWORK_LIVE_MUTATIONS=1` value is only a deployment intent flag. It is
not sufficient to enable the executor: the command itself must also carry a
source-controlled approval. For direct extension, D1 atomically claims the
opaque confirmation and stores encrypted preview facts bound to the owner,
license, and lease-end baseline. The server re-reads the exact management
record, rejects an expired lease or changed before-state, revalidates the
session, and crosses a durable submit fence immediately before the fixed RPC
body is sent once. It then performs one account-scoped readback. The response
is `verified` only when the lease remains active and the reported end matches
the exact tentative end shown in the preview; otherwise it is `unconfirmed`,
and the browser shows the latest reported end and directs the owner to check
Unetwork. If a request may have been sent, NodeHub does not retry; the same
lease-end baseline stays locked. An expired preflight that did not cross the
submit fence can be replaced safely. A repeated token replays the stored
result; an in-progress or uncertain submission cannot make a second provider
request. For `end` and `request`, confirmation still fails
with `LIVE_MUTATION_NOT_ACCEPTED` before an upstream write.

The same design is used by the alias confirmation route. The browser requires
an action-time checkbox before either executor can submit, while the server
still treats the session, target, preview expiry, and fresh ownership read as
authoritative.

The `settings` preview is labeled as future lease defaults and marketplace
visibility. It does not claim to change the terms of an already-active lease.
The `extend` preview calculates a tentative date from the provider-returned
lease end and the observed 1–12 month control range. That UTC estimate can
differ from the provider UI's local-time calculation, and the committed
provider-side date rule is unknown. The preview says the date is tentative; the
executor verifies only when a fresh provider read exactly matches it. A
mismatch remains unconfirmed, even if the provider has changed the date. The
preview also reports that the provider price is not reported and additional
effects are unverified; the final checkbox requires the owner to review
provider pricing/terms outside NodeHub.
Expired leases are refused both when preparing the preview and immediately
before the RPC. The UI offers the direct extension path only. The server retains
the separate `request` path as review-only; its current management read has no
request ID or pending-request field, so NodeHub cannot verify that lifecycle
from lease facts alone.

There is no observed upstream atomic compare-and-set argument. Rechecking the
alias or lease end before writing detects earlier changes but cannot eliminate
a concurrent change made directly in another client between check and write.
The D1 claim prevents duplicate NodeHub attempts at one lease baseline; it does
not serialize writes from the provider portal. NodeHub does not claim upstream
transactional concurrency control or verified upstream RLS from local tests.
The Supabase security review informed the explicit owner check and the rule
that an RPC success is insufficient without readback.

Automated coverage includes the full HTTP wallet-login → preview → confirmation
→ readback path against an isolated simulated provider, changed ownership and
session, expired/replayed confirmations, no-op success, lost write response,
missing readback, request injection, rate limiting, and client non-retry behavior.
These tests do not mutate the user's real licenses. No real provider extension
was used for acceptance; source review and mocked readback do not establish
provider-side role, price, billing, or date-calculation behavior.

## Required implementation boundary

- Derive the wallet and user from the server-held session, never from form data.
- Fetch fresh ownership and current lease details before displaying a preview
  and again before submission; inventory visibility alone is not permission to
  edit a license held under a different role.
- Use separate, explicitly allowlisted commands, not a generic RPC proxy.
- Validate field ranges from the current portal controls and actual response
  contracts. Do not guess duration limits, percentage units, or cancellation rules.
- Show an explicit before/after confirmation, including the selected alias/ID,
  current lease end, proposed end, and reported or explicitly unknown
  financial/access consequences. Never imply that an unknown cost is zero.
- Bind a one-use confirmation to the verified Unetwork subject, wallet, exact
  target, operation, payload, and current record version. Reject changed or
  expired previews and use a recoverable preflight plus a durable submit fence.
- Never automatically retry an ambiguous write. Read back first; extending a
  lease twice is not equivalent to retrying a read.
- Redact credentials and private holder details from errors and audit records.

## Semantics still requiring validation

`saveLicenseSettings` changes lease defaults and marketplace settings. It must
not be labeled as modifying an already-active lease's agreed terms without
evidence that it does so. Separate extension request/approval/cancel/decline RPCs
also exist, so the direct-extension path may have role or state restrictions.
Ending a lease may affect a holder's access and earnings; test it only on an
explicitly designated license after confirmation of those consequences.

The extension path was not exercised against a real lease. Any live acceptance
test would require a separately authorized non-customer fixture, confirmed
provider pricing and effects, and a specific approved action. An unfunded wallet
with no license inventory cannot validate successful license mutation behavior.

## Historical earning-license chart research

The current portal bundle also exposes `getAnalyticsByLicenses`, which calls
`license_analytics_get_by_licenses` with `{ p_license_ids: licenseIds,
p_since: since }`. The method returns `data ?? []` directly; the bundle has no
client-side projection, pagination contract, or response validator for it, and
the captured UI flow does not invoke the method. Its populated response schema,
coverage limits, subject binding, ordering, and reward ownership semantics are
therefore still unknown. This is a promising batch source, not an enabled
chart data source. Current 24-hour/7-day/30-day earning counts use fully
covered performance pages; they must not be interpolated into a daily
historical series.

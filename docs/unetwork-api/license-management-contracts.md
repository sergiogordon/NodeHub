# License management: discovered requests and remaining acceptance

> Approval update (2026-09-22): exactly two provider writes are now approved
> for live submission — `licenses.update-alias` and
> `licenses.save-settings`. Their authority is the per-command
> `liveAccepted: true` flag in `server/license-alias.mjs` and
> `server/lease-actions.mjs` combined with the `UNETWORK_LIVE_MUTATIONS=1`
> deployment opt-in, and `server/contract-audit.mjs` pins that allowlist so any
> other command stays `liveAccepted: false`. Both approved paths still confirm
> once and verify with a fresh owned readback. Every lease lifecycle command
> (end/extend/request/approve/decline/cancel) and the settings reset remain
> review-only, and the License Pass generate-lease sequence remains behind its
> own `LICENSE_PASS_WRITE_APPROVED` gate.

> PR #15 update (2026-09-17): a controlled safe-test lease generation was
> captured and is documented in
> [provider-lease-code-contract.md](../provider-lease-code-contract.md). The
> narrow internal adapter now uses the verified two-write sequence plus the
> selected-license readback. Public issuing and all other lease mutations remain
> disabled; the historical read-only observations below predate this capture.

Observed 2026-09-13 UTC in the official public JavaScript:
https://manage.unetwork.io/assets/index-BhQmc21Z.js

These are request contracts from the shipped client, not successful mutation
captures. No alias was renamed, lease was revoked or extended, or license
settings were saved during this investigation; no persistent lease change was
observed in the controlled read-only checks. NodeHub now has the complete opt-in
confirmation/readback executor, and the two commands named in the approval
update above are enabled behind it; every other mutation stays disabled until a
designated target and the provider-side authorization/side-effect contract have
been accepted with controlled evidence.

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
`lease_extension_request` and `lease_extension_extend` accept the selected
license plus a 1–12 month duration, while `lease_extension_approve`,
`lease_extension_decline`, and `lease_extension_cancel` accept `requestId`.
NodeHub records all three lifecycle commands explicitly, but keeps them
disabled because the provider does not reveal actor authorization, request
state transitions, notifications, or exact post-action lease semantics in
the public client.

The repository keeps these lease commands in an explicit disabled registry in
`server/lease-actions.mjs`. The registry records the source-derived body keys
and the portal's 1–12 month extension control bounds. Only
`licenses.save-settings` is `liveAccepted: true` today; every lifecycle command
(end/extend/request/approve/decline/cancel) and the settings reset stay
`liveAccepted: false` until role authorization, side effects, idempotency,
error behavior, and exact post-write readback are validated against a
designated account and target.

The provider's selected-license settings editor was opened read-only in Comet
on 2026-09-13. Its visible controls are `Share % (ULO)` with a `0–100` range,
`Duration of Lease (Months)` with a `1–12` range, `Uptime Requirement
(Minimum)` with a `0–100` range, and a Marketplace Visibility switch. NodeHub
now mirrors those bounds in a disabled management preview. The values are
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
make the end/extend review available, but the final write remains disabled
until authorization, response semantics, and readback are accepted together.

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
advances, and settings only when every requested setting reads back exactly. A
lost response is never retried.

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
requests, extra fields and query parameters fail closed. Previews and request
rates are bounded; concurrent edits of one license are serialized locally.
An expired/replayed confirmation or an intervening alias change cannot write.

## Server-bound lease-action previews and opt-in execution

`POST /api/licenses/management/preview` accepts only the typed `end`, `extend`,
`request`, and `settings` preview shapes. The BFF re-reads the selected management record
through the same fresh membership and explicit owner checks used by the detail
page, rejects partial or mismatched records, and returns a two-minute opaque
preview ID bound to the server session and exact target. It returns only
redacted before/proposed facts; it never returns a provider token or lease code
and never calls a mutation RPC. The response carries
`confirmationRequired: true`, `readbackRequired: true`, and an explicit
`liveAccepted` flag. That flag is per action: it is `true` for `settings` (the
approved `licenses.save-settings` command) and `false` for `end`, `extend`, and
`request`, so those three still render a review without implying that the
provider has been changed.

`POST /api/licenses/management/confirm` accepts only `{ confirmationId }`.
The `UNETWORK_LIVE_MUTATIONS=1` value is only a deployment intent flag. It is
not sufficient to enable the executor: the command itself must also carry a
source-controlled approval, and only `licenses.save-settings` does today. With
both gates open, the server consumes the one-use preview, re-reads the exact
management record, rejects any changed before-state, submits the one typed RPC
body, and performs one account-scoped readback. The response is `verified` only
when the requested transition is visible in that readback; otherwise it is
`unconfirmed`, and the browser is told not to retry automatically. For `end`,
`extend`, and `request`, the per-command approval is still false, so
confirmation fails with `LIVE_MUTATION_NOT_ACCEPTED` before an upstream write is
attempted.

The same design is used by the alias confirmation route. The browser requires
an action-time checkbox before either executor can submit, while the server
still treats the session, target, preview expiry, and fresh ownership read as
authoritative.

The `settings` preview is labeled as future lease defaults and marketplace
visibility. It does not claim to change the terms of an already-active lease.
The `extend` preview calculates a tentative date only from the provider-returned
lease end and the observed 1–12 month control range; it is not evidence that the
provider will accept that path. The `request` preview shows the same source-
observed request body and duration bounds but deliberately reports only a pending
provider-request state; the current management read has no request ID or pending
request field, so NodeHub cannot verify that lifecycle from lease facts alone.
The UI exposes both paths for inspection while both remain disabled for live
submission.

There is no observed upstream atomic compare-and-set argument. Rechecking the
alias before writing detects earlier changes but cannot eliminate a concurrent
edit made directly in another client between check and write. NodeHub does not
claim upstream transactional concurrency control or verified upstream RLS from
local tests. The Supabase security review informed the explicit owner check and
the rule that an RPC success is insufficient without readback.

Automated coverage includes the full HTTP wallet-login → preview → confirmation
→ readback path against an isolated simulated provider, changed ownership and
session, expired/replayed confirmations, no-op success, lost write response,
missing readback, request injection, rate limiting, and client non-retry behavior.
These tests do not mutate the user's real licenses. A user-selected alias and
explicit before/after confirmation are still needed for live acceptance.

## Required implementation boundary

- Derive the wallet and user from the server-held session, never from form data.
- Fetch fresh ownership and current lease details before displaying a preview
  and again before submission; inventory visibility alone is not permission to
  edit a license held under a different role.
- Use separate, explicitly allowlisted commands, not a generic RPC proxy.
- Validate field ranges from the current portal controls and actual response
  contracts. Do not guess duration limits, percentage units, or cancellation rules.
- Show an explicit before/after confirmation, including the selected alias/ID,
  current lease end, proposed end, and financial/access consequences.
- Bind a one-use confirmation to the server session, exact target, operation,
  payload, and current record version. Reject changed/expired previews.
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

The next controlled mutation should be a user-selected alias change with its
exact new value, ownership checks, and readback. Lease actions require separate
selected targets and desired terms. An unfunded wallet with no license inventory
cannot validate successful license mutation behavior.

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

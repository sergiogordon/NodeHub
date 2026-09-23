# Native NodeHub dashboard acceptance

## Current acceptance — 2026-09-13 UTC

Latest additions: account-level Rewards and Trends now include a truthful daily
reward-performance profile (average/best/lowest day, earning streaks, observed
range, earning-day coverage, and allocation volume when returned); each selected
license now has a single dual-axis reward and uptime
correlation chart with Bar, Line, and Area views, exact USD labels, sparse-day gap
handling, and a paginated raw-history table; large earnings axes now use exact
BigInt-based compact USD labels; and the browser permits the bounded long-running
earning-license scan that the BFF already supports. Trends also has an on-demand
whole-fleet performance scan with complete coverage checks and client-side raw-row
pagination. A completed scan now also reports positive earning-license counts and
exact summed provider rewards for 24H, 7D, 30D, and lifetime; the combined chart
overlays those counts on the matching reward windows and exposes date/reward/count
labels on hover and focus. The inventory projects a license's UNO/ULO split only
when the list row returns the active lease or future-default percentage, and its
pending column is populated only after a complete isCompleted:false allocation
scan passes license-membership checks; otherwise the UI keeps the value unavailable
and leaves the account-level pending total on Rewards. Native alias editing remains guarded
by an explicit 24-character input, before/after preview, two-minute one-use
confirmation, fresh owner-wallet checks, changed-record rejection, and mandatory
readback. A lost response is not automatically retried. The selected-license lease
read is also implemented with fresh membership and explicit owner checks, lease-code
redaction, and partial source states. A server-bound, non-mutating lease-action
preview path now rechecks the selected management record before showing an
action review. Complete earning-license scans retain one subject-scoped
observation per UTC day for a truthful selectable 24H/7D/30D rolling trend; no
backfill is performed. The default is process-local, with an opt-in AES-256-GCM
single-process file adapter available for restart persistence; multi-instance
encrypted transactional storage remains required for external production. No
real alias has been changed yet and lease mutations remain unimplemented. Local
verification now passes with 216 tests, including window-specific validation for
the observed 24H/7D/30D earning-license history. The current portal bundle's batch
`license_analytics_get_by_licenses` request is now recorded exactly, but its
result remains source-only because the live UI did not invoke it and no
response/ownership contract is available.

The provider-origin approval blocker is resolved by provider-audience SIWE,
as documented in [the authentication findings](provider-audience-login.md).
The historical entries below are development history, not current prerequisites.

## Fresh read-only license-management recheck — 2026-09-13 UTC

The authorized signed-in browser session was rechecked without saving or
submitting any change. The provider exposed 5,005 licenses in its inventory and
one attached node containing 205 licenses. A selected active-lease license
reported per-license rewards and uptime, while its Settings view exposed alias,
group, UNO/ULO share, duration, minimum-uptime, and marketplace-visibility
fields. Its Lease view exposed start/end dates, the minimum-uptime requirement,
the UNO/ULO share, and a permanent **Revoke Lease** action. Its Activity view
reported no activity. This confirms the read-model field set and the need for
confirmation plus post-write readback; it does not authorize or prove a live
mutation contract.

A fresh signed-in Comet inspection of the native portal reported 5,005 licenses
and one attached node containing 205 licenses. The inventory visibly exposes
per-license device, uptime, minimum-uptime, online, and warning states. A
selected license's Settings view showed a 24-character alias editor, UNO/ULO
share, lease duration, minimum uptime, and marketplace visibility; its Lease
view explicitly reported no active lease and offered lease generation. This
confirms the read model and UI terminology, but does not prove a revoke/extend
mutation for an account with no active lease target.

Verified in authenticated Comet: real reward balances and payouts, the
5,005-license inventory, captured device/lease/attestation/uptime fields, an empty
license-history period, and a populated 30-day daily reward/uptime history.
Security renders verification status; its message-count source returned partial
availability during the latest page check and is not claimed as fully working.
A fresh read-only settings inspection also exposed the account's current wallet
defaults as 50.00% UNO / 50.00% ULO, 12.00 months, 55.00% minimum uptime, and
marketplace visibility enabled. The edit form exposes the same three bounded
sliders and a marketplace switch; no settings were saved.

Current UI additions:

- Two-decimal reward and uptime displays, retaining exact integer micro-units
  for calculations. Reward displays are USD gross denomination, not net payouts.
- Daily reward rollups preserve exact micro-unit arithmetic and returned
  allocation counts while explicitly labeling observed-day coverage, missing
  reward days, best/lowest day, and current/longest earning streaks. These are
  derived summaries, not provider-native claims beyond the returned records.
- Official current ULO handbook page 16 confirms `1 UP = $1.00 USD`:
  https://storage.googleapis.com/unetwork-io/ULO%20UNETWORK%20USER%20GUIDE%202026.pdf
  The page was extracted and visually inspected. This is not a market price for
  UNT/WMTx. The UI links this source and explains fees are excluded.
- Bar, Line and Area chart options; 1D (today's UTC daily total), 7D and 30D
  remain available alongside 90D/All. No fabricated hourly samples.
- Large chart axes use exact BigInt arithmetic and two-decimal USD labels, including
  compact K/M/B/T/Q suffixes; source micro-units are never converted through
  JavaScript `Number` for display.
- License inventory opens a dedicated workspace with Overview, Rewards & uptime,
  and Identifiers sections. Technical IDs are not the default expanded content.
- Per-license history includes a one-day UTC view plus 7/30/90/365-day periods,
  recorded reward totals, earning days, mean uptime,
  and observed task-category mix over returned records, followed by exact
  performance analytics (averages, best/lowest days, earning streaks, uptime
  coverage, allocation density, top earning days, average reward per earning
  day, and earning-day rate). It also shows a compact 1D/7D/30D comparison
  derived only from the loaded daily rows; an unloaded period remains
  unavailable. One reward/uptime correlation chart is available per license.
  The lease workspace also reports whether the current uptime observation meets
  the active lease's returned minimum requirement; missing observations remain
  explicitly unreported.
  Bar, Line, and Area views use separate USD and percentage axes; missing days are
  explicitly excluded and the exact daily table remains paginated below it.
- An on-demand earning-license count endpoint scans every validated performance
  page, checks exact current account membership before/after, rejects incomplete
  or duplicate coverage, and exposes unique positive-net-reward counts for the
  provider's 24-hour, 7-day and 30-day windows. It is bounded to 10,000 licenses,
  four concurrent reads and two minutes, with account-isolated two-minute caching.
  Populated live acceptance of this new endpoint still remains to be completed.
  The same on-demand card is available on Overview, Rewards, and Nodes; it
  stays empty until a complete account-wide scan is requested and does not
  fabricate historical daily counts. Each complete scan now records one
  subject-scoped process-local observation per UTC day, and the chart exposes
  those real observations as selectable 24H, 7D, and 30D rolling count trends
  plus an audit table. The selected window controls the plotted count; the
  table retains all three counts. It never backfills between scans; durable
  encrypted storage is still required before external deployment.
- Rewards now aligns the verified account reward windows with those unique
  earning-license counts in one dual-axis comparison chart. Bar, Line, and Area
  views are available; the chart labels the 24H rolling-count versus UTC-day
  reward boundary and leaves missing reward windows unavailable.
- Trends is a first-class workspace in the primary navigation. It brings the
  account reward series, current fleet uptime snapshot, hourly incentives,
  withdrawal analytics, and a per-license reward/uptime history selector into
  one native view. The selector starts with the current performance page and
  expands to every ownership-checked license after the complete scan finishes.
  It does not claim a fleet-wide daily uptime series when the provider does not
  return one.
- Trends now includes an on-demand whole-fleet performance scan. It reads every
  owned performance page with the same membership, total-count, duplicate, and
  session-drift checks as the earning-license scan, returns only sanitized
  operational fields, and paginates the complete raw result client-side. The
  complete result can be searched, filtered by lease/bound/flagged status, and
  sorted by reward window or uptime. Each returned row can also open its
  ownership-checked reward/uptime history inline, so complete-scan drilldown
  does not depend on finding the license in a paginated inventory page. The
  existing page-scoped highlights remain clearly labeled until this scan runs.
- Nodes now surfaces the returned 24-hour, 7-day, and 30-day fleet reward
  totals, an hourly UTC incentive profile, and account withdrawal totals. The
  hourly chart leaves unreturned hours unplotted and all values remain gross USD.
- A selected-license management read reports current lease dates/share/minimum
  uptime and future lease defaults when the provider returns them. It never
  exposes the provider lease code and never writes lease state.
- The selected-license workspace now has a collapsed management-actions panel
  with local review for revoke-lease, extension, and future-settings proposals.
  It shows the selected license, current or tentative dates, and drafted
  settings without sending a request. The final upstream action remains
  unavailable until actor authorization, request-state semantics, side effects,
  and exact readback are verified.
- License inventory now supports account-wide alias and last-four lookup through
  a server-side index built from the verified, account-scoped provider pages.
  The browser still renders bounded result pages, while the index reconciles
  the complete provider total before reporting coverage. Nodes, License Pass, and
  Messages use the same directory so a license found outside the current 20-row
  page remains selectable without exposing provider tokens. Groups use a
  separate complete-catalog read and do not trigger a license scan. Bound,
  leased, flagged, device, and node filters remain explicit UI refinements on
  the returned search page; long identifiers stay secondary to concise status
  badges and operational facts.

Build, the 210-test suite, contract/secret/client artifact audits, bundle audit,
and public canary all pass in the latest verification run. Tests use isolated
synthetic inputs; the running live UI does not.

The updated backend was then restarted. A fresh, memory-only test wallet passed
native sign-in, wallet identity binding, all seven aggregate read routes, the
new earning-count endpoint (verified real zero-license counts), local replay
rejection, foreign-license rejection, client owner rejection, and logout with
upstream revocation. No wallet secret, signature, or session credential was saved.
Populated acceptance of the new complete-fleet scan through NodeHub remains
pending. The preserved local browser handoff currently ends at the Coinbase
Wallet connection prompt; no signature or account mutation was approved in
that handoff.

The sign-in card now exposes an abortable `Cancel sign-in` action. Cancellation
invalidates the in-flight attempt, observes late wallet-provider promises, and
returns the shell to a signed-out state; a browser check confirmed the control
appears during the wallet prompt and no late session is restored.

Remaining: provider-native historical daily unique-earning-license semantics
(the current overlay is explicitly NodeHub-observed scan history), populated
acceptance of whole-fleet count scans, controlled live alias write/readback proof, lease
mutation contracts and write/readback proof, complete page/error recovery QA,
and separate external hosting hardening.
[Mutation request contracts and safety requirements](license-management-contracts.md)
are now recorded; no real lease was changed as a test.

## Historical implementation notes (superseded where noted above)

> Authentication update, 2026-09-13 UTC: native provider-audience SIWE is now
> implemented and live-tested with Coinbase in Comet and disposable wallets.
> The old URI blocker below is superseded by
> [the current findings](provider-audience-login.md). Populated page acceptance
> is in progress, not implied by authentication success.

## Product boundary

NodeHub is the destination for account viewing. Unetwork supplies wallet
authentication and account data; opening its portal is not an acceptable
substitute for native rewards, licenses, nodes, or trends. No portal redirect
buttons remain in the app shell, connection card, or account views.

## Implemented and checked in this pass

- Separate Overview and Rewards views. Overview exposes available, pending,
  total recorded, today, this-week, and last-seven-days rewards, license
  participation counts, earnings history, recent payouts, and internal links.
- The live adapter now preserves `todayAmountMicros`, `thisWeekAmountMicros`,
  and `last7DaysAmountMicros` from the existing allocations-summary response.
  Absent sources remain null, not zero. Period labels do not infer yesterday
  or a timezone boundary from the provider's `today` field.
- License and fleet tables have native expandable details with full license
  and node IDs, flags, lease status, and 30-day rewards where supplied.
- Nodes displays fleet average/best/worst uptime and per-license seven-day
  uptime. The public portal's current `index-BhQmc21Z.js` explicitly multiplies
  both fleet and per-license uptime fractions by 100. NodeHub rejects values
  outside 0–1 instead of guessing units. Source inspected at
  https://manage.unetwork.io/assets/index-BhQmc21Z.js on 2026-09-12.
- Payout/allocation paging, chart periods, bridge history, verification status,
  and lease preferences remain inside NodeHub. Transfers, preference edits,
  and full messaging are not represented by misleading external action buttons.
- Light/dark theme and saved preference remain available across sections.

Verification: production build succeeds; 121 tests pass, including actual TSX
rendering, exact reward-window HTTP projection, native links/details, uptime
units, empty/failed source states, and existing authentication isolation checks.
Client artifact, contract, and secret scans pass. Render/HTTP tests use isolated
synthetic inputs; no mock data or fake login was added to the running product.
The local live-mode backend was restarted to load the new projection.

The running browser confirms the native shell and connection guidance without
portal links. Comet currently shows the wallet ready and account sign-in still
required. This is not authenticated acceptance of the populated dashboard.

## Still required for the full goal

1. Accepted NodeHub SIWE exchange and matching provider identity; current
   evidence remains the provider URI restriction in `live-connection-status.md`.
2. Real empty and populated account verification of every native page, counts,
   periods, units, pagination, and failure recovery.
3. Per-license daily uptime/reward history: now implemented as described below,
   but live account acceptance and upstream ownership enforcement remain to be
   verified. Current tests do not establish the provider's RLS behavior.
4. Historical count of earning licenses alongside daily rewards: no verified
   projection currently supplies this series. Do not infer it from current
   license totals or the number of reward allocation rows.
5. Live replay/expiry, token lifecycle, wallet switching, and subject isolation
   acceptance remain distinct from passing local tests.

No claim of product completion or external deployment readiness is made.

## Per-license history implementation

`GET /api/licenses/history?licenseId=<selected-id>&days=30` is now wired into
both license inventory and fleet details. Selecting “View reward & uptime
history” opens a full-width native panel with a shared 7/30/90/365-day selector,
one dual-axis reward/uptime correlation chart with Bar, Line, and Area views, and
exact daily records paged at 25 rows. Period changes cancel stale browser reads;
account changes cannot restore a prior account's data. Missing dates remain gaps,
not zero uptime. The chart no longer duplicates the paginated table.

The backend requires a real session, retrieves the session's current
`licenses_get_all_ids` response, validates membership, and only then invokes
the captured `statistics_license_daily` RPC with `{ licenseId, startDate,
endDate }`. An absent license returns 404; failed or malformed membership
cannot authorize the history call. Client owners, arbitrary dates, duplicate
query keys, and unbounded ranges are rejected. Dates are derived in UTC and
responses must fit the requested period, contain at most one row per day, and
pass the captured schema. Observed task buckets are normalized into a bounded
category mix; incidental provider fields are not exposed.
Fixture mode deliberately returns unavailable for this route; it does not
invent a working authenticated history.

A signed-in production comparison on 2026-09-23 found that the daily RPC can
return `uptime: null` on reward rows. The initial numeric-only validator made
one such row fail the entire selected history window. The follow-up adapter
accepts only numeric uptime in [0, 1] or null, preserves null as unknown, and
keeps that day's reward and allocation values available. Missing rows and null
uptime remain distinct from zero uptime. Owner-share, UTC boundary, pending,
and settlement semantics are still separately gated for scheduled review.

Verification after this addition: build and all 128 tests pass; client artifact,
contract, and secret scans pass. Tests include the complete local HTTP
authentication-to-history path with an isolated simulated provider, membership
removal between requests, foreign selectors, malformed lists, response dates,
exact micro-units, sparse chart geometry, and rendered history components.
There are now 21 allowlisted account-read sources. Comet still reports account
sign-in required. No real populated history has been loaded through NodeHub.

## Live unblock audit — 2026-09-13 01:41 UTC

A new unfunded wallet was generated only in process memory and used through
NodeHub's actual challenge/signature/verify flow. The message was bound to
`localhost:5173` and `http://localhost:5173/`. At
`2026-09-13T01:41:06.147Z`, verification returned HTTP 403
`UNETWORK_ORIGIN_NOT_ALLOWED`; no session cookie was issued. No wallet key,
signature, token, or browser session was copied into this document or reused.
The user's Coinbase wallet and signed-in portal session were untouched.

Fresh DNS still maps `api.unityedge.io` to auth project
`vtllpagtmncbkywsqccd`. The connected Supabase project listing exposes only
`mbaysbkvpoazkrfqeyrd` (named `unity`), not that auth project. The similarly
named but unrelated project was not modified.

This was the required external change for the literal-localhost SIWE attempt.
The provider-audience approach superseded it and was accepted in loopback mode;
fresh populated-account sign-in and page acceptance are still required.

The remaining earning-license count series cannot be treated as verified from
`statistics_incentives_daily`: its observed allocation count is not a unique
license count. Correct aggregation requires validated per-license history and
historical membership semantics or a verified dedicated source. Current
license inventory alone cannot establish which licenses earned in the past.

The literal-localhost URL restriction persisted across multiple earlier goal
turns, but provider-audience SIWE now supplies the working loopback path. Native
viewing remains bounded by live account evidence; repeating signatures or
manufacturing account data is not an acceptance substitute.

## Latest read-only statistics and activity evidence — 2026-09-13 UTC

The signed-in provider portal's Statistics workspace was opened without using
Export CSV or any account-changing control. It offers 24H, 7D, 30D, 90D, and
All windows. The current All-window Overview displayed available incentives
`23.58`, total network incentives `3314.33`, today `1.17`, last 7 days
`71.33`, last 30 days `414.90`, average per day `11.50`, best day `24.91`
on July 10, 2026, a 288-day incentive streak, and 76,559 loaded allocations.
It also exposes a daily generated-incentives series, a cumulative series, and
daily generated activity with UTC date labels through September 13, 2026.

The Generated Incentives tab additionally exposes top generating hours in UTC,
a weekday breakdown, and task mix. The currently visible task mix was Proof of
Work 85.2%, CLI / Caller-ID 12.8%, Scout 1.9%, Other 0.2%, and Runner Calls
0.0%. NodeHub already consumes the captured daily and hourly read contracts;
the account-level NodeHub reward profile now also derives a weekday table from
returned UTC-day rows. It keeps unreported days out of totals and labels
allocation totals unavailable when any contributing day lacks that field.

The selected license's Activity tab displayed `You don't have any activity
yet`, while its Overview still exposed incentive and uptime fields. This is
not evidence that the daily statistics route is empty; it does establish that
the portal Activity feed itself cannot be used as a guaranteed historical event
source. NodeHub therefore continues to use the separately captured
`statistics_license_daily` contract for per-license reward/uptime history and
keeps sparse or unavailable rows visible as gaps.

The same selected license currently displayed a populated lease read: start
June 22, 2026, end June 22, 2028, minimum uptime 60%, and UNO/ULO share
45%/55%. No lease, alias, settings, ban, or export control was activated during
this check. Live mutations remain disabled pending explicit target/value
confirmation and accepted provider-side write/readback evidence.

The native License performance table reports 5,005 licenses over 201 pages,
which establishes the observed performance page size as 25. NodeHub's complete
earning-count and whole-fleet scanners now request that source-observed page
size, keep four read-only requests in flight, and allow up to two minutes for a
large account. This removes the previous unverified 100-row assumption while
preserving complete-coverage and membership recheck requirements.

## Subsequent read-only statistics recheck — 2026-09-13 UTC

The signed-in provider Statistics page was rechecked without selecting Export
CSV or activating any account-changing control. Its All-window overview now
reports 5,005 total licenses, 3,685 leased, 1,320 available to lease, 3,358
bound, 327 leased-not-bonded, and 417 flagged. It displays 4.62 generated in
the last 24 hours, 75.54 in the last 7 days, and 418.39 in the last 30 days;
the same view reports 57.70% average uptime, 99.90% best uptime, and 0.00%
worst uptime. These values are provider read evidence at the time of the
recheck, not dashboard fixtures.

The visible performance table still shows 25 rows on page 1 of 201 and exposes
two-decimal UP values plus nullable uptime. This confirms the scanner page-size
alignment, but it does not by itself prove that NodeHub's full scan completed
against this populated session. That acceptance still requires a successful
NodeHub wallet session and a read-only complete-scan result.

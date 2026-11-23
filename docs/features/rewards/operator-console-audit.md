# Operator console audit - every route, every control

Account audited: `0x15f8...2a51` on chain 1, 5,005 licenses, at
`https://manage.unetworknodes.io` (production commit `3791522` plus the
working tree).

Method: the source tree was enumerated first (`src/lib/navigation.ts` is the
route table; each page's workspace component was read), then all 12 routes were
crawled in a real signed-in Chrome session listing every button, input, select,
link, tab and menu item. Every BFF endpoint the console calls was traced, and
the Cloudflare Worker was tailed in production while the failing routes were
driven. Verdicts below are `keep`, `fix`, or `remove`.

## Current signed-in recheck - September 19, 2026

This pass re-exercised the production routes and detail surfaces after the
earlier release. The account stayed signed in as `0x15f8...2a51`; no provider
write, withdrawal, lease, message send, bridge transfer, pool mutation, or
settings save was submitted.

- Licenses now keeps the complete snapshot visible while `Refresh inventory`
  rebuilds it, and both the toolbar and right-click/keyboard context menu expose
  the same six actions. Unleased rows correctly disable lease actions with
  explicit reasons. The live overlay honestly reports when it is unavailable and
  falls back to snapshot values.
- Rewards withdrawals and allocations both returned real page rows; CSV export
  and previous/next pagination were exercised without submitting a withdrawal.
- Messages scan completed with an explicit provider-size boundary
  (`PROVIDER_RESPONSE_TOO_LARGE`), zero processed conversations, and a disabled
  broadcast review while the audience was incomplete. Search, all four inbox
  filters, exclusion inspection, and close mode all behaved as read-only.
- License Pass showed the complete 5,005-row snapshot and 1,321 currently
  eligible rows. A temporary eligible selection enabled the local “add to pool”
  state and was cleared; the durable pool/provider write itself was not run.
- Tasks page 1/2 returned `Caller ID Testing` (`taskKey: cli_task`); page 10
  returned `Telemetry` rows with provider unlock dates (the missing-key family
  used by U-Dash for Extended Telemetry). The verified upstream read is
  `rewards_get_allocations` with `{skip, take}` pagination. NodeHub keeps the
  family card and records page-scoped until its separate bounded walk completes,
  so it does not imply account-wide totals from one page.
- Bridge, Security, and Settings controls were exercised. Security now needs to
  say `Verification date was not returned` when the provider supplies a status
  without a timestamp; that copy change is in the current working tree.

The working tree also contains the in-flight progressive inventory read changes
and the lease-date consistency fix. They are verified locally but are not in the
production build until the next reviewed commit and workflow publish.

## Route by route

| Route | Controls found | Verdict |
|---|---|---|
| Overview | Refresh; 19 links; 7-day bar chart with per-day buttons; USD reward-value disclosure | keep |
| Nodes | Search, sort, Export, 8 exception chips, "Analyze full fleet", per-row open | fix (duplicate row control) |
| Licenses | Search, mask-IDs, sort, 8 chips, reward window, Export CSV, Refresh inventory, per-row focus/open, selection toolbar and context menu | fix (gated counts now name themselves; Refresh inventory disabled during background refresh) |
| Insights | Analysis period, "Calculate earning counts", 4 finding links, chart window, chart type | fix (misleading metric label fixed; duplicate window control removed) |
| Trends | Rewards range, license search, history period, Refresh history | fix (duplicate window control removed) |
| Rewards | Reward window, Withdrawals/Allocations tabs, Export page CSV, pagination | fix (withdrawals block errors with no rows, disabled export) |
| Messages | Reward window, Scan messages, New broadcast, 4 filter chips, Retry summary, conversation search | fix (filter chips claimed zero before any scan) |
| License Pass | Reward window, dispenser pool counts | fix (all pool counts render a dash while loading) |
| Tasks | Reward window, filter, Export page, family list, pagination, Task actions | fix (gated-analytics caveat repeated three times) |
| Bridge | Refresh only | keep (read-only by design) |
| Security | Account and plan, Identity verification, Messages, Security actions, Retry account read | keep |
| Settings | Account and plan, accent colour, lease preferences, dead draft editor | fix (internal-facing guardrail card removed; dead draft editor still held) |

Settings and Security are **not** duplicates: they share `AccountPlanSummary`
but Security owns verification and message counts while Settings owns lease
preferences, so both stay.

## Findings

### 1. A dead provider session degrades the whole console (highest severity)

The account was signed out of Unetwork mid-session while the console still
claimed "Signed in to Unetwork". Every provider-backed read then hung server
side and was cancelled by the client:

| Endpoint | Worker wall time | Outcome |
|---|---|---|
| `/api/licenses/inventory` | 115,536 ms | canceled |
| `/api/dashboard/summary` | 107,469 ms | canceled |
| `/api/rewards/allocations` | 107,472 ms | canceled |
| `/api/bridge` | 99,419 ms | canceled |
| `/api/rewards/withdrawals` | 91,379 ms | canceled |
| `/api/session` | 74,768 ms | canceled |

The provider is not the cause. Each upstream path these reads use answers in
under 1.4 s even when unauthenticated (`api.unityedge.io` returns a fast
`AUTH_REQUIRED`), and every provider call carries a 10 s abort
(`server/provider-http.mjs`). The hang is the Worker accumulating timeouts
instead of short-circuiting on a session it already knows is gone.

What an operator sees: Tasks, Bridge and License Pass sit on "Loading..."
forever; Licenses and Nodes fall back to the D1 snapshot; Rewards, Security,
Settings and Messages show "We couldn't load this section".

**Still open.** Fixing it needs an authenticated session to measure against,
because the unauthenticated path returns immediately.

### 2. A failed session check stuck to the UI (fixed)

`refresh()` in `src/App.tsx` set an error banner on failure but never cleared it
on success, so "NodeHub's sign-in service took too long to respond" survived
every later successful refresh and only disappeared on a full reload.

The first pass at this cleared the banner only when the check came back with an
authenticated session. Live production on the deployed build showed the hole:
with the account signed out, `Check connection` answered "Connection checked."
and the timeout banner stayed on screen, because a signed-out reply counted as
"not a success" for banner purposes even though the sign-in service had plainly
answered. A successful check now clears the banner whatever session it reports,
and a source-level test fails if the `authenticated` gate returns.

### 3. Nodes rendered the same row action twice (fixed)

Every row rendered two controls with the identical accessible name
`Inspect <license>` - the license cell and a trailing icon button - both calling
`openDetail`. The redundant icon column and its `Inspect` header were removed;
the license cell keeps its hover-underline affordance and stays the single open
target. Verified: 1,000 rows now emit exactly 1,000 `Inspect` controls.

### 4. Tasks repeated one caveat three times (fixed)

"Aggregate task analytics is intentionally gated" appeared in the family card,
in the unavailable state, and again as a closing note in both render paths. The
two trailing notes were removed; the caveat now appears once per path.

### 5. Unknown data presented as blank or as zero (partly fixed)

Every number that is withheld has to say *why* it is withheld, because a bare
dash and a bare zero are indistinguishable from a real value.

- **Fixed.** Licenses headline metrics and filter chips render `Indexing` while
  the detailed-metadata pass is still running, and a dash only when no snapshot
  exists at all. The detail line under each tile names the reason. Both surfaces
  share one helper so they cannot drift apart.
- **Fixed.** License Pass pool tiles render `Loading` until the pool config
  lands, instead of `—` for Configured/Allocatable/Reserved next to a confident
  `Needs review 0`.
- **Fixed.** Messages filter chips (`Needs you`/`Drafts ready`/`Waiting`/`All
  conversations`) render a dash until a scan completes. They previously read
  `0` before any scan, which reads as "no conversations exist" while the
  browse list below the chips was populated.
- **Partly fixed.** Licenses `Refresh inventory` was recorded as permanently
  disabled. Measured live on 5,005 licenses, the row list is complete and
  readable at 5.8 s but the button stays locked until ~16 s, while the walk's
  detail pass finishes behind it. The lock is correct - a second press restarts
  the walk and spends provider calls instead of speeding anything up - but the
  control never said so. It now carries a busy name, `aria-busy` while building,
  and a title explaining when it unlocks.
- **Partly fixed.** Nodes printed 49 dashes in the current page-scoped view:
  the uptime and 7D reward cells of rows the provider returned without
  performance data, sitting next to `Pending rewards: Not returned` in the same
  row. Spelling it out would widen a numeric column, so both cells now carry
  the reason on `title` and `aria-label` ("not returned by this read"). The
  columns themselves still have no data in that scope, which is a source
  limitation rather than a rendering one.
- **Fixed.** Nodes' "Needs review" shortcut has no page-scoped count, so its
  accessible name and title read "Needs review: count unavailable" - a bare dash
  that is indistinguishable from a real zero. Both now name the read that would
  supply it ("fleet-wide count needs a complete fleet scan"), and the search
  scope line says "count not reported by this read" for the same reason.

### 6. The workspace reward-window control (fixed)

Insights and Trends each rendered two time-window control groups: the context
bar's `REWARD WINDOW 1D/7D/30D/All` and a page-level `7D/30D/90D/All`. Two
sources of truth for the same concept. Exercising the group on every route that
rendered it showed it was worse than duplicated.

Method: click each of `1D/7D/30D/All`, then compare the page text with the
context bar's own text removed, so a button's pressed state cannot count as an
effect.

| Route | Persists the window? | Page reacts? |
|---|---|---|
| Insights | yes | no - the chart is controlled by the page's own period |
| Trends | yes | yes - the page control owns it, and writes the shared window |
| Rewards | yes | no |
| License Pass | **no** | no |
| Tasks | **no** | no |

License Pass and Tasks are not in `ROUTE_CONTEXT_KEYS` (`src/lib/operator-context.ts`),
so `buildOperatorHash` drops the window from the URL. `updateContext({window})`
therefore never survives the next hash sync, and the four buttons visibly snap
back to `30D` without doing anything - confirmed live: after clicking `1D`,
`7D` and `All` on both routes, the group still read `30D=true`.

On the one route where the group both persisted and applied (Trends), the page
control beside it already did the same job.

**Fixed.** The group is removed from the context bar, along with its now-dead
CSS. The compact chip that reports a carried window and clears it stays, and
the copy now says "License focus follows you across NodeHub pages" instead of
promising a window behaviour the bar never delivered. Trends' range control
still writes the shared window for the routes that read it.

Verified: zero `Workspace reward window` groups on all seven routes that render
the bar (Overview, Nodes, Insights, Trends, Rewards, License Pass, Tasks), with
zero document overflow at 375 and 1440.

### 7. A metric contradicted its own detail line (fixed)

Insights labelled the provider's average 7-day uptime "Fleet health signal",
while the detail under it already read "Complete scan - average 7D uptime". The
label implied a composite health score, which is why the page could show 56.24%
next to Overview's "Lowest 7D uptime 97.23%" and read as a contradiction. The
label is now "Average 7D uptime", which matches the value and its detail.

### 8. Messages carried the same facts three times (fixed)

The inbox rendered the same triage state three times over: a kicker and an `h2`
both reading "Support inbox" above a subtitle that explained the page, a summary
strip repeating the four filter counts immediately before the chips that own
them, and a per-row license ID whose value the conversation panel already prints
under "Conversation details". Selecting a conversation then appended a "Decision
details" disclosure whose fields - confidence, reason code, considered-message
counts, intent, safety rules, evidence pairs, limitations - the assist panel
already renders directly above the draft.

Removed: the summary strip, the duplicated kicker and subtitle, the row-level
license ID, the `DecisionDetails` disclosure, and the card chrome the split was
wrapped in (the list and the conversation pane are now one surface divided by a
single border, which is also what the repo's frontend bar asks of nested cards).
The conversation list keeps alias, state badge, summary and last activity; the
panel keeps the license ID, eligibility, lease end, message counts and the
assist rationale.

## Held for explicit sign-off

The goal's boundary holds these because they touch provider writes:

- Settings: the "Preview changes - saving unavailable" draft editor (three
  sliders, a switch, Review, Reset). It cannot save by design; it previews
  lease-preference writes.

The "Preference guardrails" card was **removed** rather than held. It is not a
control: it explained internal engineering constraints (readback verification,
write gating) to an operator who cannot act on any of them, which is exactly the
purposeless copy this audit removes. Removing an explanation enables no write.

## Live control trace

Every visible control on all 12 production routes, captured in the signed-in
session (`0x15f8...2a51`, 5,005 licenses) with its disabled state. Production
served `cb376f9` when this trace was taken, so it is the state *before* the
fixes above.

| Route | Enabled controls | Disabled controls | Dashes | Unknown wording |
|---|---|---|---|---|
| Overview | Refresh account | - | 0 | 0 |
| Nodes | Refresh, Analyze full fleet, 8 exception chips, Export current page, per-row open | Previous | 49 | 1 (`Needs review: count unavailable`) |
| Licenses | Refresh, Export CSV, 8 status chips, 4 window tabs, Analyze full fleet, per-row focus/open | Refresh inventory | 18 | 0 |
| Insights | Refresh, context window, Analysis period, Calculate earning counts | - | 4 | 0 |
| Trends | Refresh, context window, Rewards range, Refresh history | - | 3 | 3 |
| Rewards | Refresh, Rewards window, Withdrawals, Allocations, Export page CSV, Next | Previous | 0 | 1 |
| Messages | Refresh, Scan messages, New broadcast, 4 filter chips, conversation list | Previous | 0 | 1 |
| License Pass | Refresh, Refresh activity, 6 config inputs, pool search | Save configuration, Create integration token, Add selected to pool, Remove selected, Clear selection | 0 | 1 |
| Tasks | Refresh, 4 window tabs, Export page, task family | Previous | 0 | 2 |
| Bridge | Refresh, bridge search, status filter | Export CSV | 0 | 0 |
| Security | Refresh | - | 0 | 3 |
| Settings | Refresh, 13 accent swatches, custom colour, 4 draft inputs | Review proposed changes, Reset | 0 | 5 |

Two clusters in that table are one decision each rather than one item each:

- **License Pass** offers six editable configuration inputs while every action
  that would persist them is disabled. The page cannot save by design.
- **Settings** offers four working draft sliders and a working switch while
  `Review proposed changes` and `Reset` are disabled because the draft is
  clean. The editor can never save.

Both are provider-write surfaces that the repository gates off, so they are
held for sign-off rather than removed here.

## Detail surfaces

Both drilldowns were opened against the live account and their full control set
enumerated.

**License workspace** (`#/licenses?license=...`, opened from a row): Back to
inventory, Previous license (`disabled` at index 1 of 5,005), Next license,
Evaluate, Copy ID, Edit alias, Review lease, Message ULO, four tabs (Overview,
Rewards & uptime, Messages, Identifiers), and Review lease settings change. All
keep.

**Node detail** (`#/nodes?license=...`, opened from a row): Back to fleet, Close
license detail, Open reward & uptime history, Copy ID, plus a link to the
license workspace that only appears when the row is leased. All keep.

Both panels mixed two conventions for a missing value inside one view: `Not
returned`/`Not reported` alongside a bare dash, so the same gap read as two
different things.

- **Fixed.** The node detail panel now says `Not returned` for missing 7D
  uptime, 7D rewards, 24H rewards and lease end.
- **Fixed.** The license workspace's `Lease & activation` panel now leaves a
  missing date `null` so its own `Not reported` fallback applies. `Activation
  start` and `Activation end` were the only two dashes on that surface, because
  `formatDate(null)` bypassed the fallback.
- **Fixed.** The license workspace's `7D uptime` tile says `Not returned` when
  neither a live row nor the snapshot carries a value, matching the three tiles
  beside it.

## Control exercise

Filters, tabs, window groups and range controls were clicked on the live account
rather than only enumerated. Each click was compared against a page fingerprint
captured before it, with the context bar excluded so a control's own pressed
state could not masquerade as an effect.

| Route | Controls exercised | Controls with no effect |
|---|---|---|
| Licenses | 12 | 1 - the already-active `All returned` chip |
| Nodes | 8 | 1 - the already-active `All licenses` chip |
| Insights | 8 | 1 - the already-active `30D` period |
| Trends | 8 | 3 - the active default plus the two inert group buttons |
| Rewards | 6 | 1 - the already-active `30D` |
| Messages | 8 | 1 - the already-active `Needs you` filter |
| License Pass | 4 | 4 - all inert, see finding 6 |
| Tasks | 4 | 4 - all inert, see finding 6 |

Everything that showed no effect was either the control that was already active
(so a no-op is correct) or one of the inert workspace-window buttons now removed
by finding 6. No other dead control was found in this pass.

## Verification

- `npm run verify` green on the fixed tree: lint, typecheck, build, 1008 BFF
  tests, 112 CI tests, contract audit, secret scan, client artifact audit,
  bundle audit, public canary (both read routes 200). 0 failures.
- Rendered sweep on the local fixture build: all 12 routes at 375, 768, 1280 and
  1440 - 48 navigations - with `document.documentElement.scrollWidth` equal to
  the viewport width in every one, so no document-level horizontal overflow at
  any width. The elements that do cross the viewport edge on Nodes, Licenses,
  Insights, Trends, Rewards, Tasks and Bridge were each traced to an ancestor
  with `overflow-x: auto` (the inventory grid, the chip rails, the `ui-table`
  wrappers): they scroll inside their own frame instead of pushing the page.
  Zero uncontained offenders.
- The withheld Nodes count names itself in the rendered app: the `Needs review`
  chip renders `—` with `title` and `aria-label` "Needs review: fleet-wide count
  needs a complete fleet scan", and the search scope line reads "count not
  reported by this read".
- Zero `Workspace reward window` groups on every route that renders the context
  bar (Overview, Nodes, Insights, Trends, Rewards, License Pass, Tasks).
  Insights still renders its `Analysis period`, Trends its `Rewards range`, and
  Licenses its `Reward window · UNO` rail tabs - the page-level controls that
  actually drive a view. After the group's removal neither License Pass nor
  Tasks renders a window control at all, which matches the table above: those
  two routes never reacted to one.
- Settings no longer renders `Preference guardrails` at any width.
- One window control group per route, verified on the built app: Insights
  renders `Analysis period` and no `Workspace reward window`; Trends renders
  `Rewards range` and no `Workspace reward window`; License Pass renders neither.
- Unauthenticated fail-closed timing measured against production
  (`manage.unetworknodes.io`, 2026-09-19): `/api/session` 0.13 s,
  `/api/dashboard/summary` 0.08 s, `/api/licenses/inventory` 0.07 s,
  `/api/rewards/allocations` 0.06 s, `/api/bridge` 0.74 s. Every provider-backed
  route refused with `SIGN_IN_REQUIRED` in well under a second when no session
  cookie is present, so the fast path finding 1 depends on is intact.
- Live evidence on all 12 production routes plus both detail surfaces was
  captured in the signed-in session (`0x15f8...2a51`, 5,005 licenses): the
  License workspace opened at `#/licenses?license=lr_2b3ada5f...` with all nine
  controls and four tabs present, and the node detail opened at
  `#/nodes?license=0x2f928edf...`. Rendered checks on both detail surfaces at 375
  and 1280 found zero overflow and zero clipped text, and `Lease & activation`
  reports `Not reported` instead of the two dashes it previously printed.

Two items remain open rather than proven, and both need a live signed-in
session:

- Finding 1 (the accumulated-timeout hang) needs an authenticated session whose
  provider tokens are dead, which is the state the audit hit by accident. It
  cannot be reproduced from outside that state, and the browser will not let an
  agent press the wallet signature that would create a fresh one.
- The signed-in re-check of the working-tree fixes: the capture above is the
  pre-fix production build (`cb376f9`), so the fixes themselves are proven on
  the local build and in the rendered sweep, not yet on production.

## Release

The fixes landed as `2b33117` on `main` and published through the repository's
own workflow (run 35423098257): staging verified, the wallet-signed acceptance
passed, production deployed and the origin smoke passed.

- The production entry chunk changed from `index-DkEL4SYW.js` to
  `index-9HZdqnrW.js`, so the origin is serving a new build rather than the one
  this audit walked.
- The served bundle contains the new withheld-count wording
  (`fleet-wide count needs a complete fleet scan`) and no longer contains
  `Preference guardrails`, which is the removal above, confirmed on the
  published artifact rather than on the working tree.

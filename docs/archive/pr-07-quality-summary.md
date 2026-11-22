# PR #7 quality pass summary

Date: 2026-09-16
Environment: local fixture/demo (`BFF_MODE=fixture BFF_DEMO_SESSION=1`)

PR #7 applies a cross-product quality pass while preserving the existing
NodeHub design system and fail-closed provider boundaries. The navigation now
groups destinations by operator job, legacy `#/network-incentives` and
`#/dispenser` links canonicalize to their owning workspaces, and the distinct
hourly/withdrawal network detail lives at `#/insights?view=network`.

## Product changes

- Shared reads retain successful account-scoped data while routes change,
  revalidate on return, deduplicate concurrent requests, and suppress late
  responses after a session is cleared.
- Statistics keep validated fleet metrics when optional provider group metadata
  is null or malformed; those labels remain explicitly unavailable with a
  partial envelope and visible scope warning. Full scans expose separate
  `metadataCoverage` while ownership and metric validation stay strict.
- Live Node inventory builds use a bounded 100-read budget when the provider
  caps pages at 100 rows, allowing the observed 5,005-row account to complete
  in the tested adapter; Cloudflare's durable Worker budget remains unchanged.
- Ambient operator context is route-aware: reward windows, license focus, and
  status filters are carried only to workspaces that use those semantics, with
  regression coverage for unrelated destinations.
- Tasks reuse a session/page cache, announce pagination and task-family reward
  shares to assistive technology, and distinguish a search with no matches from
  provider rows whose task labels were not returned.
- Lease, alias, message, settings, and inventory workflows no longer render
  dead buttons for unverified provider writes. They retain editable review
  flows and show a compact explanation when the final write remains gated.
- License action dialogs capture the opener once and restore it on close without
  stealing focus during child updates. Unavailable inventory windows remain
  visible as labelled, noninteractive context.

## Evidence

- `npm run verify` completed successfully; the raw local log is retained at
  `artifacts/pr07/npm-verify-final.log` (ignored from publication): lint, TypeScript/Vite
  build, 864 BFF tests plus 112 CI tests, contract audit, secret scan, client
  artifact audit, bundle audit, and public canary. The final entry bundle is
  449.94 kB (136.73 kB gzip) and CSS is 149.37 kB (24.03 kB gzip), compared
  with the 443.40 kB / 134.89 kB and 148.90 kB / 23.93 kB baseline.
- Focused checks pass: `server/dashboard-render.test.mjs` (49/49),
  `server/resource-state.test.mjs` (6/6), `server/navigation.test.mjs` (4/4),
  and Cloudflare smoke/acceptance harness tests (29/29).
- The final post-crawl fixture pass records 208 route/viewport captures across
  320, 375, 430, 768, 1024, 1280, 1440, and 1920px in both themes, with no
  horizontal overflow and no uncaught page errors in
  the local `artifacts/pr07/current-matrix/baseline-crawl.json` report (ignored
  from publication).
  The only browser console responses are the expected fixture 503 for the
  intentionally unavailable fleet scan. Targeted Chrome checks also verify
  grouped navigation, both legacy redirects, the Insights network detail,
  named controls, and mobile overflow at 320px and 375px.
- The focused fixture interaction scenario completed with 104 captures, 629
  assertions, and zero harness errors; the raw local report is
  `artifacts/pr07/browser-final-pass/report.json` (ignored from publication).
- A compact set of synthetic light/dark review captures is committed in the
  [curated visual evidence](pr-07-evidence/README.md). It contains no live
  account data; the complete viewport matrix remains local evidence.
- A browser extension zoom check set Chrome to an actual 200% layout zoom
  (`getZoom=2`, device pixel ratio 2, CSS viewport 640px from a 1280px window).
  All 12 canonical pages plus the Insights network detail remained contained;
  raw screenshots are in the local `artifacts/pr07/zoom200/` directory (ignored
  from publication). The current Tasks pending/Extended Telemetry presentation
  was also checked at 200% in `artifacts/pr07/tasks-zoom200-current.json`.
- Bounded live read-only QA in the existing Comet session found one searchable
  operator and opened its conversation. The provider reported messaging
  disabled and no returned history; returning to Operators retained the query
  and restored search focus. No request IDs appeared in sanitized Nodes/Trends
  errors, and no wallet signature or provider mutation was performed.
- A later signed live walkthrough restored Overview and verified 5,005-license
  full-fleet scan metrics (357 earning, 398 flagged, zero 0%-uptime rows),
  Trends and Network detail with optional-metadata warnings, Tasks pagination
  and filter/back persistence, and expected read-only License Pass, Settings,
  Security, and Bridge states. The post-fix live Licenses inventory completed
  its 5,005-row snapshot in 54 bounded reads; a visible account alias filtered
  to one result, opened a read-only license workspace, and Back preserved the
  query and one-result context. License Pass showed the complete 5,005-license
  snapshot and separate snapshot-only pass-readiness while live lease state was
  unavailable. Responsive fixture captures for the Tasks pending-unlock state
  are in the local `artifacts/pr07/tasks-responsive/` directory (ignored from
  publication).
- A diagnostics-enabled live replay identified provider reward rows with
  `taskMetadata: null`; the validator now accepts that optional SQL NULL or
  omission while retaining strict object validation for non-null metadata.
  The regression is covered in `server/bff.test.mjs`. Post-fix Tasks replay
  recovered 20 allocations on page 1 ($0.92 known reward; page 2 also returned
  20 rows at $0.73) and surfaced the account summary's $24.44 pending reward
  balance separately from page values. Trends, Nodes, and network
  Insights then recovered after the localized group-metadata handling was
  deployed: Trends showed its chart with an unavailable-metadata warning,
  Nodes showed 25 of 5,005 rows and a complete ownership-checked scan, and
  network Insights showed hourly and withdrawal statistics with the same warning.
- `npm run cf:dry-run` bundled the Worker without publishing (804.80 KiB,
  174.55 KiB gzip) and listed the D1 and ASSETS bindings. A local workerd
  `cf:smoke` run was read-only and passed the static asset and source-denial
  checks (2/5); the three API checks returned 500 because the local live
  contract/D1 setup is not provisioned: the local D1 metadata has migrations
  0001–0003, while this worktree adds 0004–0006. Applying migrations was outside
  this pass. No staging or production writes were attempted.

## Remaining boundaries

The restarted live BFF completed the Comet account's 5,005-row inventory in 54
bounded reads (100-row provider cap after three refused probes). License Pass
readiness was separately verified from the complete snapshot; publishing and
live lease verdicts remained unavailable and no issuance was attempted.

The fixture crawler still reports expected 503 responses for unavailable live
reads. The acceptance harness performs signed
authentication and logout mutations and was not run in this pass. Cloudflare
dry-run evidence does not establish that a release is deployed. An intermediate
crawl exposed a React “Maximum update
depth exceeded” loop on Licenses, Security, and Settings; the callback and
preference dependency fixes were followed by the final matrix and a targeted
sequential crawl with zero max-depth errors. Actual browser layout zoom at
200% was subsequently verified with the extension zoom harness; every tested
page remained contained at the resulting 640px CSS viewport.

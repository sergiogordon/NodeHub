# PR #62 knowledge and Overview correction handoff

The Knowledge editor now offers one deliberate **Publish Reviewed Knowledge**
action and useful local draft evidence previews with generation disabled.
Overview exposes **7D / 30D / 90D / All time** directly on its earnings chart,
defaults to 7D and saves the choice through existing guarded layout autosave.
PR #62 remains the combined draft integration candidate on main
`072d17efa426de2de72962aceab39f2e162be71c`.

Reviewed application commit: `c946f3ea74f1df0be0c7dd98d085a6b0f271bcbf`.
Application tree: `c9b214352173b259bd29f2aa576a8d634ba829bd`.
Its preceding Knowledge commit is `8b58d8706e2f3a48cf297b1a64556153f737a5c8`.
The exact final docs-only child head and tree are recorded in the PR handoff;
compare them before using the existing authenticated GitHub source route.
The [correction inventory](../../archive/luna-community-evidence/knowledge-overview-corrections.json)
binds every changed source file, browser report and preserved application object.

## Knowledge workflow

Save the owner's edited draft first, inspect its local preview, then deliberately
publish if the owner approves it. Publication preserves tenant/owner isolation,
revision checks, source provenance, idempotency and protected numeric split claims.
Unconfirmed dates and distributions remain unknown. Safe matching paragraphs are
returned complete; this evidence preview does not generate or send a model reply.
Imported-source notes remain visible without redundant acknowledgment checkboxes.
Unsafe instructions and numeric account split claims still block publication.
Calendar and per-GB price detection no longer misclassifies valid nearby evidence.
Existing saved drafts are not automatically edited or reclassified: an explicit
owner save runs validation against the owner's current text.

Preview cancellation, failures and retries preserve the saved draft. Changed
questions clear old previews. Dirty edits survive refresh; stale revisions require
comparison and refresh. Polling pauses during requests and clears obsolete previews
when a new draft arrives. Uncertain publication retries create one audited revision.

## Overview coverage

All time means every history day returned by the existing account-scoped
daily-statistics contract (`scope: all`); upstream retention is not verified as
lifetime coverage. The UI says so. No new history truncation or cross-tenant read
was introduced. Complete allocations replace matching statistics days once and
retain older statistics days outside that read. BigInt totals stay exact.

7D, 30D and 90D use inclusive UTC day boundaries. Long histories use weekly or
monthly presentation while retaining every raw returned day for calculations.
Unknown amounts remain unknown, and missing whole periods break chart lines.
License counts are limited to returned/cached daily coverage; aggregated counts
are labeled peak recorded daily, never a distinct period license count.

## Verification

The final complete `NODE_USE_ENV_PROXY=1 npm run verify` rerun exited 0 with
1,470 application and 131 script tests, zero failures/skips, lint,
typecheck/build, account/provider integration checks, contracts, secret/client
audits and public read-only canaries. One final-chain upstream bundle request
failed transiently; its separate retry inspected 85 assets successfully, with
complete coverage and no missing contracts. The complete final chain then passed;
the failed earlier invocation remains recorded as a failure.

New browser suites pass eight Knowledge workflows and five Overview workflows;
the existing text-only Knowledge suite passes three more. Each suite checks
375/768/1280/1440 widths with zero browser errors and zero inference/extraction
calls. They use real components, authenticated local BFF, encrypted SQLite and
synthetic private history. They cover save/preview/publish, reload/retry/cancel,
stale revision and polling races, isolation, autosave/back/refresh, loading/error
states, UTC windows and a 5,000-day history. Existing backend denial tests cover
nonowners; real browser API checks cover signed-out, foreign-origin and other-owner
private reads. Screenshots were inspected locally.

Independent review found and resolved the preview polling race, older-history
replacement, aggregated license labels, gaps and the invalid-date masking bypass.
Final independent checks passed 14 Knowledge/BFF tests and 39,211 detector
assertions; the earlier helper review passed 501 assertions and 56 affected tests.
No remaining source blockers were found. Production-config **local dry-run**
passes at 4,892.29 KiB / 1,140.29 KiB gzip; it does not deploy or access remote D1.

## Mac release boundary

Parent/Mac reports source `32f5b2f45ed21eabb2a50302d56bfd4696784c02` deployed as
Worker `254dbb00-817c-4fa5-8000-274ea92cf28f`, and Workers Paid now active.
These are parent observations, not cloud production readbacks. The former Free
10ms gate is historical; actual Paid CPU, private access and release readbacks
remain Mac work. Coordinate the separate UX polish branch using this exact head;
this correction changes Settings Knowledge and Overview, not Messages, Community
Manager, Licenses or Insights components.

Preserve the owner's current **UNO meeting update — October 6, 2026** draft and
its saved edits. This task performs no production write or private publication.
Do not import fixtures, overwrite the draft or auto-publish it. Migrations,
Wrangler configuration, shared support knowledge and existing dispatch/budget
gates are unchanged. No new migration, credentials, reservations or jobs are
required. Generation, planning, delivery and OCR remain off. Local evidence
preview needs no paid-provider activation; a future model-generated reply needs
its separate bounded approval. Any live outreach activation still requires the
verified release and explicit recipient/category limits.

Use a separate Mac worktree pinned to the final handoff SHA. Verify its exact
tree, inventory and unchanged object IDs. Main and PR #59/#60/#61 were not edited.
No merge, deployment, remote migration, customer outreach, paid inference, billing
change, Actions dispatch/rerun or paid CI occurred here. Commits carry `[skip ci]`;
absent/skipped CI is not a pass. Keep PR #62 draft until Mac completes release QA.

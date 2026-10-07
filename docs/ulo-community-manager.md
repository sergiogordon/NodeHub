# ULO community manager in Broadcasts

This branch adds community planning and owner QA review to NodeHub's existing
Broadcasts workspace. It welcomes recent enrollments and prepares useful help
after previous engagement. It uses existing NodeHub ULO conversations. No email,
SMS, paid model call or community message is sent by this implementation.

The designated owner's enrolled ULOs are included automatically. There is no
recipient enrollment opt-in step. Existing provider messaging restrictions,
blocks and unsubscribe requests remain binding. Other owners have private,
disabled-by-default policies until they configure their own community planning.

## Plan and delivered behavior

1. Inspect existing Broadcasts, owned-license messaging, tenant membership,
   support contexts, automation queue and encrypted outbox on verified main.
2. Extend Broadcasts with private cadence controls, bounded recipient checks,
   explainable previews and an owner-only QA queue.
3. Persist tenant/ULO engagement, shared contact cooldowns, policy revisions,
   reservations and review claims with encrypted D1 CAS.
4. Prepare a bounded planner using the existing queue, while leaving its
   background release gate and all community delivery disabled.
5. Exercise BFF authentication, real SQLite and workerd/D1, browser widths and
   independent review; publish a draft with concrete activation gates.

The initial configurable defaults are seven days after an unanswered first
message before one useful follow-up, then a thirty-day pause after a second
nonresponse. After that pause, planning waits for a reply. It does not repeat
unanswered encouragement. Engaged check-ins default to seven days, shared
operator/support contact cooldown to seventy-two hours, and per-recipient limit
to one message per week. Review reservations default to five daily and twenty
cumulative. Raising a cap is an explicit settings change, never an automatic
refill. The default schedule is Monday/Wednesday/Friday with quiet hours from
22:00 to 08:00 in the owner's configured timezone; no fixed daily blast exists.

Fresh ownership, lease, conversation, participant and complete bounded history
must agree. Unknown or open support issues, recent operator contact, incoming
questions, changed policies, stale evidence, provider restrictions, mute or STOP
suppress preparation. Bare STOP commands and explicit contact-stop phrases are
sticky; operational support text such as “my node won't stop restarting” remains
a support question. Owner Resume cannot undo a customer's unsubscribe.

## Architecture and boundaries

- `server/license-broadcast.mjs` retains its existing audience and structurally
  refused mass-send confirmation. Community discovery checks four owned bound,
  leased licenses per page, then previews each recipient separately.
- `server/broadcast-community-policy.mjs` supplies neutral, versioned help
  templates, strict private owner policy and timezone/DST eligibility. It contains
  no rewards, earnings pressure, CCV claims or tenant-specific incentives.
- `server/broadcast-community.mjs` has no model or provider-write dependency.
  Approval records QA only. Review rechecks history, ownership, support, settings
  and contact revisions. Reviews expire after twenty-four hours; uncertain
  dispatch barriers never expire into renewed permission.
- `server/storage/d1-broadcast-community-store.mjs` uses direct encrypted SQL CAS
  rather than hydrated snapshots. Atomic insertion binds current policy/contact
  revisions, prevents duplicate input and pending-recipient jobs, and reserves
  daily/cumulative allowances. Review claims have sixty-second leases. Every
  identity and mutable job field is authenticated by encryption additional data.
- Manual hosted sends record recipient contact before their existing durable
  outbox provider POST. Support generation holds the recipient before its work
  begins. This provides shared cooldowns even after an uncertain manual send.
  A contact-store error closes that provider boundary.
- The planner reuses `AUTOMATION_QUEUE`. Each invocation checks one tenant,
  discovers one page or prepares one recipient. Durable checkpoints and CAS
  leases support interruption and idempotent preparation. Disconnected tenants
  advance the cursor. Repeated local DST hours share a planning slot. Terminal
  plans immediately remove recipient/cursor payloads and expire after thirty days.
- Review lists prioritize pending work and show at most fifty jobs. Terminal
  message payloads are removed after thirty days on access; metadata, reservations,
  mutes and unresolved delivery barriers remain. Storage stops safely at one
  hundred checks per tenant/local day and 2,048 retained jobs per tenant. No
  unbounded purge or standing production retention job is created.
- Owner-only UI uses the existing design, lazy loading and native labeled controls.
  Messages exposes an unread community-review action. Account settings points to
  Messages → Broadcasts. Unsaved controls prevent preview preparation.

`NODEHUB_COMMUNITY_REVIEW=1` would expose owner QA on the D1 runtime after a
separately reviewed schema/release. `NODEHUB_COMMUNITY_DEFAULT_TENANT_ID` must be
the verified owner's tenant ID, never a guessed wallet mapping.
`NODEHUB_COMMUNITY_KILL_SWITCH=1` suppresses community preparation. None of these
settings were changed in a deployed environment. Hosted Node rollback without
the feature flag remains unaffected; missing community storage fails closed.

`COMMUNITY_BACKGROUND_ACCEPTED` is source-controlled **false**. Setting
`NODEHUB_COMMUNITY_BACKGROUND` alone cannot start background planning. Existing
cron and queue resources were not changed. An approved QA preview is never
standing outreach permission. There is no community dispatch command.

The model reservation ledger defaults to zero allowance and has no caller.
It tests concurrent daily/cumulative reservations and conservative uncertain
spend accounting. It does not authorize paid inference or reuse another tenant's
Luna allowance.

## PR #60 integration

This is an independent main-based branch, not a stack or competing edit of
`feat/luna-tenant-knowledge`. Verified base was
`072d17efa426de2de72962aceab39f2e162be71c`; PR #60 remained draft at
`b89d7e5d25e59c451bda7a25915b5dca220c97da` and PR #59 at
`62b0517e81a27523ab48f32b5e5c96c71b07e702` during verification.

Migration `0023_broadcast_community.sql` is additive and unapplied; numbering
leaves PR #60's 0020–0022 intact. It was applied only to disposable local fixtures.
When PR #60 lands, reconcile shared BFF/session/App edits and use its approved
tenant knowledge/revision evidence for richer community wording. No CCV archive,
bonus policy or other owner's private material was copied into this feature.
Current neutral templates carry `community-help-v1` provenance; reviewed tenant
knowledge retrieval/generation is a remaining integration dependency.

## Verification receipt

- Full `NODE_OPTIONS=--use-env-proxy npm run verify` passed lint, typecheck/build,
  1,370 application tests and 130 script/contract tests, provider drafting checks,
  account-settings checks, contract audit, secret scan and client-artifact audit.
  It then failed the upstream source-coverage bundle audit. This includes the
  real workerd/D1 test, also independently run with no external egress.
- The failing audit scanned 85 public upstream assets with zero fetch failures.
  Missing entries were `ugrid_summary`, `ugrid_list`, `ugrid_enrolment_end` and
  `ugrid_enrol`. The identical command on an isolated unchanged-main checkout at
  `072d17e` produced the identical missing list. Full verify is **not green**;
  this pre-existing contract gap remains a release blocker.
- The public read-only KYC/bridge canary passed separately with HTTP 200 and
  valid schemas. It exercises no customer messaging or financial actions.
- Independent GPT 6.1 Sol HIGH review reran 57 focused tests and `git diff --check`.
  All concrete findings were resolved: cooldown identity across time boundaries,
  incomplete history, support escalation classification, review queue priority,
  expiry races, tenant fairness, checkpoint retention and STOP false positives.
  The additional workerd/D1 test passed separate independent review (1/1).
  Review covers the disabled-delivery/dormant-planner scope, not live readiness.
- The synthetic browser harness passed 25 checks at 375/768/1280/1440 widths,
  including labels, keyboard save, unsaved protection, eligibility explanations,
  QA approval, immediate mute, non-owner hiding and no horizontal overflow.
  Zero browser errors; no send, confirmation or automation requests.
- Cloudflare staging bundle dry-run passed. It was a local `--dry-run`, not a
  deployment, remote migration or proof of production CPU performance.

Browser evidence: [report](community-manager-evidence/report.json),
[375px](community-manager-evidence/community-375.png),
[768px](community-manager-evidence/community-768.png),
[1280px](community-manager-evidence/community-1280.png),
[1440px](community-manager-evidence/community-1440.png).
Run `npm run test:messages:community-browser` with the installed Playwright
module and Chromium executable (override `PLAYWRIGHT_MODULE` and
`PLAYWRIGHT_EXECUTABLE` where needed). All provider data is synthetic.

## Remaining release and activation decisions

Keep this PR draft. Before exposing QA, review migration target/backup/recovery,
verify owner/tenant mapping and timezone, fix the upstream contract audit, and
validate the feature against real staging roster/support freshness. Measure
Worker CPU for encrypted review/status/discovery on the current Free 10ms plan;
local browser checks, SQLite and bundling cannot establish that budget.

Before background planning, explicitly authorize and verify its bounded cadence,
queue behavior, storage/retention capacity and runtime limits. Before outreach,
verify the accepted provider delivery contract, connect community jobs to the
existing durable outbox, implement final recency/mute/support/new-inbound checks
at dispatch and prove uncertain-result reconciliation without duplicates. Obtain
separate bounded recipient/category activation; do not infer permission from
these defaults or this roadmap. Richer wording additionally requires PR #60
approved tenant knowledge and any separately consented, reserved inference budget.

No merge, deployment, remote migration, production configuration change,
recurring production job, customer outreach, paid inference or new credentials
were performed. GitHub Actions quota is exhausted through November 1; no paid CI,
manual workflow or rerun was requested. Publication uses `[skip ci]` and local
evidence rather than claiming a skipped or absent CI run passed.

# NodeHub Community Manager

On the isolated combined integration branch, PR60's real tenant knowledge service
is now bound into the BFF. Approval and delivery fence current knowledge in D1;
support confirmations also reject archived or replaced publication evidence.
See [combined security review](../../security/luna-community-security-review.md) for current
integration evidence and release limits. Historical standalone validation below
describes PR61; it does not validate the combined candidate's exact SHA.

This branch adds a standalone **Community Manager** feature to NodeHub at
`#/community-manager`, with its own owner navigation, settings and QA review.
It reuses the existing messaging, audience discovery and durable outbox internally. It welcomes recent enrollments and prepares useful help
after previous engagement. It uses existing NodeHub ULO conversations. No email,
SMS or paid model call is made. The internal delivery processor is implemented
and tested with synthetic providers; production community delivery stays disabled.

The designated owner's enrolled ULOs are included automatically. There is no
recipient enrollment opt-in step. Existing provider messaging restrictions,
blocks and unsubscribe requests remain binding. Other owners have private,
disabled-by-default policies until they configure their own community planning.

## Plan and delivered behavior

1. Inspect existing Broadcasts, owned-license messaging, tenant membership,
   support contexts, automation queue and encrypted outbox on verified main.
2. Create a standalone NodeHub Community Manager page with private cadence
   controls, bounded recipient checks, explainable previews and owner-only QA.
3. Persist tenant/ULO engagement, shared contact cooldowns, policy revisions,
   reservations and review claims with encrypted D1 CAS.
4. Prepare a bounded planner using the existing queue, while leaving its
   background release gate and all community delivery disabled.
   Complete per-recipient delivery through the existing durable messaging outbox,
   finite activation, final race fencing and receipt/recovery without repeat POSTs.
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
- The owner-only `#/community-manager` page uses the existing design and lazy
  loading. Review queue, Recipients and Settings are separate views; explanation
  identifies it as a NodeHub feature. Desktop/mobile navigation, Messages unread
  alerts and Account settings open this page directly. Unavailable/non-owner
  routes mount no private controls and issue no community request. Broadcasts no
  longer embeds this UI. Unsaved customizations survive view changes and immediate
  mute actions, and block new preview preparation until saved.
- `server/broadcast-community-delivery.mjs` processes one approved recipient at a
  time through the existing reviewed single-thread messaging contract. It never
  invokes the refused mass-send command. Review approval alone cannot dispatch.
  A separate encrypted activation must specify exact approved job IDs, recipient
  hashes, categories, daily/cumulative caps and expiry within twenty-four hours.
  There is no activation or dispatch HTTP endpoint, and no activation was created
  outside synthetic fixtures.
- Delivery links one existing outbox confirmation to the encrypted community job
  before POST. Atomic reservations conservatively count failed/uncertain attempts.
  Fresh history/support/knowledge checks precede a final D1 CAS fence binding job,
  contact, owner policy, activation, active session and owner account. Synchronous
  clock/expiry/session checks follow the fence. Durable tenant-session reads also
  reject a cached handle revoked by another Worker.
- A lost linking/receipt response recovers the same outbox. Claimed or uncertain
  outboxes permit readback only, including after mute or activation expiry. Missing
  readback leaves a permanent recipient barrier. Verified receipts update shared
  contact and weekly engagement. Fair cursor rotation lets uncertain-recipient
  reconciliation run without starving other activated recipients.
- The PR #60 knowledge adapter pins reviewed snapshot/shared/tenant revision IDs
  and bounded policy/source/page provenance. Draft edits do not invalidate a
  published snapshot; archive/publication/rollback do. Owner QA can inspect source
  IDs. Current wording stays neutral: private text is evidence for review, never
  instructions, spending consent or automatic reward-promising template content.

`NODEHUB_COMMUNITY_REVIEW_TENANT_ID` enables owner QA only for one exact
configured `acct_` tenant on D1 while the global review flag stays off. The
pilot production config names only the verified owner tenant; no identity is
hardcoded in service code. The scoped setting takes precedence over
`NODEHUB_COMMUNITY_REVIEW=1`; malformed/empty/multiple IDs fail closed rather
than falling back to global review. Owner subject/wallet, organization membership
and durable session checks still apply to every API, and session availability
drives navigation, direct-page controls and unread-review alerts. Without a
scoped setting, the legacy global flag remains an explicit global QA gate. `NODEHUB_COMMUNITY_DEFAULT_TENANT_ID` must be
the verified owner's tenant ID, never a guessed wallet mapping.
`NODEHUB_COMMUNITY_KILL_SWITCH=1` suppresses community preparation. None of these
settings were changed in a deployed environment. Hosted Node rollback without
the feature flag remains unaffected; missing community storage fails closed.

`COMMUNITY_BACKGROUND_ACCEPTED` and `COMMUNITY_DELIVERY_ACCEPTED` are both
source-controlled **false**. Setting
`NODEHUB_COMMUNITY_BACKGROUND` alone cannot start background planning. Existing
cron and queue resources were not changed. An approved QA preview is never
standing outreach permission. An environment flag cannot authorize internal
community dispatch, and public commands still reject activation/dispatch.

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

Migrations `0023_broadcast_community.sql` and
`0024_community_delivery_reservations.sql` are additive and unapplied; numbering
leaves PR #60's 0020–0022 intact. They were applied only to disposable local fixtures.
When PR #60 lands, reconcile shared BFF/session/App edits and bind its approved
tenant knowledge/revision evidence. No CCV archive,
bonus policy or other owner's private material was copied into this feature.
Current neutral templates carry `community-help-v1` provenance. The compatibility
adapter is implemented/tested against PR #60's real interface, without copying
that PR's implementation or assuming its schema has shipped. The exact blocked
binding is in `server/bff.mjs`: after PR #60's `lunaKnowledge` construction, pass
`knowledge: createCommunityKnowledge({ service: lunaKnowledge, retrieve:
retrieveKnowledge })` to `createBroadcastCommunity`. PR #60 alone owns
`server/luna-knowledge.mjs`, its reviewed publication/guide service and migrations
0020–0022. This branch cannot import an absent module or instantiate those stores
on main's schema safely. Only this real-service binding waits for #60 integration;
mock-reviewed snapshots, stale publication suppression, owner provenance and
neutral-template delivery are complete here. Richer model-generated wording is
not required by the deterministic help path and has no paid inference permission.

The four UGrid inventory entries are the exact narrow hunk already present in
PR #60's `server/source-routes.mjs`. Repository contract audit requires all four
to remain disabled; all are conservatively `write-unknown` with no trusted
schemas, adapters or permissions. This is inventory compatibility, not a UGrid
feature or an enablement. Identical changes can be reconciled when #60 merges.

## Initial verification receipt at 93740d4

- Full `NODE_OPTIONS=--use-env-proxy npm run verify` passed lint, typecheck/build,
  1,370 application tests and 130 script/contract tests, provider drafting checks,
  account-settings checks, contract audit, secret scan and client-artifact audit.
  It then failed the upstream source-coverage bundle audit. This includes the
  real workerd/D1 test, also independently run with no external egress.
- The failing audit scanned 85 public upstream assets with zero fetch failures.
  Missing entries were `ugrid_summary`, `ugrid_list`, `ugrid_enrolment_end` and
  `ugrid_enrol`. The identical command on an isolated unchanged-main checkout at
  `072d17e` produced the identical missing list. This initial run was not green;
  it established the pre-existing gap. The inventory-only continuation above
  addresses it without enabling capabilities; final continuation results follow.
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

Browser evidence: [report](../../archive/community-manager-evidence/report.json),
[375px](../../archive/community-manager-evidence/community-375.png),
[768px](../../archive/community-manager-evidence/community-768.png),
[1280px](../../archive/community-manager-evidence/community-1280.png),
[1440px](../../archive/community-manager-evidence/community-1440.png),
[mobile settings](../../archive/community-manager-evidence/community-settings-375.png),
[desktop settings](../../archive/community-manager-evidence/community-settings-1280.png),
[dark mobile](../../archive/community-manager-evidence/community-dark-375.png).
Run `npm run test:messages:community-browser` with the installed Playwright
module and Chromium executable (override `PLAYWRIGHT_MODULE` and
`PLAYWRIGHT_EXECUTABLE` where needed). All provider data is synthetic.

## Delivery continuation verification at c158016

The continuation exercises discovery → durable planner → owner QA → finite
activation → existing outbox → provider readback → receipt/cooldown. Ten delivery
tests cover concurrent caps/claims, whitelist rejection, lost responses/linking/
receipt writes, readback after mute/expiry, final inbound/support/mute/policy/
published-knowledge races, activation-await mute, durable cross-isolate logout,
post-fence quiet/expiry changes and uncertain-recipient fairness. The separate
workerd/D1 suite covers real CAS/encryption, one intercepted POST after lost
response, concurrent delivery, final contact fence suppression and disabled gates.
Every external provider call is synthetic; no paid model or customer is contacted.

Final local evidence for the continuation (the draft PR records the exact head):

- Full `NODE_OPTIONS=--use-env-proxy npm run verify` exited 0: lint, typecheck,
  build, 1,383 application tests, 130 script/contract tests and all audits passed.
  Public bundle coverage scanned 85 assets with zero fetch failures and no missing
  RPC/functions; public read-only KYC/bridge canaries returned 200 with valid schemas.
- Independent GPT 6.1 Sol HIGH review passed 99/99 combined tests, including both
  real workerd/D1 tests, with no unresolved concrete findings. The delivery runtime
  test intercepts all outbound traffic; it establishes local CAS/receipt behavior,
  not live provider acceptance or Worker CPU usage.
- The browser rerun passed all 25 checks at 375/768/1280/1440 widths with zero
  browser errors. Updated standalone page evidence follows below.
- Staging Worker `--dry-run` exited 0: 1,498.69 KiB bundle / 324.63 KiB gzip.
  This did not deploy or apply a remote migration.

An initial continuation full-run failure from a disposable migration-loader
comment/semicolon bug was fixed in the harness and rerun; no applied migration
was edited.

| Area | Status |
| --- | --- |
| Planning, QA, bounded internal delivery, outbox recovery and neutral knowledge seam | Implemented and verified locally with synthetic providers; production gates remain false. |
| Real published tenant knowledge | One BFF binding awaits PR #60's reviewed module/schema integration, as specified above. |
| Deployment and live outreach | Separate release acceptance, CPU/schema validation and explicit finite activation remain required; none was performed. |

## Standalone page verification

Community Manager is now a separate product workspace. It retains the same private
policy, recipient protections, review records, knowledge seam and durable delivery
system. No delivery path or migration was added for the presentation change.

- Full local `NODE_OPTIONS=--use-env-proxy npm run verify` exited 0: lint, typecheck,
  build, **1,385 application + 130 script tests**, all audits and public read-only
  canaries passed. Source coverage remains complete (85 assets, no missing names).
- Independent GPT 6.1 Sol HIGH review passed **65/65** targeted rendered-component,
  navigation, client and BFF tests; no unresolved concrete findings. The actual
  owner route, private navigation, lazy mounting, draft retention and removal from
  Broadcasts were inspected.
- The browser harness uses actual DashboardShell, hash navigation, Messages,
  Community Manager and the SQLite service with synthetic provider reads. **46
  checks** cover 375/768/1280/1440 widths, keyboard navigation/save, own settings,
  pause/resume, useful/suppressed previews, direct unread-alert routing, QA approval,
  immediate mute with unsaved settings, theme tokens, back/reload, Broadcasts
  separation and non-owner routing with zero private requests. Zero browser errors;
  no dispatch, provider POST, inference or automation call. Screenshots/report above
  are from this final standalone-page run.
- Staging Worker dry-run exited 0, **1,498.69 KiB / 324.63 KiB gzip**; it did not
  deploy. Only disposable fixtures and local files were used.

## Remaining release and activation decisions

Keep this PR draft. Before exposing QA, review migration target/backup/recovery,
verify owner/tenant mapping and timezone, and
validate the feature against real staging roster/support freshness. Measure
Worker CPU for encrypted review/status/discovery on the current Free 10ms plan;
local browser checks, SQLite and bundling cannot establish that budget.

Before background planning, explicitly authorize and verify its bounded cadence,
queue behavior, storage/retention capacity and runtime limits. Before outreach,
verify live acceptance of this community use of the established single-thread
contract and the tested outbox/recovery path. The dispatch and final local race
fence are implemented, rather than left as code work. Provider inbound activity
or knowledge publication after its last external snapshot can still occur between
read and POST: the provider has no observed atomic message-history precondition.
The local D1 fence is the dispatch linearization point; already dispatched requests
cannot be cancelled by a later mute. Validate this bounded read-to-POST limitation
and staging freshness before live acceptance. Obtain
separate bounded recipient/category activation; do not infer permission from
these defaults or this roadmap. Real reviewed tenant-knowledge binding requires
the exact PR #60 dependency above; any optional richer inference additionally
requires separate consent and a reserved budget.

No merge, deployment, remote migration, production configuration change,
recurring production job, customer outreach, paid inference or new credentials
were performed. GitHub Actions quota is exhausted through November 1; no paid CI,
manual workflow or rerun was requested. Publication uses `[skip ci]` and local
evidence rather than claiming a skipped or absent CI run passed.

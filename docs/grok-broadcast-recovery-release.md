# Community Manager delivery recovery release

This is the PR #92 integration and operational handoff, refreshed locally on
October 18, 2026. The isolated candidate merges main
`2c210054e9d08b89894728f3e54fb8ba0acbef25` (through PR #122) into PR head
`0677c43aec5e2e83d1ce308ad63e5963d70489e2`. It retains the reply poller,
mass-audience cache, D1 parameter batching, License Pass recovery and issuance,
Early Match verification and live-bound inventory, and Extend Lease changes.
The source graph preservation test binds the recovery delta to that exact main
tree. Only the preservation and migration-inventory tests conflicted; both now
retain main's newer assertions and the recovery assertions.

This preparation does not transfer deployment ownership from rollout task
`01a14b54-f25b-76b4-ab30-a053a628f0c9`. Its branch, commits and checks are local;
the parent must explicitly hand off ownership before any shared PR write or
release action. The October 17 live observations below have not been refreshed
by this preparation and must not be used as current preflight evidence.

## Delivery behavior and synthetic acceptance

Recipient claims are atomic. A provider confirmation is saved before dispatch,
then reused after interruption; unknown delivery remains unresolved. Recipient
state and draft counters commit in one D1 batch. Confirmation compare-and-set
guards prevent a late preview error from failing an already claimed send.
Approval and continuation state commit together, terminal drafts cannot be
reopened by stale requests, and saved confirmations can reconcile while preview
capacity is exhausted. Unresolved recipients retain their confirmation while
the remaining audience can progress. Only the first successful sent transition
invokes an optional post-send contact callback. Hosted messaging reserves the
original, verified target's contact before the provider POST and omits this
redundant post-send callback. This prevents a later lease/ULO change from
recording contact against a replacement recipient, and avoids a second contact
write failing after the sent commit.

The integrated tests use the real SQLite D1 adapter and encrypted durable outbox,
with a synthetic provider. They exercise simultaneous manual/manual and
manual/cron sends, interrupted confirmation saves, dispatch-claim interruption,
provider commit with lost response, failed readback, failed recipient/counter
commit, expired/unknown confirmations, pacing and terminal-state races. They
assert at most one provider POST, canonical confirmation reuse, transactional
counters and once-only contact callbacks. Separate regressions prove concurrent
unrelated preferences cannot undo a broadcast pause.

At the October 17 inspection, the recovery migration had not been applied to
the inspected live databases.
Its revised copy step preserves all legacy rows, messages and timestamps. Old
`pending` recipients become `unconfirmed` with the explicit
`LEGACY_DELIVERY_UNCERTAIN` marker and a null confirmation. They remain counted
as pending and are excluded from automatic reconciliation and fresh previews.
Historical provider commitment cannot be reconstructed from an outbox hash.
Never reset these rows, infer failure, or replace them with new confirmations.
Any disposition requires evidence and separate explicit operator approval.

## Historical read-only live evidence (October 17)

Cloudflare account: `02f254b7029867c10f7bd62a56ec8ecc`.

| Target | D1 database | Observed state |
| --- | --- | --- |
| Production | `a271f28f-f14a-4ad4-996a-5da42b46418f` | Automation 0027, scale 0028, mass cache 0029, manual replies 0030 and lease extension 0037 are ledgered; recovery is absent. Actual recipients allow only pending/sent/failed and have no confirmation column. |
| Staging | `167f457a-fded-49a3-94ab-2d5b00b95869` | No Grok tables exist. Private 0025–0036 entries are distinct migrations, not equivalents. |

Production aggregate reads during the October 17 task found zero Grok drafts and zero
recipients. One preference row has broadcasts enabled and unpaused. Binding
names show production's master broadcast flag is a secret; its value was not
retrieved. An empty table is a point-in-time observation, not an active-send
drain receipt.

Observed active Worker versions were production
`de24fba8-7b92-44eb-942f-72e318410f85` (deployment
`a24fd8fc-f5ec-4248-b4b3-726229a32d57`, October 17 at 16:22:57 UTC) and staging
`693a4bda-d9be-457e-8f6b-448ca94c7ba0` (rollback deployment
`2f76c8ab-ccbc-45e1-836a-4b8218d3fb27`, October 12). These are baseline
receipts, not deployments of this candidate.

## Reviewed migration sequence

Use a temporary migration directory, exact target database ID, original
filenames, and the normal `d1_migrations` table. Never bulk-apply the repository,
rename migrations, fabricate ledger entries, or apply private beta migrations
by matching numeric prefixes. Cloudflare documents scoped directories in its
[D1 migration configuration](https://developers.cloudflare.com/d1/reference/migrations/).

Staging needs only the following Grok sequence for this feature:

1. `0027_grok_broadcast_automation.sql`
2. `0028_grok_broadcast_delivery_recovery.sql`
3. `0028_grok_broadcast_scale.sql`
4. `0029_grok_broadcast_mass_audience_cache.sql`

Production needs only `0028_grok_broadcast_delivery_recovery.sql` after its
already applied scale and cache. Both orders are exercised with populated
synthetic rows and unrelated schema/ledger preservation. The planner and tests
are in `scripts/grok-broadcast-recovery-schema.mjs` and its test file.

The planner has no network or execution path. Its snapshot helper is for local
synthetic fixtures; do not export live session/customer rows through a connector
to populate it. Live evidence needs a separately reviewed, minimal capture path.
The CLI prints source manifests with `manifest staging` or `manifest production`.
`plan <target> <reviewed-evidence.json> <new-output-dir>` requires a pinned
candidate SHA, fresh target-bound schema, drain and bookmark evidence. It writes
only the approved files and lists the native Wrangler commands for an already
authenticated operator. `postflight <target> <before.json> <after.json>
<plan.json>` checks linked, fresh readback; offline checks are never live receipts.

Before each apply, pin the candidate and SQL digests, coordinate shared release
ownership, prove dispatch is stopped and drained without changing unrelated
schedules, obtain the real recovery bookmark, and refresh ledger/schema/data
evidence immediately. Refuse partial `_next` tables, unexpected columns/indexes,
unknown dependent foreign keys/triggers, unresolved legacy activity or drift.
An independent metadata JOIN was denied with `SQLITE_AUTH`; it was stopped.
Supported earlier `sqlite_master` reads found no additional textual references,
but the full live dependency inventory remains an explicit gate.

After apply, require exactly one original-name ledger entry, the confirmation
column, all five recipient states, the four-column pending index, no `_next`
residue, and preserved rows, aggregate totals and unrelated ledger/schema.
Staging acceptance must precede production apply and deployment. A shared
staging deployment also needs its own source/schema compatibility review:
staging lacks newer unrelated main migrations and still runs an older beta.

## Release gates and rollback

The actual `.github/workflows/deploy.yml` is manual source validation only.
Merge or CI success does not publish a Worker. This task must retain exact-head
checks and independent review, then collect real migration, staging acceptance,
production version and acceptance receipts before claiming production success.

The October 17 execution environment reported Wrangler unauthenticated. This
preparation does not establish current live access. Do not create
credentials, export secrets, change access or insert ledger rows as a workaround.
An existing authorized operator session is required for native migration apply.
No live migration, staging/production release, broadcast, schedule change or customer send has been
performed by this task. Owner-only live-send acceptance additionally requires
verified standing recipient/content authorization; none was established here.

Roll back code only to a reviewed compatible version and retain the migrated
schema and delivery records. In particular, code that treats legacy uncertainty
as failed/pending is incompatible. Do not restore the shared database simply
to undo this feature: a restore could discard unrelated writes. Disaster
restore and legacy-row disposition require separate scope approval.

## Remaining release steps for the deployment owner

1. Confirm the parent has transferred ownership, reconcile any work completed
   by the original rollout, and compare the current remote main and PR #92 head
   against the two source SHAs above. Import the isolated candidate only after
   that comparison; rerun preservation and full checks if either source moved.
   Obtain independent review and CI for the exact resulting shared candidate.
2. Through an existing authorized operator session, refresh target-bound Worker
   version, ledger, schema/index/foreign-key/trigger and aggregate metadata.
   Do not retrieve secret binding values or export customer/session rows. Resolve
   the previously incomplete dependency inventory. If the fresh schema differs
   from the planner's target prerequisites, stop and review a new plan.
3. Review the entire candidate's compatibility with staging, including unrelated
   main migrations 0038, 0039 and 0040. Keep any unrelated schema rollout separate
   from the Grok-only migration directory. Establish the approved minimal live
   preservation-evidence capture path; the full snapshot helper is synthetic-only.
4. For staging, stop only the relevant dispatch producers, prove at least ten
   minutes of drain and zero active/queued/in-flight work, capture the real D1
   recovery bookmark, and pin fresh evidence plus candidate/SQL hashes. Run
   `node scripts/grok-broadcast-recovery-schema.mjs plan staging <evidence.json>
   <new-directory>`. Review its exact native list/apply commands and execute them
   through the operator's existing session, then run the planner's `postflight`
   check against approved fresh readback. The four historical staging migrations
   above apply only if fresh preflight still proves those prerequisites.
5. Release the pinned candidate to staging through the approved operator release
   path and collect actual version and acceptance receipts. The repository's
   `deploy.yml` only validates source. Use synthetic recipients for retry/crash
   acceptance; any real owner-only send requires existing verified authorization
   for that recipient and content.
6. After staging acceptance, repeat fresh preflight, drain, bookmark, scoped
   planning/apply and preservation postflight for production. Historically only
   the recovery SQL was missing; rely on the refreshed ledger. Release the same
   reviewed candidate, verify the active version and owner UI/read paths, and
   resume only the approved dispatch work after all gates pass. Keep legacy
   `unconfirmed` recipients with null confirmation quarantined; never preview,
   reset or redispatch them. Retain migration, version and acceptance receipts.

Rollback remains code-only to a reviewed schema-compatible version. Do not
restore the shared database, rewrite applied SQL, or reopen uncertain deliveries
to undo this release.

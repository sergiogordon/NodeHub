# Community Manager delivery recovery release

This is the PR #92 integration and operational handoff for the October 17,
2026 release. The candidate merges main `419416c707303b95211fc2fc044677c59b095c4a`
into PR head `fec9671416da7ee652c62bd575a6266f50811099`. It retains the merged
reply poller, mass-audience cache, D1 parameter batching, License Pass issuance
and demo, and Extend Lease changes. The source graph preservation test binds
the recovery delta to that exact main tree.

## Delivery behavior and synthetic acceptance

Recipient claims are atomic. A provider confirmation is saved before dispatch,
then reused after interruption; unknown delivery remains unresolved. Recipient
state and draft counters commit in one D1 batch. Confirmation compare-and-set
guards prevent a late preview error from failing an already claimed send.
Approval and continuation state commit together, terminal drafts cannot be
reopened by stale requests, and saved confirmations can reconcile while preview
capacity is exhausted. Unresolved recipients retain their confirmation while
the remaining audience can progress. Only the first successful sent transition
invokes the contact callback.

The integrated tests use the real SQLite D1 adapter and encrypted durable outbox,
with a synthetic provider. They exercise simultaneous manual/manual and
manual/cron sends, interrupted confirmation saves, dispatch-claim interruption,
provider commit with lost response, failed readback, failed recipient/counter
commit, expired/unknown confirmations, pacing and terminal-state races. They
assert at most one provider POST, canonical confirmation reuse, transactional
counters and once-only contact callbacks. Separate regressions prove concurrent
unrelated preferences cannot undo a broadcast pause.

The recovery migration has not been applied to the inspected live databases.
Its revised copy step preserves all legacy rows, messages and timestamps. Old
`pending` recipients become `unconfirmed` with the explicit
`LEGACY_DELIVERY_UNCERTAIN` marker and a null confirmation. They remain counted
as pending and are excluded from automatic reconciliation and fresh previews.
Historical provider commitment cannot be reconstructed from an outbox hash.
Never reset these rows, infer failure, or replace them with new confirmations.
Any disposition requires evidence and separate explicit operator approval.

## Read-only live evidence

Cloudflare account: `02f254b7029867c10f7bd62a56ec8ecc`.

| Target | D1 database | Observed state |
| --- | --- | --- |
| Production | `a271f28f-f14a-4ad4-996a-5da42b46418f` | Automation 0027, scale 0028, mass cache 0029, manual replies 0030 and lease extension 0037 are ledgered; recovery is absent. Actual recipients allow only pending/sent/failed and have no confirmation column. |
| Staging | `167f457a-fded-49a3-94ab-2d5b00b95869` | No Grok tables exist. Private 0025–0036 entries are distinct migrations, not equivalents. |

Production aggregate reads during this task found zero Grok drafts and zero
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

Wrangler in this execution environment reports unauthenticated. Do not create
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

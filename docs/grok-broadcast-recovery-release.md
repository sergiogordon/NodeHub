# Community Manager delivery recovery release

This is the PR #92 integration and operational handoff, refreshed locally on
October 18, 2026. The isolated candidate merges main
`2c210054e9d08b89894728f3e54fb8ba0acbef25` (through PR #122) into PR head
`0677c43aec5e2e83d1ce308ad63e5963d70489e2`. It retains the reply poller,
mass-audience cache, D1 parameter batching, License Pass recovery and issuance,
Early Match verification and live-bound inventory, and Extend Lease changes.
It also integrates PR124 source `2e25c8cb70aaa6c750e21839e5430927798b0e57`, retaining the 45 UNO License Pass default and existing inventory selection behavior. Cloudflare build metadata records that source in a successful build near the October18 00:57 deployment, but no immutable build-to-active-version link has been established. Production version `18a686af-c72b-4595-8e69-921c9d3aea60` was independently observed active at01:34 UTC; its exact source SHA remains unproven. The public PR124 bot receipt establishes a preview only. Do not describe2e25 as verified live source based on timing.
The source graph preservation test binds the recovery delta to the recorded
integrated PR124 source tree, including the main snapshot above; this is source preservation, not a live deployment attestation. Only the preservation and migration-inventory tests conflicted; both now
retain main's newer assertions and the recovery assertions.

The parent confirmed the old rollout task
`01a14b54-f25b-76b4-ab30-a053a628f0c9` archived at October18 00:52 UTC
and transferred CM rollout ownership. PR123 remains unmerged; deployment and
application migrations remain gated on compatible private beta packaging,
scoped migration safety and actual staging acceptance. Earlier CI verified
`e1a421fc8ba91adb72fa28547ca7bf3b5373dbdc`; integrating PR124
source and the provider logging fix below require fresh exact-head checks and review. Earlier39f CI does not attest the amended candidate.

On October18, the release owner installed two reviewed, reversible CM-only
operational triggers: `cm_release_grok_block_draft_insert` at01:16 UTC and
`cm_release_grok_hold_pause` at01:17 UTC. No application migration, Worker
deployment, customer send, schedule/queue change or delivery reset occurred.
The first blocks delayed draft creation; the second keeps an existing pause
against the old whole-row preference writer while preserving unrelated edits.
Both remain installed. Primary readback at01:20 UTC found zero drafts,
recipients, enabled-unpaused preferences and dispatching/unconfirmed outbox
rows, with the original paused preference timestamp retained. Integrity checks
passed, the36-row production ledger remained unchanged and a real recovery
bookmark followed the fenced read. Complete schema/column/FK metadata was
revalidated using SHA256, with only the two exact operational objects added.
This proves an operation-specific dispatch drain; audience-cache work may
finish and no generic zero-active-Worker claim is made.

The standalone reviewed verifier and31 synthetic tests are retained outside the
checkout in `/workspace/community-manager-evidence/release-tools`. The actual
receipts and metadata are in `/workspace/community-manager-evidence`. These
are operational evidence, not permission to apply a stale plan. Refresh them
before any later live apply. The unavailable old D1 request receipt is no longer
a generic blocker: the submitter is archived, ordinary REST SQL is bounded by
30 seconds, and later successful primary reads show exact expected legacy CM
schema/ledger with no partial rebuild. Do not infer that no request was ever
submitted or retry an uncertain write.

PR124 review P1 identified that the prior length-based redaction could retain
short lease codes in arbitrary upstream error messages. The combined candidate
now excludes upstream message text, provider code values and arbitrary key
names from transport logs. Logs retain only the local operation, local error
classification and numeric HTTP status. Synthetic regressions first failed on
the old code and pass on the fix, including short, spaced, Unicode and long
values and the origin/captcha classifications. No actual exposure has been
established. This is a source fix, not a deployed remediation receipt.

PR124 P2 remains open: never-leased priority encoded in newly generated entry
IDs does not reliably reorder preserved pool rows or overcome claim ordering
by `added_at`. Existing selection behavior is preserved here. Do not claim
that refreshed dispensers always serve never-leased inventory first; fixing
that needs an explicit persistent-priority/claim-order change and review.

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
Its revised copy step preserves all legacy rows, messages, timestamps, and
states. `pending`, `sent`, and `failed` stay those states, and `confirmation_id`
is null until a later send stores one. A repeat against an empty rebuilt table
is a no-op. A repeat after any recipient row exists aborts before the rebuild.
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
2. `0041_grok_broadcast_delivery_recovery.sql`
3. `0028_grok_broadcast_scale.sql`
4. `0029_grok_broadcast_mass_audience_cache.sql`

Production needs only `0041_grok_broadcast_delivery_recovery.sql` after its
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
An October17 metadata JOIN was denied with `SQLITE_AUTH` and stopped.
October18 documented individual PRAGMAs completed the full dependency inventory
for66 production and68 staging application tables, with no unknown CM
dependencies. Refresh that supported inventory before any later apply.

After apply, require exactly one original-name ledger entry, the confirmation
column, all five recipient states, the four-column pending index, no `_next`
residue, and preserved rows, aggregate totals and unrelated ledger/schema.
Staging acceptance must precede production apply and deployment. A shared
staging deployment also needs its own source/schema compatibility review:
staging lacks newer unrelated main migrations and still runs an older beta.

## Release gates and rollback

The actual `.github/workflows/deploy.yml` is manual source validation only.
A separate Cloudflare build trigger watches `main` and invokes
`wrangler deploy --env production`. Coordinate its release path before merging:
a merge must not bypass compatible private packaging or the staging gate. CI
success alone is not a runtime receipt. Retain exact-head checks and independent
review, then collect real migration, staging acceptance, production version and
acceptance receipts before claiming production success.

Native Wrangler remained unauthenticated on October18. Existing authorized
Cloudflare tooling supported the recorded metadata reads and single-statement
CM operational fence; this is not a native migration receipt. Do not create
credentials, export secrets, change access or insert ledger rows as a workaround.
An existing authorized operator session is required for native migration apply.
No application migration, staging/production release, broadcast, schedule change or customer send has been
performed by this task. The two CM-only operational triggers above are the sole live changes. Owner-only live-send acceptance additionally requires
verified standing recipient/content authorization; none was established here.

Roll back code only to a reviewed compatible version and retain the migrated
schema and delivery records. In particular, code that treats legacy uncertainty
as failed/pending is incompatible. Do not restore the shared database simply
to undo this feature: a restore could discard unrelated writes. Disaster
restore and legacy-row disposition require separate scope approval.

## Remaining release steps for the deployment owner

1. Ownership handoff is recorded above. Reconcile any later external work and
   compare the current remote main and PR #92 head
   against the two source SHAs above. Import the isolated candidate only after
   that comparison; rerun preservation and full checks if either source moved.
   Obtain independent review and CI for the exact resulting shared candidate.
2. Through an existing authorized operator session, refresh target-bound Worker
   version, ledger, schema/index/foreign-key/trigger and aggregate metadata.
   Do not retrieve secret binding values or export customer/session rows. Resolve
   the previously incomplete dependency inventory. If the fresh schema differs
   from the planner's target prerequisites, stop and review a new plan.
3. Recover and attest the retained private beta package for active version
   `693a4bda-d9be-457e-8f6b-448ca94c7ba0`. Complete retained source exists at
   remote `codex/community-executor-beta-off`, SHA `7bc7f0da73887a76b6a1a8b818db7421ed99d912`,
   but its exact active-package mapping and sealed config/assets receipt remain
   unavailable. A generic deploy removes `OwnerBetaContext` and
   `OwnerCommunityContext`; preserve those handlers, private UI, consent gates,
   service bindings and scheduling exclusions. Review the entire candidate's
   staging query paths:0030 reply columns and0038 token schema are needed beyond
   the four Grok files. Unrestricted Early Match/token and Extend Lease paths
   additionally need0039 and0037; frozen/scalable-off License Pass reads can defer
   0025,0026 and0040 only after current configuration/query review. Keep any unrelated schema rollout separate
   from the Grok-only migration directory. Use the separately reviewed minimal live metadata path; the full snapshot helper remains synthetic-only. Existing live metadata audits passed66 production and68 staging application tables, with no unknown CM dependencies.
4. For staging, establish a reviewed operation-specific no-Grok-code/empty-schema
   proof tied to the active package, or measured relevant producer drain. Never
   manufacture generic activity zeros or rely only on elapsed time. Capture the real D1
   recovery bookmark, and pin fresh evidence plus candidate/SQL hashes. Use
   a separately reviewed, exact-candidate metadata verifier and operation-specific
   drain receipt. The standalone release tools above supply that evidence mode;
   pin them to the final reviewed candidate before use. Do not feed minimal live
   metadata into the synthetic snapshot planner or fabricate row digests to
   satisfy it. Review a new directory containing only approved original-name SQL
   and its exact native list/apply commands through the existing operator lane;
   require fresh linked postflight. The four historical staging Grok migrations
   above apply only if fresh preflight still proves those prerequisites.
5. Release the pinned candidate to staging through the approved operator release
   path and collect actual version and acceptance receipts. The repository's
   `deploy.yml` only validates source. Use synthetic recipients for retry/crash
   acceptance; any real owner-only send requires existing verified authorization
   for that recipient and content.
6. After staging acceptance, revalidate the installed production fences and
   zero-target invariant, then repeat fresh preflight, drain, bookmark, scoped
   planning/apply and preservation postflight for production. Historically only
   the recovery SQL was missing; rely on the refreshed ledger. Release the same
   reviewed candidate, verify the active version and owner UI/read paths, and
   resume only the approved dispatch work after all gates pass. Keep legacy
   `unconfirmed` recipients with null confirmation quarantined; never preview,
   reset or redispatch them. Retain migration, version and acceptance receipts.

Rollback remains code-only to a reviewed schema-compatible version. Do not
restore the shared database, rewrite applied SQL, or reopen uncertain deliveries
to undo this release.

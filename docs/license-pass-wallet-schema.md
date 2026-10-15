# Wallet-scoped License Pass schema 0025

This is an offline-prepared application procedure. It does not deploy Workers or
change routes, queues, cron, beta network/consent, License Pass settings, tokens,
passes, licenses, or provider records. Do not apply it until a fresh, reviewed
source/package release and the action-time D1 permissions are available.

## Pinned migration and targets

`migrations/0025_wallet_scoped_license_pass_inventory.sql` is pinned to SHA-256
`e281fe10a9b79d53309f2a08682155e89530d06a34686688ce8b86ae9cde753a`.
The migration is additive: it adds **20 columns** to the five existing License
Pass tables, two `STRICT` tables, twelve owner-binding triggers, and one index.
It performs no data backfill. The 20-column count is the exact count in the
reviewed SQL; earlier notes calling it 18 were a counting error.

The procedure pins both targets to the existing Cloudflare account
`02f254b7029867c10f7bd62a56ec8ecc` and the configured D1 resources:

| Target | Worker | D1 database | Configured database ID |
| --- | --- | --- | --- |
| Staging | `nodehub-staging` | `nodehub-staging` | `167f457a-fded-49a3-94ab-2d5b00b95869` |
| Production | `nodehub` | `nodehub-production` | `a271f28f-f14a-4ad4-996a-5da42b46418f` |

No D1 command is run by the offline plan. Check it with:

```sh
node scripts/license-pass-wallet-schema.mjs plan
```

The plan verifies the migration digest and shape and prints `remoteCommandsRun:
false`. The `apply` mode is separately gated and was not run for this preparation.

## Apply gates and sequence

When separately authorized, apply **staging first**, then production. Each apply
requires a clean, exact reviewed source commit/tree, a release receipt no older
than five minutes, and a distinct, independently reviewed freeze-verification
receipt. The release receipt binds the exact account, database, Worker,
source/tree, package manifest, active version at 100%, and digests for version
metadata, secret-binding names (names only), and the complete service-settings
snapshot. Secret values are never read. The separate freeze receipt must bind
the release-receipt digest and independently confirm issuance off,
`NODEHUB_LICENSE_PASS_WRITES_FROZEN=1`,
`freezeScope: "license-pass-only"`, and
`unrelatedWritesPreserved: true`. Its evidence fields also include the
independent review status and report digest, target/account/database/Worker,
reviewed source and tree, active version and traffic, package/version/config
digests, and `observedAt`. Both the release and freeze receipts must be no more
than five minutes old when apply starts, and both files and their SHA-256 values
must be explicitly confirmed at action time. A missing, changed, unreviewed, or
stale field stops before D1 access. The freeze receipt must also state
`workerDeploymentWindow: "no-worker-deployments-until-postflight"`. No Worker
deployment may occur from the freeze read through postflight receipt creation;
this procedure does not re-read Worker metadata after the D1 migration, so the
operator must enforce that deployment hold. If that hold cannot be guaranteed,
stop before applying. For production, the procedure additionally requires the
hash-pinned successful staging postflight receipt, verifies that it records the
same License-Pass-only freeze and no-deployment window, and separately reads
the staging D1 ledger to confirm 0025 is present. That receipt is the recorded
staging state; the procedure does not call a Worker deployment endpoint while
processing the production migration.

The procedure then obtains a Cloudflare recovery bookmark using the
independently verified freeze receipt's `observedAt` timestamp (not the
release receipt timestamp), and checks, before applying:

* The account, database name, database ID, and Worker all match the target pin.
* The 0025 SQL digest is exact and 0025 is not already in the target ledger.
* No open pass, queued job, reserved reservation, reserved pool row, reserved
  allocation, or ambiguous allocation exists. The reserved pool check is
  independent of the reservation count because the pool schema has no
  reservation foreign key; it also blocks an orphan `state='reserved'` row
  left if a process stopped between the pool claim and reservation write.
  Closed/paused passes and issued history are allowed and retained.
* `PRAGMA quick_check` returns `ok`, and `PRAGMA foreign_key_check` is empty.
* It captures the complete prior migration ledger and counts plus a SHA-256
  digest of every pre-existing row in all five pass tables. Row contents,
  encrypted codes, token hashes, and settings values are never logged.
* It stages an exclusive, mode-0600 preflight/recovery receipt outside the
  repository before applying anything.

The generated Wrangler config contains only the pinned account and one D1
binding. Its temporary migration directory contains exactly
`0025_wallet_scoped_license_pass_inventory.sql`; it never points at the
repository's full migration directory. Wrangler therefore cannot apply unrelated
pending migrations in the same command. The command does not edit the D1 ledger
manually.

After the single isolated migration, the script requires all of the following
before writing the postflight receipt:

* Every old ledger row is byte-equivalent after canonicalization, with exactly
  one new ledger row for 0025 and no other ledger additions or edits.
* The only new named schema objects are the 12 expected triggers, two expected
  tables, and one expected index. Existing schema objects remain; only the
  pinned 20 columns may be appended to the five pass tables.
* All previous pass-table row counts and old-column digests match exactly.
* SQLite quick-check and foreign-key check pass, and the unresolved-work counts
  remain zero.
* The postflight receipt carries the no-Worker-deployment window requirement;
  it is an operator-enforced release hold, not a readback from Cloudflare.

Both receipts are exclusive-create files outside the repository. Receipt paths
are canonicalized through their nearest existing parent before use, so a
symlinked external-looking parent that resolves into the checkout is rejected.
If the process
fails after the migration command, keep the Worker License Pass freeze in place,
retain the preflight receipt and bookmark, and reconcile the D1 ledger/schema
read-only before deciding whether a recovery is needed. There is no down
migration. Recovery is additive: keep 0025 and all lease history, keep the
License Pass-only write freeze, and roll back only to a reviewed compatible
Worker version if needed. Never drop 0025 or delete old rows to simulate rollback.

`LICENSE_PASS_WALLET_SCHEMA_APPLY_APPROVED=1` is required at action time along
with exact target, account, reviewed HEAD/tree, absolute external release and
freeze receipt paths, repeated path confirmation, and repeated SHA-256
confirmation. Production additionally requires an absolute external staging
receipt path and SHA-256. This explicit gate is not enabled in the current
environment; neither migration nor Worker/Provider action is authorized here.

## Freeze scope and beta preservation

Source inspection of `server/bff.mjs` confirms
`NODEHUB_LICENSE_PASS_WRITES_FROZEN` is consumed by the License Pass store and
License Pass routes only. Those routes keep their reads available while
blocking License Pass writes; the setting is not a generic production write
switch. The existing freeze acceptance suite exercises the License Pass read
and mutation routes. The 0025 procedure does not set or change that Worker
variable itself.

The migration config contains no Worker variables, routes, services, assets,
queues, cron, tags, beta network policy, or consent settings. It cannot change
those settings. Beta network access and consent remain as read; do not alter
them to satisfy packaging.

## Current read boundary

The latest authorized Wrangler version/deployment metadata reads on
2026-10-15 (Production version view 00:22:58.728–00:22:59.460 UTC, Beta
deployment/version reads 00:23:16.194–00:23:17.654 UTC, identity metadata
00:24:11.499–00:24:13.453 UTC) confirmed the account and D1 binding IDs match
the configured targets above, so an account/database-ID mismatch is ruled out for those bound
resources. The account is
`02f254b7029867c10f7bd62a56ec8ecc`. Production is active at deployment
`4fc4c8eb-d97d-4ae9-84ab-d564838dd408`, version
`1f5eea28-7e75-4523-9c72-c4bd302284a0`, source `6285ba484d6b716e986da00e7474574dfb9b9f29`,
100% traffic, and 38 version bindings. Beta is active at deployment
`2f76c8ab-ccbc-45e1-836a-4b8218d3fb27`, version
`693a4bda-d9be-457e-8f6b-448ca94c7ba0`, source
`7bc7f0da73887a76b6a1a8b818db7421ed99d912`, 100% traffic, and 32 version
bindings. Both versions have License Pass issuing off; the production
License-Pass write freeze is **off**, while the beta freeze is **on**. The
source constant `LICENSE_PASS_WRITE_APPROVED` is false. Beta's current network
mode is `public`, and the old beta IP allowlist binding is absent. These are
version-level readbacks only; no setting was changed.

Wrangler did not return an authenticated principal identifier. Its identity
output says user details are unavailable without separate User Details Read;
the JSON identity response has account, auth type, logged-in state, and
permissions, but no user/principal identifier. The visible scope metadata lists
`account:read`, `workers_scripts:write`, and `queues:write`; it lists no D1
permission and warns that D1 Write is missing. No token material was read.
Since account and D1 binding IDs match, the earlier 7403 error is consistent
with missing D1 authorization, though the scope output does not separately
name D1 Read. Do not retry D1. The minimum read permission needed to resolve
the ledger/schema state is account-scoped **D1 Read** on this account; D1
Edit/Write is not needed for this offline preparation. A future application
would require a separately authorized D1 Edit/Write action. This metadata
readback does not establish a named individual principal; only the Cloudflare
account and its visible scopes are established.

Version-level binding metadata is not a complete service-level snapshot. The
release-package helper still pins older versions/configuration: its Production
baseline is source `7048cff…` / version `17d2d5d8…`, and its Beta baseline is
source `e437ddee…` / version `854e4d5e…`. These do not match the active versions
above. Routes, tags, cron, queue consumers, workers.dev/preview settings, and
the complete service-settings digest have not been freshly captured here. Do
not seal a paired release package or apply 0025 until a fresh authorized
service-level snapshot and the independent, current freeze receipt are
available. In particular, production's current License-Pass write freeze is
off, so production is not presently migration-ready.

## Offline tests and release blockers

`scripts/license-pass-wallet-schema.test.mjs` exercises the real migration on a
local SQLite fixture with pre-existing assigned and ambiguous history, verifies
the old-column digests/counts and exact schema delta, rejects unresolved work,
checks single-row ledger advancement, and proves an unrelated pending migration
is not copied into the isolated directory. No live D1 action is part of those
tests.

The paired-release package helper still has historical source/version/config
pins. It must not seal or publish from those pins until fresh, complete
production and beta version **and service-level** settings receipts replace the
historical baselines. Version reads alone do not expose routes, tags, cron,
queue consumers, workers.dev, or preview settings. A D1 read denial is not
evidence that the migration is absent or applied.

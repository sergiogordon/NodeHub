# NodeHub License Pass wallet schema: 0025 and 0026

**Status:** Offline-prepared, source-only migration procedures. This document and the two runners do not apply D1 migrations, read live D1, deploy Workers, change settings, or call License Pass providers. Each remote action needs its own fresh receipts and action-time authorization. A reviewed merge does not authorize migration, deployment, or issuance.

The product target remains a long-term wallet dispenser: at most 1,000 currently eligible licenses from the owner’s connected wallet; refill from fresh eligible inventory; no lifetime issuance counter or automatic pass expiry; wallet-sourced split defaults; optional groups limited to that same owner; strict tenant and wallet isolation. Source approval, scalable mode, and issuing remain gated separately.

## Pinned migrations and targets

Migration 0025, migrations/0025_wallet_scoped_license_pass_inventory.sql, is pinned to SHA-256 e281fe10a9b79d53309f2a08682155e89530d06a34686688ce8b86ae9cde753a. It adds 20 columns to the five License Pass tables, two STRICT tables, twelve owner-binding triggers, and one index. It performs no data backfill.

Migration 0026, migrations/0026_license_pass_reservation_license_lookup.sql, is pinned to SHA-256 9498674f0da47a518ada10360ab0607ee3edcb5c9f5fad3939bafd697471bbce. It adds only the license_pass_reservations_license index on (tenant_id, license_id, reservation_id). The reviewed runtime uses INDEXED BY for this index and refuses the indexed query if the index is absent.

The runners pin account 02f254b7029867c10f7bd62a56ec8ecc and these D1 targets:

| Target | Worker | Database | Database ID |
| --- | --- | --- | --- |
| Staging | nodehub-staging | nodehub-staging | 167f457a-fded-49a3-94ab-2d5b00b95869 |
| Production | nodehub | nodehub-production | a271f28f-f14a-4ad4-996a-5da42b46418f |

The 0025 preflight compares the full ordered ledger against the checked-in migration filenames before 0025. The source has two distinct 0011 SQL files, so there are 25 pre-0025 filenames even though the last numeric prefix is 0024. The exact filename list and ordered D1 ledger are authoritative; do not infer the row count from numeric prefixes or accept a missing ledger row.

## Offline checks

Run both plan commands and both SQLite-only test suites from the reviewed, clean source tree:

```sh
node scripts/license-pass-wallet-schema.mjs plan
node scripts/license-pass-schema-0026.mjs plan
node --test scripts/license-pass-wallet-schema.test.mjs
node --test scripts/license-pass-schema-0026.test.mjs
```

The plan commands pin the migration SQL and targets and report that no remote command or Worker/provider write ran. The tests use local SQLite fixtures only. They cover data/history preservation, exact schema/index and ledger deltas, receipt validation, zero unresolved work, target mismatch, unrelated schema changes, and cross-step ledger/snapshot disagreement.

## Action gates

Do not dispatch the License Pass schema workflow or call either runner in apply mode until all external gates are verified and the action is separately authorized.

Each individual apply requires a clean checkout at the exact reviewed HEAD and tree, target/account/database/Worker agreement, a release receipt and a distinct independently reviewed License-Pass-only freeze receipt no older than five minutes, explicit external paths and SHA-256 confirmations, and a recovery bookmark. Receipts contain version and service-setting digests, binding names only, traffic/version facts, source/tree pins, issuance-off state, and freeze scope. Secret values and License Pass row contents are not included. The freeze must state that no Worker deployment will occur through postflight; hold that window until the postflight receipt is written.

Each target must be freshly verified as issuing off and License-Pass-only frozen, with a complete service baseline that preserves all unrelated routes, variables, secrets, services, bindings, assets, queues, cron, network/consent settings, and traffic. Production’s last known freeze was off; obtain fresh evidence before any apply. Do not change a general write switch to satisfy this requirement.

The 0025 apply gate requires the exact pre-0025 ledger, no open passes, queued jobs, reserved reservations, reserved pool rows, reserved allocations, or ambiguous allocations; valid SQLite quick-check and foreign-key check; and count plus digest snapshots of all five pass tables. The 0026 apply gate additionally requires 0025 at the ledger tail, the exact 0025 schema and objects, absence of the index, the same zero-work and integrity gates, and pass-table snapshots. Each isolated Wrangler migration directory contains only its one pinned SQL file. Postflight permits only the expected migration/index/schema delta and requires unchanged prior ledger/history, pass-table rows, work state, and integrity.

## Required apply order

The runners enforce this order because the Production 0025 step must verify that Staging is still exactly at the 0025 boundary:

1. Apply 0025 to Staging and retain its hash-pinned postflight receipt.
2. Apply 0025 to Production. Supply the Staging 0025 receipt; the runner rereads the full ordered Staging D1 ledger and requires it to match the receipt exactly, with 0026 absent. Do not advance Staging to 0026 yet.
3. Apply 0026 to Staging and retain its hash-pinned postflight receipt. Keep the Staging freeze and no-deployment window active through postflight.
4. Apply 0026 to Production. Supply both Staging receipts. The runner requires the full ordered 0026 ledger to extend the full 0025 ledger by exactly one final row, matching receipt identity, freeze state, work counts, and pass-table counts/digests. It also rereads the current Staging ledger, schema, and exact index before Production preflight.

Each apply has a fresh release and freeze receipt. Keep each environment’s License Pass-only freeze and deployment hold in place through all of its required postflights. If any migration, digest, ledger, schema, count, row hash, or integrity result differs, stop. Preserve preflight receipts and recovery bookmarks; there is no down migration. Do not drop migrations, edit D1 ledger rows manually, delete history, or blindly retry a command whose outcome is uncertain.

The index-dependent Worker must not receive traffic on an environment until that environment has passing 0025 and 0026 postflight receipts. A schema merge alone does not deploy a Worker or enable issuance.

## Current release gates

The read-only Cloudflare D1 ledger read returned error 7403. The configured Cloudflare account and D1 binding IDs match the pins above, but the exact token principal and live staging/Production ledgers are unidentified. Treat migration presence as unknown. Do not retry through alternate paths, create a credential, or request a new grant.

The GitHub audit found main unprotected with no required checks, and the license-pass-schema environment does not exist. The workflow references that environment and is restricted to main, but the environment reviewer and branch restriction are not configured. Verified repository-level Action secret names are CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, and OPENCODE_GO_API_KEY; values were not read. The first two are used by three manual schema workflows: license-pass-schema, luna-schema, and messaging-schema. Do not remove repository-level copies until all three jobs are verified to use protected environment-scoped copies. No settings or secrets were changed.

The existing Cloudflare operator should provide only the metadata for the already-existing token stored as CLOUDFLARE_API_TOKEN: token display name/ID, associated principal, account, scopes, expiry, and status; attest that CLOUDFLARE_ACCOUNT_ID matches. Do not provide the token value. The operator must separately approve the required account-scoped D1 Read action and later any D1 Edit action for migration. No alternate access path or new grant is proposed.

Fresh, complete Staging and Production service baselines, current active-version/traffic receipts, action-time License-Pass-only freeze receipts, and the general provider-write gate disposition are still required. Main’s general LICENSE_PASS_WRITE_APPROVED gate remains false; the one-license pilot exception does not authorize scalable, non-expiring issuance. Keep scalable mode and issuing off until a separately reviewed general provider-write approval and exact runtime checks are in place. Do not toggle UNETWORK_LIVE_MUTATIONS solely for License Pass.

Last known runtime evidence had Beta issuing off and frozen, and Production issuing off but not frozen; refresh both. The production service baseline and freeze receipt are absent or stale. CCV replay has already succeeded; do not repeat owner tests, create leases, or send emails to validate this release. Use synthetic provider transports and local SQLite/D1-shim tests for acceptance.

## After both schema postflights

Treat Worker deployment and provider activation as separate authorized changes. Deploy only the exact reviewed runtime after both environments have passing schema receipts, keeping scalable mode and issuing off during deploy and non-writing acceptance. Verify the active source/tree/version, traffic, complete service graph, bindings, and unchanged unrelated settings. Only after that should a separate action-time decision enable the general License Pass provider-write gate and runtime flags; confirm the shared live-mutation gate is already authorized, then remove only the License-Pass-only freeze. Do not use a pilot lifetime cap or expiry as a substitute for the requested long-term product.

If a provider CREATE was dispatched and its result is ambiguous, keep that allocation quarantined for owner-only authoritative read-only reconciliation. If eligibility or terms drift is detected before CREATE is dispatched, release the reservation safely and do not mark it ambiguous; the regression is covered by the reviewed activation tests.

## Source-only workflow behavior

The License Pass schema workflow is workflow_dispatch-only, checks out main, and is a separate action gate. The current deploy.yml is Beta source validation, also workflow_dispatch-only; merging this PR does not deploy a Worker. Do not manually dispatch either workflow until the security environment, credentials, current service baseline, D1 authorization, freeze receipts, and action approval are verified.

Migration source, runner tests, and this procedure do not read secret values or live pass rows. No remote D1 command, Worker deployment, setting change, provider request, owner test, lease creation, or email is part of this source PR.

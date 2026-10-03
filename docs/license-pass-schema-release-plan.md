# Migration 0016 release plan for parent review

This is a proposed release procedure, not authorization to execute it. PR39,
remote schema changes, deployment and real issuance remain held until the parent
reviews the plan. The nightly-work approval does not waive these gates.

## Exact change and existing data impact

Review `migrations/0016_license_pass_definitions.sql`, SHA-256
`fbbed7ac8e824d022ce013e2a22b37dc9b117e1d36e9c50e4a8795a08fbc4e5e`.
Its changes are:

| Object | Change | Existing data |
| --- | --- | --- |
| `license_pass_definitions` | New strict per-pass table and unique widget/token indexes | Copies every legacy config with its original identity, hash, text, timestamps and numeric terms. Imports are closed, legacy-marked, revision1, policy2, cap0, empty origins and no expiry. |
| `license_pass_pool` | Nullable `widget_id` column and pass/state ordering index | Backfills membership from the legacy account config. Keeps the existing account/license uniqueness and all allocation locks. |
| `license_pass_reservations` | Nullable validated `terms_json` snapshot and lifetime-budget index | Copies legacy numeric terms for matched reservations. Retains reservation identity, state, timestamps and encrypted `lease_code` bytes. |
| Configs, jobs, allocations, support0017/0018 | No deletion, replacement or key rotation | Original rows and the single-pass rollback projection remain. No history is refunded or reassigned. |

Invalid legacy numeric terms or token/config conflicts must be investigated;
do not clamp values, delete history or blindly retry the DDL. The migration is
one tracked application, not an idempotent script.

## Compatibility and maintenance window

Current-main reads tolerate the added table/columns. The new D1 adapter queries
the new schema; deploying it first is unacceptable. Main push deploys staging,
then production, and that workflow does not apply migrations.

There is also a write-compatibility interval: the old app can still update its
legacy config after it has been copied. **Require a separately approved,
verified freeze of License Pass configuration/pool writes** from immediately
before each database import until the new app is confirmed deployed there.
Use a scoped existing platform maintenance control or another reviewed means
of preventing those writes; this branch does not install such a control.
Issuance being off does not freeze local owner configuration. Compare the
legacy data again before deployment; intervening writes block release and
require reviewed reconciliation. Never rerun the import to overwrite changes.
Keep ordinary Settings, Luna, sessions and messages available.

## Ordered schema lane

1. Pin the final PR39 SHA, verify official review has no unresolved findings,
   require exact-head Verify success, and recheck main for drift. Review this
   SQL and maintenance control separately before any remote mutation.
2. Identify the actual databases from `wrangler.jsonc`:
   staging `nodehub-staging` / `167f457a-fded-49a3-94ab-2d5b00b95869`;
   production `nodehub-production` / `a271f28f-f14a-4ad4-996a-5da42b46418f`.
   Inspect their migration ledgers and schema. Current-main prerequisites,
   including0015/0017/0018, must be present. The pending list must contain
   **only** `0016_license_pass_definitions.sql`; any difference stops this lane.
3. Confirm a restorable backup and record a pre-change recovery bookmark for
   each environment. Verify the actual D1 backend and retention; do not assume
   the account has a paid-plan retention window. Protected exports/digests, if
   used, stay owner-private and outside Git, PR comments and screenshots.
4. Freeze staging pass writes, run `license-pass-schema-preflight.sql`, capture
   baseline row/state counts and private canonical digests of original pass
   rows, encrypted codes and support records. Require no unexplained orphans,
   invalid terms, integrity failures or unresolved active provider work.
5. After explicit schema authorization, apply0016 to staging through tracked
   migrations, run `license-pass-schema-postflight.sql`, and compare preserved
   baseline fields/digests byte-for-byte. Confirm support0017/0018 and their
   records remain intact. Validate current-main reads still work with the added
   schema. Keep pass writes frozen and issuance off.
6. Only after the staging schema receipt passes, repeat backup, freeze,
   preflight, apply and postflight on production. Require both exact schema
   receipts before authorizing a PR39 merge. No new code is deployed here.
7. A separately authorized merge uses the normal deployment workflow, with
   exact deployed revision receipts for staging and production. Keep the
   configuration freeze until each deployment and preservation check passes.
   Do not manually deploy around the workflow.

The commands below are for the authorized operator to review. None has been
run remotely by this task. The apply command applies every pending migration,
which is why verifying the one-item pending list is mandatory.

```sh
npx wrangler d1 migrations list nodehub-staging --remote --env staging
npx wrangler d1 time-travel info nodehub-staging --env staging --json
npx wrangler d1 execute nodehub-staging --remote --env staging --file docs/license-pass-schema-preflight.sql
# ONLY after the staging schema approval and verified write freeze:
npx wrangler d1 migrations apply nodehub-staging --remote --env staging
npx wrangler d1 execute nodehub-staging --remote --env staging --file docs/license-pass-schema-postflight.sql
```

The production lane uses the same commands with `nodehub-production` and
`--env production`, after the staging receipt has passed. D1 tracks migration
names in its migration table; use database names to avoid an ambiguous binding.
[Cloudflare migration documentation](https://developers.cloudflare.com/d1/reference/migrations/).
Time Travel information is read-only; restoring a database overwrites it and is
not this plan's routine rollback.
[Cloudflare recovery documentation](https://developers.cloudflare.com/d1/reference/time-travel/).

## Staging code acceptance and release evidence

After the normal staging deployment, separately authorize authenticated local
configuration acceptance with a known owner. Confirm imported passes are paused,
cap0 and originless; existing history decrypts under the unchanged key; lists
are tenant-scoped; two pass definitions retain independent pools, terms, domains
and caps across reload; stale edits and interrupted/repeated create/save actions
recover by refresh; the Licenses handoff survives asynchronous load and pool
addition clears its selection. Confirm cross-tenant/token attempts fail and
public issuance remains503 with no admissions/provider writes.

Restore any deliberately changed staging configuration through reviewed owner
actions. Do not delete issued/uncertain history. Review staging acceptance
before allowing production release to be claimed successful. The automatic
workflow's generic sign-in smoke is not this pass-specific acceptance.
If authenticated pass acceptance must gate promotion itself, separately review
that deployment control before merge; the current workflow does not provide it.

Local evidence already passes full verify,130 focused memory/D1 tests, migration
replay before/after support0017, four browser widths, controlled lost responses
and the asynchronous handoff regression. It is not a remote schema or live
acceptance receipt. Required remote receipts identify environment/database,
backup/bookmark, SQL hash, ledger, before/after preservation results, deployed
SHA, acceptance results and the removed maintenance control.

## Recovery and rollback

On an apply error, stop and inspect the actual schema/ledger. Wrangler rolls
back the failed migration while retaining earlier successful ones; verify that
result instead of assuming it. Never edit the ledger to pretend a failed or
partially observed application succeeded. Keep the old app and pass write freeze
while the parent reviews recovery.

After a successful schema application, retain the additive schema. A code
rollback uses the approved deployment rollback lane with issuance off and
**pass configuration writes still blocked**. The old app can read the retained
single-pass projection but cannot represent new passes or later V2 settings;
it must not mutate that frozen projection or issue against a multi-pass pool.
No drop-column/table down migration, key rotation, claim reset, budget refund,
automatic provider retry or database restore over newer history is authorized.
A whole-database restore would also affect sessions, Settings and support data
and therefore needs separate incident approval and a proven reconciliation plan.

## Credentials and provider actions

This schema/code release requires existing authorized Cloudflare/D1 access and
the existing `DB` binding and `NODEHUB_STORAGE_KEY`. It creates no new credential
and rotates none. No provider write, wallet signature, customer token/pool setup,
paid billing, digest activation or new model credential is required by0016.
Authenticated staging acceptance needs a separately authorized existing owner
session; it configures only local pass records and must not issue a lease.

Keep `LICENSE_PASS_WRITE_APPROVED=false`, leave
`NODEHUB_LICENSE_PASS_ISSUING` absent, and preserve current-main's approved
Settings/alias switches. Later issuance requires a separate provider-contract,
pilot, customer-pool/terms and owner-session lifetime/recovery review. Nightly
digest investigation and the reward review gate remain held.

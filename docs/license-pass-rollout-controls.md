# Bounded License Pass activation bundle

This draft prepares a consequential maintenance release for parent approval.
Nothing in this task merges main, dispatches a schema workflow, applies remote
SQL, deploys, or issues a license. Source-controlled issuance remains false.
The proposed first merge enables `NODEHUB_LICENSE_PASS_WRITES_FROZEN=1` in
staging and production. It preserves pass reads/history and ordinary Settings,
Luna, messages and sessions, while refusing pass configuration/pool operations,
activation/reconciliation and both anonymous reservation/issuance write paths.
Existing requests must drain; the freeze cannot retroactively cancel a request
that already passed its gate in an old isolate.

## Reviewable sequence

1. Approve this exact reviewed freeze/schema-preparation PR head after Code
   Review and exact-head Verify success. Its main merge follows the existing
   staging→signed acceptance→production deployment workflow. The staging gate
   verifies both pass reads and all five write routes, twice each; any failure
   blocks production. No owner pool, provider lease, real license, payment or
   additional credentials are required. Confirm both deployed revision receipts
   and the production freeze responses before starting the drain window.
2. Pin the actual deployed main SHA in the separate `License Pass schema`
   workflow. Run `operation=inspect` for each target using the existing bounded
   Cloudflare credentials in Actions. This is read-only. Review prerequisite
   ledger entries, pass row counts, schema state and integrity. A pending
   `0019_messaging_outbox.sql` or `0020_trial_plans.sql` is reported and excluded.
   The reviewed preparation SQL lives outside the normal migrations directory, so
   it cannot make the PC writer’s outbox-only workflow discover a pending 0016.
   Those migrations belong to separate reviews; never run a bulk apply command.
3. Capture a privately reviewed Time Travel bookmark for the exact target at
   the recorded verified-freeze timestamp. Confirm its backend/retention and
   recovery use before approving apply. Wait at least ten minutes after that
   timestamp; no local sleeping or remote operation is part of this task.
4. Approve `operation=apply`, staging only, for the pinned main SHA, exact SQL
   below, recorded freeze time and target recovery bookmark. The script rechecks
   the live freeze, matches the bookmark to that target/time using read-only
   Time Travel, stops on invalid legacy records/orphans/schema collisions or
   queued/reserved/ambiguous provider work, and applies only the selected file.
   It then checks the tracked ledger, imported rows, exact table/index DDL,
   foreign keys/integrity and byte-preserving digests of all old pass columns.
   Ciphertext, identities, tokens and raw rows remain in memory and never enter
   the public receipt. Oversized or failed reads stop before apply.
5. After the staging schema receipt and current-main compatibility checks pass,
   approve the same bounded production apply with its own receipt/bookmark.
   Production requires a verified staging import and active staging freeze.
6. Approve the reviewed PR39 final head only after both schema receipts pass.
   Reconcile current main first, retain the freeze in both environments, and
   require exact-head CI plus staging acceptance before production. PR39 remains
   the only feature merge path. The preparatory schema file is byte-identical
   to PR39's reviewed file; it is not a second feature implementation.
7. Prepare a separate reviewed unfreeze/configuration acceptance release after
   PR39 is deployed and preservation checks pass. PR39 implements the synthetic-tested `runPassConfigurationAcceptance` gate
   (`ACCEPT_LICENSE_PASS_CONFIG=1`). Its staging run uses a
   freshly provisioned empty wallet to create/edit/pause cap-zero, pool-empty
   passes and test stale revisions/repeated readback. No actual customer pool
   or provider lease is needed. Keep issuance false throughout. The freeze
   acceptance environment flag must be replaced with that pass-specific gate
   in the same unfreeze change; simply deleting the gate is not acceptable.

Exact reviewed SQL:
`docs/release-migrations/0016_license_pass_definitions.sql` (the byte-identical
PR39 `migrations/0016_license_pass_definitions.sql`), SHA-256
`fbbed7ac8e824d022ce013e2a22b37dc9b117e1d36e9c50e4a8795a08fbc4e5e`.
Wrangler uses a temporary configuration bound to the exact staging or
production database ID and a migration directory containing only that file.
The normal `d1_migrations` ledger is retained. This uses Cloudflare's documented
[`migrations_dir` customization](https://developers.cloudflare.com/d1/reference/migrations/).
No manual ledger insertion, down migration, destructive restore or bulk apply
is implemented. A repeated apply sees the existing tracked import and performs
read-only verification; it never reruns the import.

## Rollback and remaining activation prerequisites

Leave the additive schema and original records in place. A code rollback must
retain the pass freeze because legacy configuration writes would diverge from
the imported definitions. Never restore the whole shared database merely to
roll back pass code: that would also discard intervening Luna/message/session
writes. A disaster restore requires separate approval of the scope and loss
window. Failed migration/postflight/preservation checks stop deployment and
require review; the script does not overwrite, delete, refund or repair history.

Issuance needs separate bounded approval and a witnessed provider contract for
create/settings/readback and interrupted recovery, approved owner/pool/terms,
idempotency semantics and a synthetic or expressly authorized provider pilot.
The source transport/recovery contract is tested locally; those tests are not
live acceptance. No authenticated provider sample/session exists in this cloud
environment yet. Existing owner reward reads cannot certify historical ULO
credits, closed-month owner-only USD revenue, or bridge-canonical node counts.

Trial migration `0020_trial_plans.sql` is a separate unapplied foundation. Its
production admission, AI budget values, billing/provider semantics, price and
consent configuration remain off and separately reviewed. Billing tests are
synthetic only; no Stripe customer, product, invoice, payment, secret or automatic
charge is created. Missing bridge canonicalization, owner-month accounting and
provider finality must remain unknown instead of granting free or paid access.
The nightly digest investigation/activation hold remains intact.

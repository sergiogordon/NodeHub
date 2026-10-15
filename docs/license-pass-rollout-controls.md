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
   Review and exact-head Verify success. The repository's `deploy.yml` workflow
   is manual source validation only; merging or pushing to main does not trigger
   or prove a deployment. Staging acceptance and production deployment are
   separate operational steps and require their own verified receipts. The staging gate
   verifies both pass reads and all five write routes, twice each; any failure
   blocks production. No owner pool, provider lease, real license, payment or
   additional credentials are required. Confirm both deployed revision receipts
   and the production freeze responses before starting the drain window.
2. Follow [local scoped 0016 application](license-pass-local-schema.md) from the existing authorized beta egress. The GitHub workflow is inspect-only; no hosted runner can satisfy beta's exact-IP gate. Pin each target's full reviewed source SHA, retain frozen Worker/Node artifacts and real recovery bookmarks, and observe the ten-minute drain.
3. Inspect the real ledgers. Preserve production canonical entries through 0024 and beta private additions 0025–0027 and 0029–0034; neither 0028 migration is established in retained live-ledger evidence. Refresh the actual inventory before apply. Never run a bulk migration command.

The current source also contains the shared runtime migrations
`0025_wallet_scoped_license_pass_inventory.sql`,
`0026_license_pass_reservation_license_lookup.sql`,
`0026_ulo_reply_automation.sql`, `0027_grok_broadcast_automation.sql`,
`0028_grok_broadcast_delivery_recovery.sql`, and
`0028_grok_broadcast_scale.sql`. The two 0028 files have distinct ledger names;
their repository filename order does not establish their live ledger order or
whether either has been applied. The scoped License Pass procedure
below still imports only `0016_license_pass_definitions.sql`; its migration
inventory reports these runtime files as unrelated pending work and must not
apply them as part of the 0016 step. Coordinate the 0025/0026 License Pass
schema changes with the runtime release owner, refresh each real target ledger,
and apply any missing runtime migrations in filename order in a separate
reviewed migration step after the database owner verifies the live ledger and
ordered migration plan. In particular, apply 0027 before publishing code that
reads its broadcast preference columns, and verify/apply each required 0028
migration before publishing code that depends on its schema. The repository
evidence does not establish whether any of these files have been applied to a
live database or the authoritative order for the two 0028 migrations.
4. Apply only pinned 0016 to beta locally. Keep its exclusive success receipt and printed digest. All old pass columns and existing ledger rows must be preserved; failed postflight or already-applied retries cannot mint a replacement success receipt.
5. Apply production locally with its own frozen version/bookmark/artifact and the exact beta receipt path, digest and beta source hash. The script rereads beta schema/import/integrity/freeze and validates its recorded frozen Worker metadata. Separate source hashes preserve both deployed code graphs.
6. Approve the reviewed PR39 final head only after both schema receipts pass.
   Reconcile current main first, retain the freeze in both environments, and
   require exact-head CI plus separately run staging acceptance before
   production. This is an operational release sequence; merge/push does not
   trigger deployment. PR39 remains the only feature merge path. The preparatory schema file is byte-identical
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
is implemented. Inspection can read the tracked import; an already-applied `apply` is refused.
Only a completed original successful apply receipt can authorize the next stage.

## Rollback and remaining activation prerequisites

Leave the additive schema and original records in place. Level-1 rollback targets only the validated frozen Worker version, whose code
and binding snapshot retain the freeze. Level-2 Node rollback uses only the
retained artifact’s `scripts/start-frozen-node-rollback.mjs` launcher, which
forces the freeze before importing production startup. The previous generic
“activate the older version” procedure is superseded for this migration because
legacy configuration writes would diverge from the imported definitions. Never restore the whole shared database merely to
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

Trial admission, AI budget values, billing/provider semantics, price and consent
configuration remain off and separately reviewed. Billing tests are synthetic
only; no Stripe customer, product, invoice, payment, secret or automatic charge
is created. Missing bridge canonicalization, owner-month accounting and provider
finality must remain unknown instead of granting free or paid access. The nightly
digest investigation/activation hold remains intact.

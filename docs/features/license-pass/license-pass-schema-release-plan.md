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

## Concrete release controls and approval sequence

Draft [PR55](https://github.com/sergiogordon/unetwork-uno-dashboard/pull/55)
implements the scoped pass write freeze, signed staging gate and exact-file
schema runner described in [the activation bundle](license-pass-rollout-controls.md).
Its preparation SQL asset is outside the normal migration directory, preserving
the PC writer's outbox-only workflow. This branch contains the same controls as
an explicit dependency; PR39 remains the only multipass feature merge path.

The ordered parent approvals are: reviewed PR55 maintenance merge and verified
staging/production freeze; read-only exact-main schema inspection and recovery
receipts; ten-minute drain; exact0016 staging apply/postflight; separately approved
production apply/postflight; reviewed final PR39 merge while still frozen; then
a separate reviewed unfreeze release with cap-zero empty-pool staging acceptance.
Keep source-controlled issuance false throughout. Do not deploy PR39 before both
schema receipts. Ordinary Settings, Luna, sessions and messages remain available.

The selected schema lane cannot bulk-apply outbox0019 or trial0020. Never rename
an applied outbox migration. The un-applied trial foundation uses0020 after
reconciliation with current main. No remote SQL, workflow dispatch, deployment,
main merge, credential change, payment or real issuance has occurred here.

Rollback retains the additive schema and the pass freeze. A legacy-code rollback
must not resume legacy config writes. Do not restore the shared database without
separate approval of the effects on intervening Luna/messages/session writes.
The activation bundle records the exact preservation checks and recovery limits.

The current executable schema procedure is [local scoped 0016 application](license-pass-local-schema.md). It supersedes GitHub apply-run instructions: hosted Actions are inspect-only, while beta and production apply from existing authorized beta egress with exclusive digest-bound local receipts.

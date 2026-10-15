# License Pass schema application procedure

This procedure applies the additive wallet inventory schema migrations in a controlled, receipt-backed sequence. It is an operator procedure; the reviewed source alone does not authorize a live migration, deployment, provider action, or issuance.

## Scope and safeguards

- Apply migration 0025 before migration 0026, first in Staging and then in Production for each migration.
- Use the exact reviewed repository revision and the repository's checked migration runners. Do not edit an applied migration or substitute ad hoc SQL.
- Obtain action-time authorization and the minimum database read and edit access required for the intended target.
- Immediately before each target operation, record a fresh service baseline and a License Pass scoped freeze receipt. Record the active version, traffic and service settings needed to detect drift. Compare unrelated settings and preserve them unchanged.
- Keep the License Pass freeze and deployment window in place through successful postflight. A failed or uncertain operation is a stop condition; preserve the receipts and reconcile state before any further action.
- Keep credentials, raw runner output, and receipt files in the approved private operator environment, outside the repository. Do not paste them into the pull request.

## Offline checks

From the reviewed revision, run:

```sh
node scripts/license-pass-wallet-schema.mjs plan
node scripts/license-pass-schema-0026.mjs plan
```

These plan operations are offline checks. Keep their raw output private because it includes target metadata; record only the reviewed migration, expected schema change, and the plan's no-remote-command/no-provider-write result in the operator record. A plan is not authorization to apply.

## Required apply order

1. **Staging 0025:** Use the 0025 runner's apply operation with the approved target and action receipts. Verify its preflight and postflight, including the complete ordered migration ledger, unchanged work counts, preserved pass-table counts and digests, intended schema delta, and database integrity. Retain the Staging 0025 postflight receipt.
2. **Production 0025:** Apply only after Staging 0025 has passed. Supply the Staging 0025 receipt. The runner rereads the complete ordered Staging ledger and requires an exact match, then verifies Production's predecessor ledger before applying 0025. Retain the Production 0025 postflight receipt. Do not advance Staging to 0026 until Production 0025 has passed.
3. **Staging 0026:** Apply only after Production 0025 has passed. Keep the Staging 0025 postflight receipt in the private change record; the 0026 runner verifies that the live Staging ledger contains 0025 and has no 0026 entry. Verify the 0026 preflight and postflight, including that the intended index was absent before apply, appears afterward, the ordered ledger advances by exactly the expected final migration, work counts and pass-table digests remain unchanged, and integrity checks pass. Retain the Staging 0026 postflight receipt.
4. **Production 0026:** Apply only after Staging 0026 has passed. Supply the Staging 0025, Production 0025, and Staging 0026 postflight receipts. The runner validates the receipt identities and ordered ledger progression and checks that Production's ledger matches its 0025 receipt before applying 0026. Verify the same postflight invariants as Staging and retain the Production 0026 postflight receipt.

Use the runner's apply operation only in the approved private operator session with the required target selection, authorization, freeze evidence, and receipt files loaded securely. Keep the exact receipt set and their integrity checks in the private change record.

## Stop and recovery conditions

Stop without retrying if a receipt is missing, stale, mismatched, or unverifiable; the baseline or freeze scope has drifted; the migration ledger is unexpected; the index already exists before the expected migration; any work count, pass-table digest, schema object, or integrity check changes unexpectedly; or the apply result is uncertain. Keep the freeze in place and use the recorded preflight/postflight evidence to reconcile the actual database state. Never assume that a timed-out apply did not happen.

Do not modify an applied migration or issue compensating SQL as an improvised rollback. Any recovery or rollback requires its own reviewed plan and action-time authorization.

## After schema postflights

Retain all four postflight receipts, including Production 0025, with the private operator record. Compare the final service baseline with the initial baseline and preserve every unrelated setting and control. Schema completion does not authorize deployment, provider writes, or License Pass issuance. Obtain a separate reviewed release decision, including a recorded disposition for the general provider-write gate, before any such action. Keep issuance disabled until its own release authorization is satisfied.

## Source-only boundary

The plan operations do not access live resources. The apply operations perform the reviewed database migration and its read-only preflight/postflight checks; they do not deploy a Worker or write to a provider. This procedure changes no credentials or service security settings.

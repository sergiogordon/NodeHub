# Beta-only 0035 release gate

Apply the additive continuation column **before promoting the combined beta Worker** because the deployed code caches schema capability. Use the retained clean reviewed beta checkout and existing authorized Cloudflare access. This lane supports only `nodehub-staging`, D1 `167f457a-fded-49a3-94ab-2d5b00b95869`. It cannot target production or apply 0016. The migration directory contains only `0035_message_scan_continuation.sql`, SHA256 `b0d6e26c0bd8548c1f2a45d2e19ab34d47d882e6f0f9f72dbc7dd374c662fb1c`.

Inspect the actual ledger, schema, integrity and paused testing state:

```sh
MESSAGE_SCAN_SCHEMA_TARGET=beta MESSAGE_SCAN_SCHEMA_OPERATION=inspect \
node scripts/message-scan-schema.mjs
```

Confirm beta testing is paused and no scan is running. Keep it paused through completion, with no concurrent manual scan/testing changes. Record the real UTC pause-verification time, retain a beta D1 Time Travel bookmark for that timestamp, and allow ten minutes for previously started requests to drain. Apply within 24 hours. An enabled testing row is refused even if expired; a later testing-state update restarts the required pause verification. Missing testing rows mean default pause; missing schema or read errors stop the lane.

Set the variables below from actual reviewed source and observed proof, then run locally:

```sh
MESSAGE_SCAN_SCHEMA_TARGET=beta MESSAGE_SCAN_SCHEMA_OPERATION=apply \
MESSAGE_SCAN_REVIEWED_HEAD="$BETA_SHA" \
MESSAGE_SCAN_PAUSED_VERIFIED_AT="$BETA_PAUSED_VERIFIED_AT" \
MESSAGE_SCAN_RECOVERY_BOOKMARK="$BETA_RECOVERY_BOOKMARK" \
MESSAGE_SCAN_RECEIPT_OUTPUT="$NEW_ABSOLUTE_BETA_0035_RECEIPT_PATH" \
node scripts/message-scan-schema.mjs
```

The source must be the exact reviewed full SHA with a clean worktree. Output must be a new absolute file path in an existing writable directory. The script checks the target/time recovery bookmark, exact pre-schema and pinned SQL; retains the complete existing migration ledger and all old columns/rows from `message_scan_runs`, `message_scan_items`, and `owner_beta_testing`; applies only 0035; verifies the exact added nullable TEXT column and 1–128 character constraint, null initial cursors, unchanged prior columns/rows/ledger and continued pause/integrity. It writes an exclusive 0600 success receipt only after those checks, and prints its digest without printing message bodies, identities or raw rows.

Already-applied `apply` is refused. Use inspect and the original success receipt; do not synthesize a replacement or rerun blindly after postflight failure. Keep the additive column for application rollback. After successful 0035 verification, promote the combined beta frozen Worker and continue the separate scoped 0016 procedure. Keep beta testing paused and License Pass issuance off throughout. No production migration, sends, paid-model calls or credential/configuration changes are part of this script.

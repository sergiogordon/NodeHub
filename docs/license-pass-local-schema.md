# Scoped 0016 application from the authorized release host

The GitHub schema workflow is **inspect-only**. The coordinated release uses the existing authorized Mac and Cloudflare keyring. Run the existing scoped schema script locally from the authorized release host using existing approved Cloudflare credentials. The combined beta release uses the already-approved public network policy; preserve its application authorization and preview restrictions. No new runner or credential route is needed. This procedure succeeds only after both reviewed frozen Worker candidates are actually deployed and their metadata verified.

Use separate clean retained source checkouts for beta and production. Use their exact full source hashes, not current main. Build and retain the freeze-aware Node rollback bundle in each checkout using `node scripts/build-frozen-node-rollback.mjs` after its production asset build. Read the resulting `.wrangler/rollback/receipt.json`; retain that archive and its SHA256. Keep issuance disabled. Use absolute paths for new receipt files; the script refuses existing outputs and writes the receipt exclusively only after every apply/postflight check succeeds.

From each target checkout, inspect its current ledger and schema:

```sh
PASS_SCHEMA_TARGET=staging PASS_SCHEMA_OPERATION=inspect node scripts/license-pass-schema.mjs
```

Use `production` for production inspection. This reads the real ledgers, including beta private migrations; it never invents or normalizes them. Only the pinned 0016 SQL enters the temporary migration directory. No bulk migration command is permitted.

After verifying both deployed freeze responses and all owner write routes, record the actual UTC verification time separately for each target. Obtain the target-specific D1 Time Travel bookmark for that timestamp using an authorized read-only command. Wait at least ten minutes from that verified time, and apply within 24 hours. Set the variables below to those real retained values; never synthesize a timestamp, bookmark, version, hash or success receipt.

Run from the **beta** checkout at `$BETA_SHA`:

```sh
PASS_SCHEMA_TARGET=staging PASS_SCHEMA_OPERATION=apply \
PASS_SCHEMA_REVIEWED_HEAD="$BETA_SHA" \
PASS_SCHEMA_FREEZE_VERIFIED_AT="$BETA_FREEZE_VERIFIED_AT" \
PASS_SCHEMA_RECOVERY_BOOKMARK="$BETA_RECOVERY_BOOKMARK" \
PASS_SCHEMA_ROLLBACK_VERSION="$FROZEN_BETA_VERSION" \
PASS_SCHEMA_NODE_ROLLBACK_SHA256="$BETA_NODE_ROLLBACK_SHA256" \
PASS_SCHEMA_RECEIPT_OUTPUT="$BETA_SCHEMA_RECEIPT" \
node scripts/license-pass-schema.mjs
```

Retain the exclusive beta receipt file and the printed `receiptSha256` as `$BETA_SCHEMA_RECEIPT_SHA256`. A failed apply/postflight does not produce a success receipt; an already-applied retry is refused. Stop and reconcile using the original evidence instead of constructing a replacement success receipt.

Run from the **production** checkout at `$PRODUCTION_SHA` only after beta success:

```sh
PASS_SCHEMA_TARGET=production PASS_SCHEMA_OPERATION=apply \
PASS_SCHEMA_REVIEWED_HEAD="$PRODUCTION_SHA" \
PASS_SCHEMA_FREEZE_VERIFIED_AT="$PRODUCTION_FREEZE_VERIFIED_AT" \
PASS_SCHEMA_RECOVERY_BOOKMARK="$PRODUCTION_RECOVERY_BOOKMARK" \
PASS_SCHEMA_ROLLBACK_VERSION="$FROZEN_PRODUCTION_VERSION" \
PASS_SCHEMA_NODE_ROLLBACK_SHA256="$PRODUCTION_NODE_ROLLBACK_SHA256" \
PASS_SCHEMA_STAGING_REVIEWED_HEAD="$BETA_SHA" \
PASS_SCHEMA_STAGING_RECEIPT_PATH="$BETA_SCHEMA_RECEIPT" \
PASS_SCHEMA_STAGING_RECEIPT_SHA256="$BETA_SCHEMA_RECEIPT_SHA256" \
PASS_SCHEMA_RECEIPT_OUTPUT="$PRODUCTION_SCHEMA_RECEIPT" \
node scripts/license-pass-schema.mjs
```

Production validates the exact local beta receipt digest, source, database, migration hash, frozen version and both preservation flags. It then rereads beta schema/imports/integrity and live freeze, and verifies the recorded beta Worker version's source annotation, freeze flag and D1 binding. Both targets verify their own recovery bookmark and frozen version, refuse outstanding work, preserve all old pass columns and every existing migration-ledger row, and add only 0016. The receipt hash detects alteration; it does not replace the authorized operator's trusted local evidence provenance. Existing read-only GitHub receipt helpers remain historical utilities; this release does not require a GitHub apply run or GitHub token.

If any check fails, retain the freeze, database and all evidence. Do not rerun blindly, erase history, restore the shared database or unfreeze issuance. Keep the additive schema for application rollback. This schema step does not enable CCV or replace Udash.

# License Pass paired release

Production and beta are separate source graphs. Production starts at `7048cffdab0c1ae08c7b7451e515d0e32ceb0354`; beta starts at `e437ddee16a57fd82ccfd39a93556b1f1aef9aa0`. Keep each candidate as a clean retained descendant with its own commit/tree. The separate draft repair branch is outside this release. The ordinary staging-to-production workflow is replaced with credential-free manual verification because `nodehub-staging` currently serves beta.

This release ships **issuance disabled and writes frozen**. It does not apply migrations, authorize pilot issuance, change provider credentials, grant consent, or replace Udash. The 0016 procedure and receipt remain in `docs/features/license-pass/license-pass-schema-release-plan.md`; never run the entire migrations directory against either live database.

## Produce immutable packages offline

Finish aggregate tests, independent review and required browser checks on both exact candidates, then commit them. Dependencies must already be installed. Set paths to the production and beta candidates, retained baseline evidence directory and a new package output directory outside both worktrees. The pinned baseline JSON hashes are checked before any build.

```sh
node scripts/license-pass-release-package.mjs seal "$PRODUCTION_SOURCE" "$BETA_SOURCE" "$BASELINE_DIRECTORY" "$PAIR_OUTPUT"
```

The baseline directory is the retained `context72-release` directory containing `{production,beta}-activation.json` and `post-{production,beta}-metadata.json`. These files are inputs, not new authority to deploy. The command prints the manifest SHA256; retain it with the test/review matrix and both source hashes. Each environment is independently built and bundled with its deployed private Worker entrypoint. It copies no credentials: existing secret values remain in Cloudflare. The package contains only baseline binding metadata, including secret **names**, configuration, code and assets.

```sh
node scripts/license-pass-release-package.mjs verify "$PAIR_OUTPUT" "$PAIR_DIGEST"
```

`production/deploy.json` preserves production private RPC services, its canonical DB and beta-proof DB, cron, queue and 72-hour flag. `beta/deploy.json` preserves beta service connections, consent graph, approved public-network admission, isolated DB, absent cron/consumers and disabled public preview. Both add `NODEHUB_LICENSE_PASS_ISSUING=0` and `NODEHUB_LICENSE_PASS_WRITES_FROZEN=1`. Configuration uses paths relative to each environment's package. Do not use checked-in `wrangler.jsonc` for live publication.

## Action-time release gate

Immediately before any upload, use authorized read-only Cloudflare tooling to read both active deployment records and full metadata for each active version. Save **fresh** receipts outside the package with this shape:

```json
{
  "observedAt": "actual UTC time of the completed API reads",
  "activeVersion": "version ID from deployment response",
  "allTrafficOnVersion": true,
  "version": { "id": "full unmodified version metadata follows" }
}
```

Set `allTrafficOnVersion` to true only when the actual deployment has exactly one version at 100%. Never manufacture or refresh receipt timestamps from old evidence. No secret values belong in these receipts. The gate compares complete version metadata to the pinned deployed baseline and rejects receipts older than five minutes. A changed version/config requires reconciliation and new reviewed baseline pins, not overriding the check.

```sh
node scripts/license-pass-release-package.mjs preflight "$PAIR_OUTPUT" "$PAIR_DIGEST" "$FRESH_PRODUCTION_RECEIPT" "$FRESH_BETA_RECEIPT"
```

Also read current routes, cron/queue settings and workers.dev/preview settings and compare them with each sealed `deploy.json`: these control-plane settings are not all represented in version metadata. Confirm existing secret binding names, current databases, no in-flight License Pass writes, the intended freeze rollout phase and the separate 0016 receipt. Existing beta consent/testing records remain unchanged. A missing read, differing metadata, missing schema receipt for the migration phase, failed test/review or changed source is a release blocker.

## Explicit publication sequence after gates pass

Use the installed locked Wrangler and its existing approved credentials. First upload beta from its sealed configuration; this does not change traffic:

```sh
wrangler versions upload --config "$PAIR_OUTPUT/beta/deploy.json" --no-bundle --strict --message "$BETA_SHA"
```

Read the uploaded version metadata. Verify all existing beta secret **names**, exact bindings, flag values, handlers and bundle identity against the sealed artifact. Deploy only that returned version ID at 100%, then perform read-only beta security/smoke and freeze acceptance. Do not reuse an old returned ID.

```sh
wrangler versions deploy "$UPLOADED_BETA_VERSION@100" --config "$PAIR_OUTPUT/beta/deploy.json" --yes
```

Before production upload, re-read production baseline version/config and verify the just-deployed beta matches its upload receipt; the original pair preflight is intentionally no longer valid after beta changes. Re-verify package digest. Upload production, compare returned metadata and private named RPC handlers with the sealed expected graph, then deploy its returned version at 100% and run read-only production smoke/freeze acceptance. Use the same two commands above with the production configuration and exact returned production ID. Never upload beta code to production or production code to beta. No generic `wrangler deploy --env staging` is part of this release.

Keep the Worker message equal to its exact source SHA for the schema rollback receipt verifier; retain the pair digest separately.

Record both upload/deployment IDs, source/tree/digest, live metadata, freeze proofs and schema receipts. Rollback must retain the freeze, compatible 0016 schema and original encryption secret; do not blindly restore an old Worker that resumes legacy writes. Any pilot activation is a separate configuration/code release after approved inventory, asymmetric terms verification, bounded provider issuance and device claim, and CCV database concurrency acceptance.

The current executable schema procedure is [local scoped 0016 application](license-pass-local-schema.md). It supersedes GitHub apply-run instructions: hosted Actions are inspect-only, while beta and production apply from existing authorized beta egress with exclusive digest-bound local receipts.

## Combined Messages beta amendment

The Messages owner confirmed beta-only scope. The combined beta source contains the exact changes from2911b29, ece46fc and3b4fa52; production retains its deployed feature graph and receives no Messages feature promotion. The sealed beta configuration sets NODEHUB_BETA_NETWORK_ACCESS=public and omits NODEHUB_BETA_ALLOWED_IPS, while retaining sign-in, tenant/owner/consent/budget/sending gates and disabled workers.dev. The separate owner already removed the scoped WAF IP clause; re-read that rule and confirm Worker-subrequest and retired-staging blocks remain. This supersedes older exact-IP descriptions; no new network-policy change is requested.

Before combined beta traffic promotion, apply only the reviewed0035_message_scan_continuation.sql to the beta database from an isolated migration directory, retaining pre/post schema, full migration ledger, row counts/content digest and a recovery bookmark. Check next_cursor is the only added column, the SQL hash matches the exact reviewed source, old rows/ledger entries are preserved and new cursor values are null. Do not run the full migration directory or apply0035 to production. This additive column is compatible with the old beta code. If beta0035 is already applied, verify its exact schema and receipt instead of reapplying it. Then deploy the combined frozen beta/production pair, verify freeze and apply scoped0016 using the existing local receipt procedure. Keep beta workflow paused and do no paid model tests or message sends.

Existing sealed pre-composition packages are historical artifacts and must not be uploaded over this combined release. Reseal under new output paths after final tests/review and exact remote source publication. Live License Pass issuance remains off until the real pilot recipient/device and inventory are known.

Use `scripts/message-scan-schema.mjs` from the combined beta checkout for the isolated0035 lane; its exact inputs and receipt procedure are in that checkout’s `docs/message-scan-schema.md`. Do not substitute a broad Wrangler migration command.

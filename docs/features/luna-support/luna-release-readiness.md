# Luna release readiness — October 5, 2026

The isolated combined PR60/PR61 candidate now includes additive migrations
0020–0024 and the real Community Manager knowledge binding. Its current local
security/compatibility evidence is in the [combined review](../../security/luna-community-security-review.md).
The historical PR60-only sequence below still explains its original release
gates; use the combined inventory for the combined candidate. No remote release
or feature activation is authorized by either document.

Draft PR: https://github.com/sergiogordon/unetwork-uno-dashboard/pull/60. No production migration, deployment, runtime feature activation, credential creation or paid inference has been performed by this coding task.

The subsequent dedicated Google OCR implementation has separate provider consent and caps; see [Google OCR setup and approval package](../../operations/google-vision-ocr-setup.md). It does not transfer the CCV OpenAI allowance. The release migration list now includes 0022 in addition to 0020/0021. Earlier OpenAI cost examples below describe that original provider path, not Google pricing.

## Local recovery evidence

`server/luna-release-recovery.test.mjs` uses a file-backed SQLite database with the committed migrations. It snapshots the pre-0020 schema, applies all new migrations (0020/0021/0022), writes encrypted synthetic tenant knowledge, snapshots again, corrupts the live record, restores the second snapshot and verifies decryption. A wrong key fails closed. Restoring the first snapshot retains the existing account and removes the new schemas. This verifies local backup mechanics; it does not prove Cloudflare remote restore privileges, bookmarks or recovery time. Retain the existing encryption key with any recoverable database backup.

Existing guide suites cover restart durability, expired leases, cancellation, charged uncertain retries, retained publication evidence and physical expiry. Local workerd tests verify D1 integration, but do not establish production CPU capacity.

## Deployment and capacity gates

Configuration identifies staging Worker `nodehub-staging` / D1 `nodehub-staging` and production Worker `nodehub` / D1 `nodehub-production`. These are configuration evidence, not verified deployed state. `wrangler whoami` reports unauthenticated. Do not log in or provision resources as part of this change without authorization.

The existing deploy workflow promotes main through staging acceptance to production. Approval to merge therefore must account for production deployment, or the owner must separately authorize a staging-only release process. Preserve unrelated withdrawal work and account data.

The configuration records an earlier Free-plan subrequest limit. Current plan remains unverified. [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) list 10 ms CPU for Free invocations and 128 MiB memory. A local 80-page synthetic native PDF (183,237 bytes) metadata preflight measured approximately 95 ms process CPU, 50 ms wall time and 89 MiB RSS. This Node measurement is a proxy, not production workerd capacity evidence; it makes a Free-plan compatibility assumption unsafe. Bounded PDF parsing is synchronous in parts; an asynchronous timeout cannot preempt that work. Eighty-page and near-limit mixed guides require actual staging CPU/memory measurements and rejection/timeout verification before activation. No paid upgrade is authorized.

Before any migration: verify target account/database and deployed version, capture a protected export and current recovery bookmark, establish a write-freeze/recovery window, and test restore against an isolated authorized staging database. Apply only migrations 0020, 0021 and 0022 after reviewing the outstanding migration list. [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) is plan-dependent (seven days Free, thirty days Paid); restoring a whole database can discard unrelated transactions. Never restore production implicitly. [Worker rollback](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/) does not restore D1. A rollback to older static-CCV code is not a safe tenant-isolation fallback; disable Luna and review compatibility first.

## Tenant and provider approval gates

Follow [CCV private migration](ccv-private-knowledge-migration.md). A masked signed-in wallet and CCV-branded historical messages are insufficient to establish the persisted tenant ID and owner membership. No tenant mapping or seed has been invented. Reconcile the complete preserved archive with the owner before private publication. The owner resolved the $5 wording on October 5: a one-time Early Operator Bonus after at least 5 UP earned from that specific CCV-issued license, with screenshot review; other UNOs' licenses do not contribute. Actual account splits remain authoritative. Undated screenshot payout/geography claims remain unverified evidence.

Native text/PDF imports and local previews incur no inference charges. Visual extraction remains separately gated by image and guide approval flags and tenant consent. Combined cumulative import reservations are $5 per tenant ($4 guides plus $1 quick imports), separate from the existing reply budget; uncertain dispatched attempts consume reservations.

The owner approved that $5 cumulative, non-refilling allowance for CCV only on October 5 after provider/data disclosure. No allowance for another UNO, production deployment or feature activation follows from this approval. Verified CCV mapping and the private consent/audit record remain required before activation.

### Conservative monthly cost examples

The implemented Responses request uses `gpt-6-luna`, default service tier, low reasoning, no tools, at most 128,000 input tokens, and at most 2,200 output tokens for quick imports or 8,000 for a two-page guide batch. Using the higher $0.125/M cache-write input rate and $0.50/M output rate gives $0.0171 per quick import and $0.020 per guide batch. These are conservative token-ceiling estimates at current rates, not measured bills or guaranteed future prices. Reasoning output is included in the output-token ceiling. Failures/retries can add attempts.

| Monthly uploads, all requiring visual extraction       | Conservative provider estimate, 3 / 4 files | Application reservations, 3 / 4 files |
| ------------------------------------------------------ | ------------------------------------------- | ------------------------------------- |
| Screenshots (one call each)                            | $0.0513 / $0.0684                           | $0.30 / $0.40                         |
| Five-page scanned PDFs via guides (three batches each) | $0.18 / $0.24                               | $0.90 / $1.20                         |
| Twenty-page scanned PDFs via guides (ten batches each) | $0.60 / $0.80                               | $3.00 / $4.00                         |

Use the guide flow for these scanned PDFs; the quick PDF flow has separate size/output constraints. Text and PDFs fully extracted locally have $0 inference cost. Actual provider bills depend on consumed tokens and should usually be lower than these ceiling estimates, but no live inference was run. Reservations are deliberately larger than estimated bills and are not refunded/replenished automatically: four fully scanned twenty-page guides exhaust the $4 guide allocation, even if the provider bill is about $0.80. The separate $1 quick-import allocation remains. This is a total allowance, not a monthly subscription or recurring $5 budget. Reply costs and hosting are excluded.

[Official model pricing](https://developers.openai.com/api/docs/models/gpt-6-luna) checked October 5 lists $0.10/M input, $0.125/M cache-write and $0.50/M output tokens. At the 128,000-input / 8,000-output batch ceiling, the conservative cache-write calculation is $0.020, below the $0.10 reservation. Regional or alternate-tier premiums and future changes require renewed verification; this is not permission to spend.

[OpenAI data controls](https://developers.openai.com/api/docs/guides/your-data) state API data is not used for training by default. `store:false` disables stored response application state, but does not promise zero retention: default abuse-monitoring logs may persist thirty days, newer-model prompt caches may persist up to twenty-four hours, and flagged image/file content may be retained for safety review. Account retention/residency controls have not been verified. Obtain explicit approval of these privacy terms, tenant limits and the existing provider before activating visual extraction. Do not create new credentials or persistent grants.

## Consequential approval package

Remaining approvals must identify the exact staging/production target, migration list, protected backup/bookmark, recovery/write-freeze plan, release commit and promotion behavior. Visual activation additionally needs verified capacity, provider privacy/consent terms and per-tenant spending limits. CCV activation needs verified owner/tenant mapping and reviewed private publication. No current chat memory is synchronized into knowledge. Keep the PR draft until these gates are resolved.

## October 6 continuation

The saved coding workspace was refreshed to PR60 `b631316aa70187089b3b54a246b533f360d1d8fa` against main `072d17efa426de2de72962aceab39f2e162be71c`. `wrangler whoami` was rechecked and is unauthenticated; no remote plan, target, backup, bookmark or account mapping has been verified in this execution environment. No migration, deploy, paid OCR call or IAM change was attempted.

Run `node scripts/luna-release-inventory.mjs` to check complete archive preservation and print the exact reviewed migration list. With an authorized remote inventory saved as a JSON array of `{ "name": "migration.sql" }`, pass its file path to check pending migrations. It rejects unknown/duplicate migrations, missing pre-0020 baseline and out-of-order 0020/21/22 application. It has no apply or deployment path and never treats local inventory as remote readiness.

Configured targets to verify against the signed-in Cloudflare account:

| Environment | Worker / origin | D1 ID |
| --- | --- | --- |
| Staging | nodehub-staging / staging.unetworknodes.io | 167f457a-fded-49a3-94ab-2d5b00b95869 |
| Production | nodehub / manage.unetworknodes.io | a271f28f-f14a-4ad4-996a-5da42b46418f |

For each target, record the deployed version, account/plan, pending migrations, protected export location, current Time Travel bookmark, retained encryption-key custodian, restore authority and write-freeze window before applying 0020/21/22. No backup location or bookmark is yet available. Isolated staging restore must establish actual recovery time. Keep Google disabled through restores; an older ledger requires reconciliation of every later reservation before activation.

The expanded real-workerd/D1 guide test passes an 80-page native guide and a 20-page mixed guide through extraction, complete page review, publication and encrypted persistence. This establishes functional coverage, not hosted CPU/memory capacity. The recovery test additionally retains a dispatched, uncertain Google attempt as charged after a post-migration snapshot restore and rejects replay. Pre-0020 restoration removes the OCR ledger as well as knowledge/guide schemas.

The CCV reconciliation packet covers the complete preserved archive with explicit pending owner decisions. The separate Google action package is in the setup document. An independent review of the final release SHA remains required before merge; local validation cannot substitute for that review, hosted capacity, authenticated mapping or reviewed publication. Main merge still promotes through staging to production, and no merge or Actions rerun is authorized by these local results.

Validation completed October 7: `NODE_USE_ENV_PROXY=1 npm run verify` passed all gates (1,372 application tests, 131 script/contract tests, zero platform skips in this Linux environment), including the upstream bundle audit and public canary. `npm run cf:dry-run` passed with Wrangler config/log paths redirected to `/tmp`; no deploy occurred. The previous publication race test assumed the first request won; it now retries the actual successful CAS request and verifies the losing request still conflicts. The upstream portal added four U-Grid call names; they are recorded as disabled, source-only, write-unknown inventory without adapters or access activation. No withdrawal implementation was changed.

## October 7 approved text-first rollout

The owner approved keeping PDF/image/OCR disabled for the initial release. Both Cloudflare environments now set `SUPPORT_KNOWLEDGE_TEXT_ONLY=1`; Cloudflare also defaults to text-only when the variable is absent. Quick binary imports, guide binary uploads and processing of previously queued binary jobs fail before decoding/parsing or provider dispatch. Google initialization is skipped. Complete text/Markdown guides remain available (240,000 characters); the UI offers only these supported formats. This initial release needs no Google key, paid OCR call, Workers upgrade or hosted PDF benchmark. Any later binary activation requires its own capacity and provider gates.

The parent's authenticated browser inspection on October 7 observed the configured account on Workers Free, both Workers still at main `072d17e`, and both configured D1 databases with 39 tables. Seven-day Time Travel bookmarks were recorded privately. These observations supersede the earlier unverified-plan statement; they do not constitute a protected export, restore rehearsal or migration inventory. The coding Wrangler session remains unauthenticated. Full version IDs, bookmarks, signed-in account evidence and candidate CCV account/organization IDs remain in the private operator record rather than this public document. Authoritative SELECT-only migration/schema/owner-membership checks remain pending; the observed owner UI is not a verified persisted membership mapping.

Google Vision API and a dedicated keyless service account were observed enabled in the existing project, with a custom role containing only `serviceusage.services.use`. No credential or OCR call was made. See the Google setup document. Keep OCR disabled for this release.

Text-first validation: 1,373 application tests and 131 script/contract tests passed with zero skips; lint, build, D1/workerd, recovery, security/client audits and upstream bundle inventory passed. The final repeated full verification reached the public canary and encountered `UPSTREAM_TIMEOUT`; the immediate separately repeated public read-only canary passed both routes (HTTP 200, valid schemas). A prior full text-first verification passed. Browser checks exercised real UI/BFF text drafting and complete >31 KB Markdown upload at 375/768/1280/1440 widths without overflow or JavaScript errors. An independent review found no findings and passed 13 focused tests. No remote release was performed.

Release sequence: verify both databases' schema and migration lists and the production owner membership; retain protected exports/current bookmarks and encryption-key custody; establish an authorized write-freeze and isolated recovery rehearsal; apply reviewed 0020/21/22 to staging; deploy the exact text-first commit through a separately authorized staging process; verify complete private CCV source review/publication, tenant isolation and text-guide restart/recovery; then approve the exact production migration and promotion. The existing main workflow automatically promotes production, while Actions quota remains blocked: do not merge prematurely or bypass protections. CCV Luna remains disabled during its cutover until mapping and complete reviewed private publication are verified. Existing owner clarification and spending allowances do not need repeated approval.

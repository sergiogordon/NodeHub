# Luna release readiness — October 5, 2026

Draft PR: https://github.com/sergiogordon/unetwork-uno-dashboard/pull/60. No production migration, deployment, feature activation, credential grant or paid inference has been performed.

## Local recovery evidence

`server/luna-release-recovery.test.mjs` uses a file-backed SQLite database with the committed migrations. It snapshots the pre-0020 schema, applies 0020/0021, writes encrypted synthetic tenant knowledge, snapshots again, corrupts the live record, restores the second snapshot and verifies decryption. A wrong key fails closed. Restoring the first snapshot retains the existing account and removes both new schemas. This verifies local backup mechanics; it does not prove Cloudflare remote restore privileges, bookmarks or recovery time. Retain the existing encryption key with any recoverable database backup.

Existing guide suites cover restart durability, expired leases, cancellation, charged uncertain retries, retained publication evidence and physical expiry. Local workerd tests verify D1 integration, but do not establish production CPU capacity.

## Deployment and capacity gates

Configuration identifies staging Worker `nodehub-staging` / D1 `nodehub-staging` and production Worker `nodehub` / D1 `nodehub-production`. These are configuration evidence, not verified deployed state. `wrangler whoami` reports unauthenticated. Do not log in or provision resources as part of this change without authorization.

The existing deploy workflow promotes main through staging acceptance to production. Approval to merge therefore must account for production deployment, or the owner must separately authorize a staging-only release process. Preserve unrelated withdrawal work and account data.

The configuration records an earlier Free-plan subrequest limit. Current plan remains unverified. [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) list 10 ms CPU for Free invocations and 128 MiB memory. A local 80-page synthetic native PDF (183,237 bytes) metadata preflight measured approximately 95 ms process CPU, 50 ms wall time and 89 MiB RSS. This Node measurement is a proxy, not production workerd capacity evidence; it makes a Free-plan compatibility assumption unsafe. Bounded PDF parsing is synchronous in parts; an asynchronous timeout cannot preempt that work. Eighty-page and near-limit mixed guides require actual staging CPU/memory measurements and rejection/timeout verification before activation. No paid upgrade is authorized.

Before any migration: verify target account/database and deployed version, capture a protected export and current recovery bookmark, establish a write-freeze/recovery window, and test restore against an isolated authorized staging database. Apply only migrations 0020 and 0021 after reviewing the outstanding migration list. [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) is plan-dependent (seven days Free, thirty days Paid); restoring a whole database can discard unrelated transactions. Never restore production implicitly. [Worker rollback](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/) does not restore D1. A rollback to older static-CCV code is not a safe tenant-isolation fallback; disable Luna and review compatibility first.

## Tenant and provider approval gates

Follow [CCV private migration](ccv-private-knowledge-migration.md). A masked signed-in wallet and CCV-branded historical messages are insufficient to establish the persisted tenant ID and owner membership. No tenant mapping or seed has been invented. Reconcile the complete preserved archive with the owner before private publication. In particular, the archived one-time $5 bonus and the user's stated $5 match must not be silently treated as identical terms. Actual account splits remain authoritative. Undated screenshot payout/geography claims remain unverified evidence.

Native text/PDF imports and local previews incur no inference charges. Visual extraction remains separately gated by image and guide approval flags and tenant consent. Combined cumulative import reservations are $5 per tenant ($4 guides plus $1 quick imports), separate from the existing reply budget; uncertain dispatched attempts consume reservations.

[Official model pricing](https://developers.openai.com/api/docs/models/gpt-6-luna) checked October 5 lists $0.10/M input, $0.125/M cache-write and $0.50/M output tokens. At the 128,000-input / 8,000-output batch ceiling, the conservative cache-write calculation is $0.020, below the $0.10 reservation. Regional or alternate-tier premiums and future changes require renewed verification; this is not permission to spend.

[OpenAI data controls](https://developers.openai.com/api/docs/guides/your-data) state API data is not used for training by default. `store:false` disables stored response application state, but does not promise zero retention: default abuse-monitoring logs may persist thirty days, newer-model prompt caches may persist up to twenty-four hours, and flagged image/file content may be retained for safety review. Account retention/residency controls have not been verified. Obtain explicit approval of these privacy terms, tenant limits and the existing provider before activating visual extraction. Do not create new credentials or persistent grants.

## Consequential approval package

Remaining approvals must identify the exact staging/production target, migration list, protected backup/bookmark, recovery/write-freeze plan, release commit and promotion behavior. Visual activation additionally needs verified capacity, provider privacy/consent terms and per-tenant spending limits. CCV activation needs verified owner/tenant mapping and reviewed private publication. No current chat memory is synchronized into knowledge. Keep the PR draft until these gates are resolved.

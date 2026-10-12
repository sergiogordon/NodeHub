# Private beta architecture and release gates

> **Current-scope override (2026-10-12):** the proposed beta configuration for
> the reviewed candidate is in
> [`beta-config-delta-2026-10-12.md`](beta-config-delta-2026-10-12.md). Older
> exact-IP, staging-retirement and workers.dev-off instructions in this document
> are historical and superseded where they conflict. No live change is authorized.

This is a sanitized repository runbook. Every angle-bracket value is a labeled
placeholder, not a valid deployment input. Exact network addresses, account and
resource identifiers, current/legacy version inventories, credentials and the
scoped approval worksheet belong only in the release owner's local operator record.
Never commit that record, environment files or generated deployment configurations.

## Isolation and defaults

Beta serves the application only on `<BETA_HOSTNAME>`. Every request, including
homepage, assets, health, widget and authentication, passes the exact-IP Worker
gate before runtime/storage initialization. Missing or malformed IP configuration
fails closed. Keep workers.dev and all preview aliases disabled,
`assets.run_worker_first: true`, private/no-store responses and noindex/nofollow.

Use isolated D1, encryption identity and queues. Audited reuse of an existing test
Worker/database/key/queues is supported; creating new objects is optional when
that audit passes. Confirm separation from production, absence of live credentials,
customer data and unresolved work before reuse. Freeze existing cron/consumers and
old ingress first, retain all data and pending messages, and never clear a database
just to make the audit pass. Do not copy production data, sessions, provider keys,
published knowledge or cumulative spending ledgers.

Beta provider transport permits only reviewed reads and wallet-session operations.
It blocks customer sends, payouts, settings writes, paid OCR/AI, payment-provider
calls, and redirects. Independent guards deny cron and queue execution; queued
messages remain retryable. Mutation, reviewed-message, account-settings-write,
self-service AI, public demo, license-issuing and community-background flags stay
 off. Local synthetic fixtures verify restricted features without real providers.

## Scoped security approval template

Reobserve the operator Mac's IPv4 and IPv6 immediately before action, and confirm
that the browser uses the same egress. Record these observations locally as
`<APPROVED_IPV4>/32` and `<APPROVED_IPV6>/128`. Do not use remote-executor IPs,
forwarded headers, a home /64, ISP ranges or an unconfirmed network family.
Dynamic/privacy addresses require a new observation and scoped approval when changed.

After the user approves the exact local worksheet, the proposed zone rule is:

```text
(http.host eq "<BETA_HOSTNAME>" and
 (not ip.src in {<APPROVED_IPV4>/32 <APPROVED_IPV6>/128}
  or cf.worker.upstream_zone ne ""))
or http.host eq "<RETIRED_TEST_HOSTNAME>"
```

This is a non-executable template until the placeholders have been replaced in the
local operator worksheet. Restrict the rule and cache bypass to those two hosts;
exclude `<PRODUCTION_HOSTNAME>` and unrelated hostnames. Inspect overlapping
cache/redirect/Worker/service-binding rules first. Block Worker subrequests using
Cloudflare's authoritative `cf.worker.upstream_zone`; the Worker exact-IP/CF-Worker
checks provide additional protection. Keep application auth, Origin/CSRF and tenant
checks. No service-token, CI-IP-range, tunnel or proxy-header exemption is included.

Disable workers.dev and every version/alias preview for both beta and retired test
Workers. Block/remove retired hostname routes, cron and consumers after reviewing
pending work, while retaining the database/queues/key for recovery. Source config
alone does not retire a deployed older version.

Enumerate live entrypoints in the private worksheet, including:

- `https://<BETA_HOSTNAME>`: permitted exact IP only, with application auth.
- `https://<RETIRED_TEST_HOSTNAME>`: denied to everyone.
- `https://<BETA_WORKER_NAME>.<WORKERS_SUBDOMAIN>.workers.dev`: disabled/denied.
- `https://<REUSABLE_TEST_WORKER_NAME>.<WORKERS_SUBDOMAIN>.workers.dev`: disabled/denied.
- `https://<LEGACY_VERSION_PREFIX>-<REUSABLE_TEST_WORKER_NAME>.<WORKERS_SUBDOMAIN>.workers.dev`.
- `https://<CURRENT_VERSION_PREFIX>-<SELECTED_BETA_WORKER_NAME>.<WORKERS_SUBDOMAIN>.workers.dev`.
- Every additional historical version and preview alias found at action time.

The acceptance script receives the beta Worker name, reusable test Worker name,
Workers subdomain, full legacy/current version IDs and their version prefixes,
plus the complete alternate-origin list from fresh authorized read-only evidence.
Version prefixes must come from the corresponding verified upload/version receipt
and match the beginning of that full version ID; the helper derives the two
version-preview origins from those verified fields. It also requires and derives
the beta and test Worker `workers.dev` origins, and checks that all required
origins appear in the supplied list. Every additional historical version or
preview alias must also appear; completeness of that extra inventory remains an
operator assertion. The helper rejects duplicate or unrelated origins. A disabled
origin may return HTTP 403, 404, 410, or 421, but an application signature or
redirect always fails denial verification, including when the status is 404.

## Resources and executable inputs

Set values only from the reviewed local worksheet. Variable names are interfaces;
placeholder values below must never be used literally:

| Input | Local operator value |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | `<APPROVED_ACCOUNT_ID>` |
| `NODEHUB_BETA_WORKER_NAME` | `<APPROVED_NONPRODUCTION_WORKER_NAME>` |
| `NODEHUB_BETA_QUEUE_NAME` | `<APPROVED_NONPRODUCTION_QUEUE_NAME>` |
| `NODEHUB_BETA_D1_ID` | `<APPROVED_ISOLATED_D1_ID>` |
| `NODEHUB_BETA_D1_NAME` | `<APPROVED_NONPRODUCTION_DATABASE_NAME>` |
| `NODEHUB_BETA_REUSABLE_TEST_WORKER_NAME` | `<APPROVED_REUSABLE_TEST_WORKER_NAME>` |
| `NODEHUB_BETA_ALLOWED_IPS` | JSON array of approved bare IP addresses, without CIDRs |
| `NODEHUB_BETA_ALLOWED_IPS_AUTHORIZED` | `true` only with current authorized IP evidence |
| `NODEHUB_WORKERS_SUBDOMAIN` | `<LIVE_ACCOUNT_WORKERS_SUBDOMAIN>` |
| `NODEHUB_BETA_LEGACY_VERSION_ID` | `<LIVE_LEGACY_VERSION_UUID>` |
| `NODEHUB_BETA_LEGACY_VERSION_PREFIX` | `<LEGACY_PREFIX_FROM_VERIFIED_RECEIPT>` |
| `NODEHUB_BETA_CURRENT_VERSION_ID` | `<VERIFIED_UPLOADED_VERSION_UUID>` |
| `NODEHUB_BETA_CURRENT_VERSION_PREFIX` | `<CURRENT_PREFIX_FROM_VERIFIED_RECEIPT>` |
| `NODEHUB_BETA_ALTERNATE_ORIGINS` | JSON array of all canonical live/legacy alternate origins |
| `NODEHUB_BETA_ALTERNATE_ORIGINS_COMPLETE` | `true` only after the full current/legacy origin inventory is reviewed |
| `NODEHUB_BETA_HTML_LINKED_ENTRY_ASSET_PATHS` | JSON array from the current beta root HTML, for outsider-denial mode |
| `NODEHUB_BETA_EXPECTED_SHA` | Exact reviewed 40-character beta release SHA, for allowed-egress mode |

The configuration generator allows only the configured nonproduction Worker/queue
shapes and rejects production/development D1 IDs. Verify actual resource ownership,
indexes and schema through **0025**. Acceptance tables remain empty until a user
chooses; never backfill prior sign-ins or upload flags as agreement.

## Immutable artifact and human acceptance

The artifact contains one built Worker/assets set and frozen deployment templates.
SHA256 covers every byte. Verification rejects changed/extra/missing files, symlinks,
wrong source SHA or digest. Beta and production use identical code/assets via strict,
unbundled upload; resource bindings and flags intentionally differ.

Use the locked `release-upload.mjs` helper: it verifies the manifest/config, calls
Wrangler **versions upload**, verifies required secret names and returns an
unpromoted exact UUID. Only a separately gated **versions deploy** operation changes
traffic. Plain deploy must not replace an existing application Worker. Do not pass
secret files, copy secrets into artifacts or keep unsafe beta variables during
production promotion. Inspect live bindings/runtime and abort on drift.

The [local Mac lane](local-beta-release.md) uses existing authorized tools and
credentials; no persistent runner, new token or plan upgrade is required. Actions
is optional future orchestration and remains disabled unless the actual repository
checks, environment protections and approved-egress runner are available. Exhausted
minutes never justify manufacturing status success or bypassing a required check.
GitHub's required-reviewer protection for private repositories needs Enterprise;
see [GitHub environment documentation](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments).

Before production, real beta security/smoke, wallet-session continuity and outside-IP
spoofed-header denial must pass. Sergio then personally accepts the exact source SHA
and manifest digest. Neither an agent review nor general release authorization is
that acceptance. In the local lane retain his actual task response in the operator
record. In the optional protected Actions lane require his recorded environment
approval comment `accept-beta <SOURCE_SHA> <MANIFEST_SHA256>`, with self-review
allowed for the sole tester. Do not fabricate history or submit it for him.

D1 migration is a separate reviewed action, tested in beta before production. Promote
only the accepted bytes, rerun synthetic regressions without rebuilding, verify all
original production secrets/flags/caps/resources, and finish with read-only smoke.
No customer send, private source upload or real-provider test is required here.

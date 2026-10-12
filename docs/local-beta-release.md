# Coordinated local beta release

> **Current-scope override (2026-10-12):** use
> [`beta-config-delta-2026-10-12.md`](beta-config-delta-2026-10-12.md) for this
> candidate. The exact-IP, new-WAF/cache-rule, workers.dev-off and staging-retirement
> instructions below are historical and superseded where they conflict. This task
> authorizes no live change; the public-ingress decision has already been approved.

The release owner can use the existing authenticated Mac and locked Wrangler
4.131.2. A persistent self-hosted runner, new deploy tokens, paid Actions minutes
or a GitHub plan upgrade are not prerequisites for this local lane. The checked-in
Actions lane remains disabled and fails closed unless its actual protections are
available. GitHub documents that required reviewers on private repositories need
Enterprise: https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments.

This is the explicitly authorized owner-operated release process. It does not
create successful CI statuses, change branch protections, fabricate an environment
approval, or invoke the Actions approval gate with manufactured history. Immediately
before any merge, re-read actual main, PR heads and applicable protections; obey any
required checks. The October 8 branch API reported `protected:false` and no required
status contexts. The ruleset endpoint returned a plan-upgrade limitation; the
administrative protection endpoint was inaccessible to the connector. Actions
verification failures remain unexecuted CI evidence, never passing checks.

## Exact local gates

1. Integrate reviewed changes in an isolated checkout. Verify remote commit/tree
   equality, the complete locked test/build/audit gates, synthetic workerd/D1 beta
   and acceptance tests, rendered Settings/privacy flows and independent review.
   Apply migrations only as a separately reviewed action. No real provider tests
   or copying production data/keys is needed.
2. Obtain Sergio's approval of the scoped security package below, after reobserving
   his Mac/browser IPv4 and IPv6. Provision and verify the isolated beta resources,
   entrypoint denial and cache rules. Keep production configuration and data intact.
3. Build the exact reviewed remote release SHA once. Bundle using the locked CLI
   production dry run into `.release/worker`, then `release-artifact.mjs seal`.
   Preserve that directory and its manifest digest; use it for both channels.
   Generate each configuration using `release-artifact.mjs config .release beta`
   or `production`, with `GITHUB_SHA` and `RELEASE_DIGEST` set to that exact pair.
4. Run `release-upload.mjs .release release-beta.json beta` on the authorized Mac.
   It verifies every byte and generated config, uploads using **versions upload**,
   checks retained secret names, and leaves traffic unchanged. Inspect version
   bindings/runtime/entrypoints, then deploy its exact returned UUID at 100% using
   `wrangler versions deploy <UUID>@100 --config release-beta.json --yes`.
   Routes/crons/consumers and preview settings are separately verified live;
   version promotion is not evidence those external settings changed.
5. Run the real beta alternate-host/security/smoke checks and wallet-signed session
   continuity checks from the allowed Mac. Obtain an independent outside-IP denial
   result for homepage, asset, health, session and widget paths with spoofed proxy
   headers. The outside probe needs no credential or permission to bypass the IP
   gate. Local synthetic negatives supplement but do not replace that deployed
   proof. Preserve the exact SHA/digest, version and result logs.
6. Present the beta to Sergio. Stop until **his own explicit acceptance of the exact
   SHA and manifest SHA256** arrives in the coordinating task. Agents must not
   type acceptance for him or convert general release authorization/test success
   into beta acceptance. This local receipt is separate from GitHub environment
   approval; never feed it to the recorded-history Actions gate.
7. Only after that receipt, check live production metadata against the known
   baseline, apply reviewed additive migration 0025 before code promotion, rerun
   synthetic regressions without rebuilding, generate the frozen production
   configuration, and use the same upload helper and exact-version promotion.
   Verify all original secrets, provider flags/caps, D1 and queue bindings before
   and after; abort on drift. Finish with read-only production smoke and record
   the acceptance evidence and unchanged artifact digest.

Prefer audited reuse of `<REUSABLE_TEST_WORKER_NAME>`, its separate D1
`<APPROVED_ISOLATED_D1_ID>`, storage secret and test queue/DLQ, using the
`NODEHUB_BETA_WORKER_NAME`, `NODEHUB_BETA_D1_NAME` and
`NODEHUB_BETA_QUEUE_NAME` values from the private operator worksheet. First confirm its data,
tokens and pending work are disposable test state, freeze old triggers, then
replace the old live transport with the beta denial policy. Retain existing data;
never clear a database to make an audit pass. Dedicated resources are necessary
only if that audit fails or the owner chooses isolation.

`release-upload.mjs` requires an existing Worker. If creating a dedicated beta, create
`<BETA_WORKER_NAME>` with a reviewed **deny-all** bootstrap (403 for every request, no
route, cron, consumer, workers.dev or preview URL), then install its newly generated
independent storage key. Do not copy the production key or use plain deploy on an
existing application Worker. The bootstrap is not the tested beta artifact; the
subsequent verified upload replaces it before beta is made reachable.

Default beta transport denies every paid OCR/AI call and upstream write. Its
self-service AI and account-settings flags remain off, so real beta sign-in will
show restricted Suggested Replies/Support Knowledge rather than enable production
provider controls. All six Settings layouts and consent/OCR interactions are also
verified locally with synthetic transports. Enabling additional beta feature flags
needs a separate reviewed configuration; never borrow production credentials or
allowances merely to expose a UI.

## Smallest external security package

All changes below are confined to `<APPROVED_ACCOUNT_ID>` and `<APPROVED_ZONE>`,
whose ownership and overlapping rules must be checked at action time.
`<PRODUCTION_HOSTNAME>` and unrelated hosts are excluded. Angle-bracket values
are non-executable placeholders; exact identifiers/inventory stay only in the
local operator worksheet.

- One WAF block rule for all beta paths/methods: allow only the then-approved Mac
  IPv4 `/32` and IPv6 `/128`; also block Worker subrequests via authoritative
  `cf.worker.upstream_zone`. Deny `<RETIRED_TEST_HOSTNAME>` for everyone. Exact
  proposed expression and historical observations are in `beta-release.md`.
- One cache-bypass rule for only beta and staging, after inspecting existing
  overrides/redirects/service bindings. Worker defenses remain exact-IP ingress,
  no-store/noindex, canonical host, application authentication and tenant checks.
- Reuse audited isolated staging resources, or create dedicated beta D1, encryption
  secret and automation producer/DLQ queues if reuse is unsuitable. Apply all
  reviewed migrations through **0025** with empty acceptance tables.
  No production data, provider key, published source, ledger or session is copied.
  Native extraction works; Google/OpenAI/Stripe and upstream writes remain denied.
- Bind only `<BETA_HOSTNAME>` to the reviewed beta Worker after external
  denial is in place. Disable beta/staging workers.dev and **all** version/alias
  previews. Verify `<LIVE_WORKERS_SUBDOMAIN>` at provisioning and enumerate historical
  test versions and aliases in the private operator worksheet.
- Retire old staging routes/domain, its 15-minute cron and queue consumers after
  inspecting pending work. Retain its D1, queues/DLQ and secret for recovery;
  do not discard or acknowledge pending messages. Source config alone does not
  retire the deployed October 4 staging version.

No new Access service-token exception, GitHub IP range, tunnel, external-provider
grant, customer send or production policy change is included. A family whose
egress cannot be confirmed remains denied. If the available Cloudflare plan cannot
support the exact scoped rules, report the concrete limitation before activation.

## Migration and recovery

0025 creates empty acceptance/audit tables and a nullable OCR dispatch-proof column.
Existing customer rows, encryption identities, prior reservations and published
knowledge remain intact. Missing schema fails acceptance and Google dispatch closed.
Beta exercises the actual migration first; production is a separate reviewed step.
Never backfill accepted decisions, delete ledgers or restore the production DB.

Rolling back to pre-acceptance application code while Google remains enabled would
remove the new durable-consent fence. For that recovery, first disable Google visual
dispatch through a separately reviewed emergency configuration (native text-only),
then roll back code while retaining the additive schema. Re-enable only after the
acceptance-enforcing version is verified. A migration rollback is not required.


## October 10 public-network beta amendment

The release owner explicitly requested beta and manage be reachable from every
network, while retaining application sign-in and owner/tenant authorization.
For this scoped release, `NODEHUB_BETA_NETWORK_ACCESS=public` replaces the exact-IP
admission requirement above; unset policy still requires exact IPs, and invalid
policy fails closed. This flag changes only beta ingress, not beta provider,
consent, feature, budget, scheduler or send policy. Production is unchanged.

Remove only the beta IP clause from the hostname-scoped Cloudflare block rule.
Keep beta Worker-subrequest blocking, retired staging blocking, login rate
limiting, canonical-host checks, disabled workers.dev/previews and cache rules.
Complete required action-time browser confirmation before saving the edge rule.
The Worker flag alone cannot bypass a Cloudflare denial.

Validate the public beta with
`NODEHUB_TEST_BETA=1 NODEHUB_TEST_PUBLIC_BETA=1 node --test server/cloudflare-routes.test.mjs`
in addition to `npm run verify` and the ordinary exact-IP beta suite. This uses
synthetic providers and real SQLite migrations to check sign-in, anonymous API
denials, session persistence and disabled workflow routes from addresses outside
the legacy fixture allowlist. The standalone `scripts/release-artifact.mjs`
beta path generates a beta config only; it accepts public access only when
`NODEHUB_BETA_NETWORK_ACCESS=public` is supplied explicitly, removes the exact-IP
list, and rejects workers.dev, previews, noncanonical/staging routes or origins,
cron, queue consumers, additional or noncanonical queue producers, and live
mutations. This beta path does not generate a production config. The separate
License Pass paired-package helper remains exact-IP-only.

Before release, independently review the exact new tree and reseal the package;
the earlier queue/Broadcast package is not this new network-policy candidate.
For read-only public acceptance, run `scripts/beta-acceptance.mjs` with
`NODEHUB_BETA_NETWORK_ACCESS=public`, the verified previous exact-IP list and
authorization assertion, `NODEHUB_BETA_PUBLIC_POLICY_CONFIRMED=true` after a fresh
read-only check of the public policy and required topology, and the observed
tester egress IP plus its observation assertion. Leave the current exact-IP
input unset. The helper requires the tester egress to be outside the previous
list, then checks canonical beta health/source identity, homepage security
headers, and anonymous account/layout API denials (401 `SIGN_IN_REQUIRED`),
followed by denial of every inventoried alternate origin. It issues GET
requests only, does not
sign in or send anything, and returns hashes rather than IP values. The egress,
previous-IP-list and alternate-inventory inputs remain operator assertions, not
independently verified facts. Acceptance does not inspect Worker settings,
Cloudflare Access, WAF rules, or D1; confirm those separately using fresh,
authorized read-only evidence. Preserve the active beta Worker-subrequest/staging
WAF block rule and login rate limit without edits. Replace outside-IP denial
proof with outside-old-IP reachability plus anonymous protected-API denial.
Continue alternate-host denial, authenticated owner checks, paused-state/ledger
verification and every other gate. This amendment does not authorize production
feature promotion or paid draft tests.

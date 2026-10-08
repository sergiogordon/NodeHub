# Beta release architecture and activation package

This repository change is based on verified main `bfd9384a1af34e889ac8d1ab08809a92ac6ad092` (production Worker `bdd4a6b5-2207-4ec3-960f-616df03983a2`). It changes release tooling and beta safeguards only. No beta deployment, DNS/WAF/Access changes, migration, customer send, provider test or production promotion was performed while preparing the PR. The release owner coordinates integration and all external changes.

## Isolation and safe defaults

`nodehub-beta` serves only `https://beta.unetworknodes.io`. Every request, including homepage, assets, health, widget and auth, passes the Worker IP gate before runtime/storage initialization. Missing or malformed exact-IP configuration denies access. The beta shape disables workers.dev and version previews and keeps `assets.run_worker_first: true`. Beta responses use `private, no-store` and `noindex, nofollow`; the owner must also confirm the zone cache policy described below.

Beta uses production app authentication and durable storage with its own `nodehub-beta` D1, automation queue and encryption secret. No production database, customer data, published knowledge, provider key, Stripe secret or production session may be copied. Source-controlled production flags, tenant-approved OCR caps, D1 and queues remain unchanged. The cumulative production CCV reply/OCR ledgers are never migrated or reset by this workflow.

The default is **read-only provider access**. An independent transport allowlist permits the reviewed public/authenticated read contracts (including POST RPC reads), plus wallet sign-in, refresh, user verification and local logout. It rejects all other egress, including messages, payouts, settings writes, OpenAI/Google/Stripe calls and redirects. Beta mutation, reviewed-message, account-settings-write, self-service AI, demo, license-issuing and community-background flags must remain off. Cron and queue execution are denied independently of configuration; queued messages are retained for retry, not acknowledged/discarded. Request-driven read-only refresh work may still run; it cannot send outreach or spend provider funds through this transport.

The old `staging` config is a retired deny-all shape with no routes, crons or queue consumers. **Changing this file does not retire the currently deployed Oct 4 staging version.** The owner must block/remove its entrypoints and triggers before beta is enabled.

If reusing the `nodehub-staging` Worker for the beta hostname, it becomes the beta Worker under the local generated beta configuration. Do not deploy the separate retired `--env staging` shape over it afterwards. Freeze old staging crons/consumers and deny its ingress first, deploy/configure beta while denied, then open only the approved exact IPs. Keep its existing storage secret and isolated D1/queues; do not read, print, rotate or copy secrets merely to rename its hostname.

Prefer the existing isolated staging resources when the owner confirms they are safe; new dedicated resources remain an option. The existing staging D1 (~1.38 MB), queues/DLQ and storage-key-only secret are candidates for reuse only after a separate data/secret audit proves they contain exclusively disposable test state and no live provider tokens/work. Their current `BFF_MODE=live`, mutation opt-in and 15-minute cron make them unsafe to reuse as-is. The local configuration generator permits only the exact beta/staging Worker and queue names, allowing audited staging reuse without touching production; this PR itself neither reuses nor deletes remote resources. The placeholder beta D1 ID and empty IP list deliberately prevent an unconfigured deployment.

## Release and acceptance

The deploy workflow stays disabled unless `NODEHUB_BETA_DEPLOY_ENABLED=true`. It verifies the main commit, runs synthetic beta/auth/tenant/storage tests and the dependency audit, builds frontend assets and bundles the Worker exactly once without deployment credentials. A SHA256 manifest covers every Worker, asset and deployment-template byte. Downloads reject an incorrect SHA/digest, changed bytes, missing/extra files and symlinks. Artifact names are outputs of the prepare job so retry-only runs consume the original artifact.

Beta receives that artifact with `--no-bundle --strict`. The existing authorized local release-owner Mac/terminal is sufficient for beta deployment and acceptance; no persistent self-hosted runner or new credential grant is required. The GitHub workflow is an optional future orchestration path: if chosen, an owner-controlled ephemeral runner labelled `nodehub-beta` must use the tester's currently allowed egress. Do not add GitHub IP ranges, service-token exceptions, tunnels or header-based exemptions to the beta policy. Do not run untrusted PR jobs or unrelated repository jobs on this runner; use only reviewed main, a clean dedicated workspace and no persistent production credential. Its workflow runs security/smoke checks, verifies the served SHA and real alternate entrypoint inventory, performs a fresh empty-wallet sign-in and beta-local durable-layout acceptance, then verifies session continuity in another request process and signs out. No automation run, real customer send or provider settings write is requested. These deployed signed checks are future release gates; they were not executed during this repository task.

An existing independent network vantage outside the allowlist must obtain 403 on homepage/assets/API/widget paths even when spoofing the allowed IP in proxy headers; it needs no Cloudflare credentials or persistent runner. Existing required PR checks remain required; local evidence is not a substitute. Exhausted Actions minutes block the Actions lane and any actually required PR checks: do not purchase minutes, disable checks or manufacture success. The authorized local lane in [local-beta-release.md](local-beta-release.md) obeys actual branch protections and retains unexecuted CI evidence; it does not require a new runner or plan upgrade.

For the optional Actions lane, production is reached only after all beta checks pass, `NODEHUB_PRODUCTION_PROMOTION_ENABLED=true`, and **Sergio explicitly accepts the exact beta artifact**. Configure the protected `production` environment with required reviewer `sergiogordon`, deployment branch `main`, no administrative bypass, and **prevent-self-review OFF** because Sergio is the sole tester. He approves using the exact workflow-summary comment:

```text
accept-beta <40-character commit SHA> <64-character manifest SHA256>
```

The executable gate reads GitHub's recorded approval history, requires Sergio's User account, the `production` environment and the exact comment, and fails before the Cloudflare step if the protection/approval is missing. An Actions success, agent review, repo variable or dispatch never supplies acceptance. Agents must not submit that comment/approval for him. After approval, synthetic regressions run again and production consumes the **same Worker/assets bytes** with its frozen production configuration and existing secrets, followed by read-only smoke. The beta and production resource bindings/feature flags intentionally differ; both templates are covered by the accepted manifest. D1 migrations remain separate reviewed actions.

Reference: [GitHub review-history API](https://docs.github.com/en/rest/actions/workflow-runs#get-the-review-history-for-a-workflow-run). Use the combined release uploader: locked Wrangler **versions upload** retains existing secrets and returns an unpromoted exact version, then **versions deploy** promotes only that verified ID. Plain deploy must not replace an existing application Worker; do not pass a secrets file, copy them into an artifact or use `--keep-vars` to preserve unsafe beta flags. The owner must verify live binding/version metadata before and after any deployment, including production's OCR secret and tenant/cap variables. Abort on drift; no competing deploys.

## Minimal security approval package — recheck at action time

Rechecked at `2026-10-08T19:42:27Z` and confirmed via JSON ipify plus an independent IPv6 service on the authorized personal Mac via read-only `curl -4/-6` to ipify and `scutil --nc list`/`--nwi`:

| Scope | Observation |
| --- | --- |
| IPv4 egress | `99.150.146.192/32` |
| IPv6 egress | `2600:1700:589:77f0:dd71:3e5e:4734:cd3/128` |
| Active interface | `en0`; private IPv4 `192.168.1.138` |
| VPN | No configured VPN connection service reported; active network inventory listed `en0`. This does not prove absence of every VPN/proxy/browser relay. |
| Address stability | Static assignment is unverified. IPv6 egress differed from the interface's reported IPv6 address, consistent with a temporary/privacy address; treat both egress addresses as dynamic until confirmed. |

Reobserve both families immediately before action and confirm the browser uses the same egress. Never infer IP from delivery metadata or a remote cloud executor. If a family changes or is unavailable, deny it until separately confirmed; do not allow a home IPv6 /64 or ISP IPv4 range. The exact-IP Worker variable is a JSON array of bare addresses (no CIDRs), set only from the current approved observations. The earlier reported IPv6 ending `cd30` was a parsing error; do not authorize it.

Proposed **single hostname-scoped WAF Block rule**, after Sergio confirms the then-current addresses and the owner verifies the zone:

```text
(http.host eq "beta.unetworknodes.io" and
 (not ip.src in {99.150.146.192/32 2600:1700:589:77f0:dd71:3e5e:4734:cd3/128}
  or cf.worker.upstream_zone ne ""))
or http.host eq "staging.unetworknodes.io"
```

This affects all paths/methods on beta and denies the retired staging hostname. It does not affect `manage.unetworknodes.io` or unrelated hostnames. Block Worker subrequests using Cloudflare's authoritative [`cf.worker.upstream_zone`](https://developers.cloudflare.com/ruleset-engine/rules-language/fields/reference/cf.worker.upstream_zone/), not a client header; same-zone Workers can otherwise affect forwarded client-IP headers. The Worker also rejects `CF-Worker` and enforces exact IPs as defense in depth. Keep application auth, Origin/CSRF/tenant checks and production security headers intact.

Also propose one cache-bypass rule scoped solely to beta/staging hostnames; no broad zone-wide change. Enumerate and inspect existing overlapping cache/redirect/Worker/service-binding rules first. Require no unauthenticated service binding or route that can forward an allowed CF-Connecting-IP to beta. No Access service-token bypass or IP trust from X-Forwarded-For/cookies is authorized. If the plan cannot support the scoped rule, return the exact limitation to the owner; do not silently broaden policy.

The owner must verify account subdomain `nodehub-uno` against live metadata and disable workers.dev **and all version/alias preview URLs** on both `nodehub-beta` and legacy `nodehub-staging`. Remove/block the old staging custom domain/route and disable its cron and consumers after reviewing pending work; retain its D1/queues for recovery rather than deleting data. No redirect from old staging to beta is needed. Probe these exact known/requested entrypoints plus every enumerated alias/old version URL:

- `https://beta.unetworknodes.io` — permitted IP only; existing app auth still required.
- `https://staging.unetworknodes.io` — deny all.
- `https://nodehub-beta.nodehub-uno.workers.dev` — disabled/denied.
- `https://nodehub-staging.nodehub-uno.workers.dev` — disabled/denied.
- `https://041850cf-nodehub-staging.nodehub-uno.workers.dev` — legacy version prefix from `041850cf-02e5-43c9-9004-af7804cf6461`; confirm actual live inventory before use.
- `https://<current-beta-version-prefix>-nodehub-beta.nodehub-uno.workers.dev` and every enumerated beta/staging preview alias — disabled/denied.

The acceptance script requires all three alternate base hosts, the known legacy `041850cf` staging version, and the action-time current version for the selected Worker (including two distinct staging versions when reusing it), refuses duplicate/unrelated inventory, and rejects any app/API disclosure even under a 404. The owner must supply the current version from live metadata. Version URLs follow the [Cloudflare version URL convention](https://developers.cloudflare.com/workers/versions-and-deployments/version-urls/); no current beta version is guessed because none has been deployed here.

## Owner provisioning and integration blockers

1. Confirm action-time public IPv4/IPv6, browser egress, scoped WAF/cache policy, all alternate hosts/preview aliases and retirement of currently public staging. No external policy action is authorized by this document alone.
2. Verify isolated beta D1 schema through `0025`, indexes, storage key, producer queue and held DLQ. Reuse the existing staging Worker/key, D1 and queues after the owner confirms their separation from production and safely freezes pending staging work; new objects are optional, not a prerequisite. For audited reuse set `NODEHUB_BETA_WORKER_NAME=nodehub-staging`, `NODEHUB_BETA_QUEUE_NAME=nodehub-staging-automation`, `NODEHUB_BETA_D1_ID=167f457a-fded-49a3-94ab-2d5b00b95869`, then set `NODEHUB_BETA_ALLOWED_IPS` and `NODEHUB_BETA_ALTERNATE_ORIGINS` from the action-time observations; confirm queue/database ownership from live metadata. Use the release owner's existing authorized local tools and credentials. Separate environment-scoped `CLOUDFLARE_BETA_API_TOKEN`/`CLOUDFLARE_PRODUCTION_API_TOKEN` secrets are needed only if the optional GitHub workflow is enabled; do not introduce them or new persistent grants for the local release path.
3. Use the existing allowed-egress Mac/terminal; provision no persistent runner. Preserve required checks despite Actions exhaustion, verify the explicit human acceptance gate, and then enable beta through the parent release lane. The optional GitHub path additionally needs its runner/environment configuration. Only the parent owner may enable production after the acceptance process is usable. No automatic approval or competing deployment.
4. Messaging/support baseline was independently reported verified by the release owner (migrations through `0024`, protection indexes, no unresolved outbox). Integrate Settings/OCR-consent branches into beta after that baseline; run their full tenant/consent/spend regression tests with synthetic provider transports before considering a separate beta feature enablement. Do not reuse the production CCV keys, ledgers, OCR allowance or published customer knowledge to test new consent/settings paths.

The CCV production allowances (40/50 replies, 99/100 OCR pages and $0.1485 remaining at handoff) are historical observations, not refill instructions. This PR leaves them and all published knowledge untouched.

For the local path, after integration/required checks and the scoped action-time approval, the owner uses a clean reviewed main checkout and existing Wrangler authorization. Set the audited reuse variables above, the confirmed exact-IP JSON, and the actual alternate-host inventory; then prepare and review the immutable beta deployment:

```sh
export GITHUB_SHA="$(git rev-parse HEAD)"
npm run build
npx wrangler deploy --env production --dry-run --outdir .release/worker
node scripts/release-artifact.mjs seal
export RELEASE_DIGEST="$(node --input-type=module -e 'import {readFileSync} from "node:fs"; import {createHash} from "node:crypto"; console.log(createHash("sha256").update(readFileSync(".release/manifest.json")).digest("hex"))')"
node scripts/release-artifact.mjs config .release beta
npx wrangler deploy --config release-beta.json --no-bundle --strict --dry-run
```

Only the parent owner executes the corresponding command without `--dry-run` after the scoped approval and ingress/trigger freeze. Then run `npm run cf:beta:accept` from the allowed Mac and `node scripts/beta-acceptance.mjs denial` from the independent outside-IP vantage. Future fresh-wallet `cf:accept`/resume checks require the separately authorized beta acceptance lane. These commands do not authorize a production upload or substitute for required checks/Sergio's human acceptance; retain the sealed artifact for the controlled promotion lane.

## Local validation

Lint, TypeScript/build, 1,489 backend tests, 135 script tests, synthetic drafting-provider checks, account-settings authorization/durable-readback checks, 12 beta Worker/SQLite integration tests, contract/secret/client/bundle audits and dependency audit passed; the latter reported zero vulnerabilities. No tests were skipped. The public provider canary was deliberately not run, so this is not a claim that the full `npm run verify` command or required GitHub checks completed. The bundle audit read public browser source only; no live authentication, mutations, paid AI/OCR operations or provider acceptance was executed.

Local actionlint validated the changed workflow with its declared custom runner label. Dry-run bundling plus both generated `--no-bundle` deployment shapes succeeded; byte comparisons proved beta and production consume the identical sealed Worker bundle and asset directory. These dry runs used a synthetic beta IP/D1 ID, not live resources. Independent review reproduced all nine negative policy/artifact/acceptance tests and identified no unresolved high-severity repository findings after the retry-name, deployed-acceptance, alternate-inventory/body and beta deploy-hint fixes.

The minimal-resource refinement passed 13 targeted artifact/acceptance/workflow tests, lint and actionlint; a staging-reuse `--no-bundle` dry run succeeded with a synthetic IP and the known staging D1 ID, with identical Worker bytes. Independent review reproduced five delta tests, including mandatory known legacy-preview coverage, with no remaining findings. No remote deployment or resource mutation was made by these dry runs.

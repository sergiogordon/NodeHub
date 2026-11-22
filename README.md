# NodeHub

NodeHub is an operator dashboard for Unetwork node licenses. It shows an
operator's rewards, licenses, nodes and messages in one place, and runs License
Pass, an embeddable dispenser that hands website visitors a lease code for one
of the operator's licenses. Data comes from the operator's own
Unetwork account through an allowlisted server-side adapter.

The live UI never shows synthetic balances, earnings, licenses or activity. A
connected wallet is not an authenticated session: the operator signs in with a
wallet signature and NodeHub holds the resulting Unetwork session on the
server. The public demo is the only place fixtures appear. It runs on
repository fixtures and is labelled as demo data.

Production: **https://manage.unetworknodes.io**. The landing page has an
"Explore the demo" button (and an "Open the demo" button further down) that
opens the dashboard on demo data with no wallet.

## Architecture

Since the 2026-11-21 cutover, production is a Next.js 16 App Router app on
Vercel that serves both the frontend and the API.

- **Partial Prerendering.** `cacheComponents` is on in
  [`next.config.ts`](next.config.ts), so each document route is a static shell
  built at `next build` plus a per-request resume. See
  [Phase 4 in the Next.js migration notes](docs/nextjs-migration.md).
- **Per-request CSP nonce.** [`proxy.ts`](proxy.ts) gives every document a fresh
  nonce; the constant inline scripts of a static shell are allowed by hash.
  See [Partial Prerendering and the nonce](docs/nextjs-migration.md).
- **Streamed server reads.** The workspace frame is prerendered, and the
  visitor's own data on `/overview` and `/licenses` streams in behind it from
  [`app/(workspace)/server-reads.tsx`](app/(workspace)/server-reads.tsx).
- **API as Vercel Functions.** [`app/api/[...path]/route.ts`](app/api/%5B...path%5D/route.ts)
  runs the same BFF the Worker ran, through `server/vercel/`. See
  [Vercel Functions runtime](docs/vercel-runtime.md).
- **Cron and queue.** A `*/15` Vercel Cron calls
  [`/api/vercel/cron/automation`](app/api/vercel/cron/automation/route.ts); a
  Vercel Queues consumer on topic `nodehub-automation` is
  [`/api/vercel/queue/automation`](app/api/vercel/queue/automation/route.ts).
  Both are configured in [`vercel.json`](vercel.json).
- **Storage.** NodeHub's own state is in Turso (libSQL), behind a D1-compatible
  adapter in [`server/storage/libsql-d1.mjs`](server/storage/libsql-d1.mjs).
  Unetwork data is not stored; the BFF reads it from the provider per request.
  The data move is recorded in the
  [cutover record](docs/vercel-backend-migration.md).
- **Web Analytics and Speed Insights.** Both are mounted in
  [`app/layout.tsx`](app/layout.tsx).

A Vite build (`dist/`) and a Cloudflare Worker profile still exist. The same
`src/` ran under the Worker, with D1, until the cutover. The Worker and D1 are
now frozen and kept as the rollback; see
[Cloudflare migration](docs/cloudflare-migration.md) and
[Hosting on Cloudflare](#hosting-on-cloudflare). The Vite build also feeds the
client audits in `npm run verify`.

## Run locally

```bash
npm install
```

**Next.js app on demo data** (the production framework, with a fixture backend).
The Next.js proxy forwards `/api` to a backend only while `NODEHUB_ORIGIN_URL`
is set, so point it at the local fixture server:

```bash
UNETWORK_ALLOWED_ORIGINS=http://localhost:3100 npm run dev:bff:demo   # terminal 1, port 8787
npm run build:next                                                     # terminal 2
TZ=UTC NODEHUB_ORIGIN_URL=http://127.0.0.1:8787 NODEHUB_ORIGIN_SECRET=local-dev-only npm run start:next -- -p 3100
```

For hot reload, run `npm run dev:next` (it sets those two variables itself and
serves on port 3000) and add `http://localhost:3000` to
`UNETWORK_ALLOWED_ORIGINS`.

**Vite app with a live Unetwork session** (two terminals):

```bash
npm run dev:bff:live
npm run dev
```

Open **http://localhost:5173/** in a browser with a wallet extension, select
**Sign in with wallet**, and approve the authentication signature. No spending
or transfer approval is requested. `npm run dev:bff:local-auth` was a local
signing smoke test only and is no longer the login flow. Provider-audience
sign-in findings, including replay and lifecycle caveats, are in
[docs/unetwork-api/provider-audience-login.md](docs/unetwork-api/provider-audience-login.md).

**Gate:** `npm run verify` runs lint, both builds, the test suites, the contract
and client audits, the secret scan, the bundle audit and the public canary.

## Runtime boundaries

For the new single-process hosted profile and current acceptance status, see
[production release](docs/production-release.md). The loopback defaults below
remain in place unless that explicitly configured profile is selected.

The server now also has a multi-tenant SaaS foundation: verified wallet
identities provision an account and organization binding, account reads and
message-assist usage are entitlement-checked, and subscription events have a
Stripe-compatible normalization/idempotency boundary. No public signup or live
subscription billing is enabled. See [multi-tenant SaaS foundation](docs/multi-tenant-saas.md).

- Default `npm run dev:bff`: disabled account integration.
- `BFF_MODE=public`: two schema-checked public reference reads only.
- `npm run dev:bff:live`: real Web3 exchange, server-side session, and 27
  explicitly allowlisted account reads. Only loopback development origins
  are permitted; production/external hosting is rejected.
- `npm run dev:bff:live:messaging`: additionally enables the controlled,
  lease-scoped messaging adapter for local testing only. It is still disabled
  by default and only permits one exact upstream send after a fresh review,
  explicit confirmation, and server-side readback.
- `UNETWORK_LIVE_MUTATIONS=1` is only a deployment intent flag for the typed
  alias/lease executor. It cannot enable a write by itself: each command also
  carries a source-controlled `liveAccepted` approval in its registry
  (`server/license-alias.mjs`, `server/lease-actions.mjs`), and only
  `licenses.update-alias` and `licenses.save-settings` are approved today.
  Every approved action still requires a fresh preview, action-time
  confirmation, exactly one request, and a verified account readback. The lease
  lifecycle commands (end/extend/request/approve/decline/cancel) and the
  settings reset stay review-only.
- `npm run dev:bff:fixture`: synthetic HTTP contract testing only. These
  responses cannot establish the real session required by the product UI.
- `npm run dev:bff:local-auth`: legacy isolated local signing harness only.

The browser sends same-origin requests through Vite's `/api` proxy. Provider
access/refresh tokens remain server-side, not browser storage or JSON
responses. Opaque HttpOnly, SameSite=Strict cookies bind the local session.
The default store is process-local, so restarting the backend signs everyone
out. A single-process deployment can opt into the encrypted file adapter with
`NODEHUB_SESSION_STORE_PATH` and `NODEHUB_SESSION_STORE_KEY`; multi-instance
hosting still needs an encrypted transactional session service. The live
broker validates the signed challenge, upstream user identity, and wallet
mapping before account reads. Bridge owner parameters are derived from that
session; API bearer tokens are never forwarded to the separate bridge host.

Overview/Rewards, Trends, Nodes, Licenses, Bridge, Security, and Settings have
real-read views with partial/unavailable states. Inventory, performance, payout history,
and reward allocations support bounded pagination using captured request shapes.
Per-license history includes a one-day UTC view plus 7/30/90/365-day rewards,
uptime, allocations, and the provider's
observed task-category mix for each returned UTC day. Each loaded license
history also shows a compact 1D/7D/30D comparison; periods not loaded remain
unavailable rather than being inferred.
Active lease details also compare the current reported uptime with the
provider-returned minimum uptime requirement, when both values are available.
Rewards and Trends also expose a daily reward-performance profile: average per
observed day and earning day, best/lowest day, current and longest earning
streaks, observed range, earning-day coverage, and allocation volume when the
provider returns allocation counts. Sparse or incomplete records stay visible
as unavailable; no missing day is silently converted to zero.
Rewards also has an on-demand, dual-axis window comparison that aligns real USD
reward values with unique earning-license counts for 24H, 7D, and 30D. It offers
Bar, Line, and Area views and explicitly distinguishes the provider's rolling
license windows from UTC-day reward values. Completed fleet scans also produce a
subject-scoped observation history for the 7D earning-license trend; it starts
empty, records only real scans, and never backfills or interpolates missing days.
The observed-history view can select the provider's 24H, 7D, or 30D rolling
count; it is explicitly NodeHub scan history, not a provider-native daily series.
The reward performance profile also includes a UTC weekday breakdown derived
from returned daily records; missing days remain unreported rather than being
treated as zero.
Trends also offers a separate on-demand whole-fleet performance scan. It checks
every owned performance page before presenting rankings or a paginated raw-row
view; incomplete scans remain unavailable rather than being extrapolated from
the current page. The completed scan also exposes a four-window earnings
profile: positive earning-license counts and exact summed provider rewards for
24H, 7D, 30D, and lifetime. Scanned rows open their ownership-checked reward
and uptime history inline for direct per-license drilldown.
The scan follows the provider-observed 25-row performance page size and allows
up to two minutes for large fleets while keeping bounded read concurrency.
The default store is process-local. An opt-in AES-256-GCM file adapter is
available for single-process deployments; multi-instance hosting still requires
an encrypted transactional database adapter before production use.
Actual later-page behavior still needs live-account acceptance. Failed list
reads do not present themselves as a successful empty result. Transfers,
withdrawals, and account changes remain visibly read-only/unavailable in
NodeHub; no external portal handoff or upstream write is performed. The one
exception is the local-only, confirmation-gated per-license message adapter
described below.

## Verification

```bash
npm run build
npm test
npm run audit:contracts
npm run security:scan
npm run audit:client
npm run canary:public
```

`npm run audit:bundle` checks the current portal's public bundle inventory.
`npm run verify` runs the complete sequence, including that network audit.

The local Open Code Review CLI uses [Open Code Review](https://github.com/alibaba/open-code-review) through the **OpenCode Go** subscription (`https://opencode.ai/zen/go/v1`, OpenAI-compatible) on model `deepseek-flash`. That endpoint routes by an `x-opencode-session` header, which every lane supplies. `npm run ocr:preview` lists files; `npm run ocr:scan` reviews the whole repository; `npm run ocr:review` reviews working-tree changes. Results are written under `.opencodereview/reports/` and are not committed.

**Local setup:** run `npm run ocr:provider:go` once. It reads the key from `OPENCODE_GO_API_KEY` or from `~/.codex/codex-router/opencode-go-api-key.secret`, registers the provider in `~/.opencodereview/config.json`, and merges rather than replaces, so other providers stay switchable. The key is referenced with `api_key_cmd`, not copied, so no secret is written into the config.

**GitHub Actions:** `.github/workflows/ocr-review.yml` has no GitHub cron. The nightly review is the operator-side Codex automation **Nightly OCR auto-fix**, which runs in the Codex lane rather than in Actions: its detection and its fixes both run on **`gpt-5.6-luna`** with no provider API key, and it resolves its range with `npm run review:range` against `origin/main` and `.opencodereview/last-reviewed.json`. The workflow is the fallback for a night when this machine was off and the ad-hoc path for a second opinion: a `range=auto` dispatch reviews everything that landed on `main` since the head of the most recent successful review of `main`, whichever trigger produced it, and skips with no model call at all when `main` has not moved; a bare `workflow_dispatch` still reviews the dispatched commit, and `from`/`to` still review an explicit range. It uses **`deepseek-flash`** through OpenCode Go only. There is no per-pull-request and no per-push review. Its findings land in the run summary and the `ocr-ci-review-<run_id>` artifact. Add `OPENCODE_GO_API_KEY` as an Actions secret; a same-name repository *variable* is refused unless repository variable `OCR_ALLOW_VARIABLE_KEY=true` opts in, because repository variables are readable by anyone with repository read access. Either source is masked in logs. Both jobs check out the repository's default branch, so a `workflow_dispatch` from a feature ref never runs that ref's scripts next to the review key or the write token; the review job holds `contents: read` plus `actions: read` with `persist-credentials: false`, and the notification job owns `contents: write` for the optional dispatch.

By default OCR is **advisory**: a CI run reports its findings and stays green. Set repository variable `OCR_MERGE_GATE=true` to make the run fail on critical/high findings; the report artifact and agent handoff are still published because the enforcement step runs last. Two quiet nights are green by design: no new commits at all is the skip path described above (no install, no model call), and a range whose changes are entirely in files OCR excludes — the lockfile, images, stylesheets — is reported as **not applicable**. A review that cannot be trusted still fails: the scope preview could not be read, or the range resolved to no changed files at all, which `OCR_ALLOW_EMPTY_REVIEW=1` cannot override. Partial runs (the CLI can exit 0 with failed file groups) also always fail and say so. Manual dispatch reviews the dispatched commit unless `range=auto` is passed, and `from` with `to` reviews an explicit range instead.

**Agent loop:** the webhook payload and the handoff artifact carry the reviewed range, session id, and findings JSON (`ci-agent-payload.json` artifact). The nightly review does not need this handoff: it runs in the Codex lane on `gpt-5.6-luna` and resolves its own range with `npm run review:range`. Optional `repository_dispatch` (`OCR_AGENT_REPOSITORY_DISPATCH=true` → `.github/workflows/ocr-agent-handoff.yml`) uses the workflow token, which can start workflows for that event type, and carries a compact payload because GitHub caps `client_payload` at 10 top-level properties and 64KB; the handoff workflow must exist on `main` to receive it. The notify lane binds every report to a revision, so local `npm run ocr:notify` runs need `OCR_EXPECTED_HEAD_SHA` set to the reviewed 40-character commit; without it nothing is loaded, published, or sent. Your agent fixes items and lands them on `main`; the review of that range arrives the following night, and a manual `workflow_dispatch` with `from` and `to` is how to force a range review sooner. Whichever trigger produced the most recent successful review supplies the base for the next one.

That agent is the operator-side Codex automation **Nightly OCR auto-fix**, described in `docs/nightly-autofix.md`. Both of its halves run on `gpt-5.6-luna`: it detects and fixes in the same lane, with no provider key and no dependence on the CI detector's OpenCode Go model. It verifies its own change and opens one pull request per reviewed run — merging only when the gates in that doc pass.

## Hosting on Cloudflare

The Cloudflare profile runs the same BFF as a Worker, with the built React app
served from static assets:

```bash
npx wrangler d1 migrations apply nodehub-dev --local
cp .dev.vars.example .dev.vars   # then replace the placeholder: openssl rand -hex 32
npm run cf:dev                   # wrangler dev -> http://localhost:8787
npm run cf:dry-run               # bundle and list bindings without deploying
```

`wrangler.jsonc` declares the `ASSETS` binding, the `DB` D1 binding, and
`development` / `staging` / `production` environments. `/api/*` runs through the
BFF handler; everything else is served from `dist/` with the same CSP,
`nosniff`, `referrer-policy`, `frame-options`, and cache rules the Node profile
uses, and with no SPA fallback.

Sessions are persisted in D1 when the `DB` binding is present, and provider
tokens are encrypted with the `NODEHUB_STORAGE_KEY` Worker Secret before they
are written. `wrangler dev` reads that secret from the gitignored `.dev.vars`.
The request boundary hydrates the store before a handler and flushes it before
the response, so a Worker isolate that is recycled after a sign-in does not lose
the session the client was told about.

Tenant state (accounts, organizations, memberships, subscriptions, usage
counters) and observed earning history are persisted in D1 as well, so the
`cloudflare-workers` deployment shape is accepted: entitlements and usage no
longer depend on an isolate staying alive. `server/storage/readiness.mjs` is the
gate that decides this, and it flips back if an adapter is ever pulled off D1.
The [migration record](docs/cloudflare-migration.md) lists what is verified, the
staging acceptance results, and which phases remain.

## Performance measurement

Build the production bundle, start the local BFF and preview server, then run:

```bash
npm run perf:benchmark
```

The benchmark repeats the initial demo-session reads five times and reports
route timing distributions plus raw and gzip sizes for the initial JavaScript,
lazy workspaces, all JavaScript, and CSS. Set `NODEHUB_PERF_RUNS` or
`NODEHUB_PERF_BASE_URL` to measure a different local run.

Unit/integration tests use synthetic provider responses to test the boundary;
a green suite does **not** prove live Unetwork authentication, permissions, or
token lifecycle. The current real Comet result and remaining acceptance checks
are recorded separately.

## Evidence and requirements

- [Current live connection status](docs/unetwork-api/live-connection-status.md)
- [API evidence register](docs/unetwork-api/README.md)
- [Authentication evidence](docs/unetwork-api/auth.md)
- [Backend requirements](docs/backend-requirements.md)

The general research registry keeps unknown routes and mutations disabled.
Alias editing now uses a separate, explicit live-mode command adapter in
`server/license-alias.mjs`: preview, one-use confirmation, fresh explicit owner
checks, one write attempt and verified readback. It never enables a generic RPC
proxy. Its automated tests pass; controlled live alias acceptance remains pending.
Selected-license lease details now use a separate account-scoped read in
`server/license-management.mjs`; lease codes are redacted and unavailable
sources remain partial. Lease termination, extension and modification are not
enabled yet. The license workspace provides a review-only, server-bound preview
for those actions: it rechecks the current account-scoped record and returns
redacted proposed dates/settings without sending an upstream request.
`server/live-data.mjs` owns the separate local-session read allowlist;
`server/wallet-session.mjs` implements the local-integration auth broker.
`server/auth-contract.mjs` tracks production-readiness evidence, not an
automatic production enablement switch.

Per-license messaging is implemented in `server/license-messaging.mjs`. The
read route derives the selected license's active lease from fresh account
membership, an explicit owner-wallet field, the observed lease lookup, the
lease conversation lookup, and messaging eligibility. The browser receives
message bodies only after that subject/lease binding succeeds; provider lease
IDs, participant IDs, and access tokens remain server-side. Sending uses the
observed `POST /functions/v1/messaging_send_message` body `{ leaseId, body }`,
but remains a loopback opt-in behind `UNETWORK_LIVE_MESSAGING=1`, one-use
confirmation, and exact message readback. A lost provider response is never
retried automatically; the result is `verified` only when the exact message
appears in a fresh conversation read. See [messaging findings](docs/unetwork-api/messaging-contracts.md).

The messaging workspace also provides three operator-focused workflows without
inventing provider data: an account-wide indexed license target finder that
opens a lease-scoped conversation in place, unread/read-state filtering and
message search for the records returned by the provider, and local
starter/custom templates with per-license draft recovery. Templates and drafts
are stored in the browser only; they are not upstream account data and are
never sent until the normal exact-message review and confirmation step.

It also provides an optional verified-context draft assist. The deterministic
`nodehub-policy-v1` engine classifies common ULO intents, uses only the latest
returned inbound message plus a bounded recent context window, and returns
ready, hold, unavailable, or no-action states. A deliberately page-scoped queue can prepare
up to 12 leased targets with three concurrent reads, deduplicating work before
each target is revalidated. Operators can open a result, edit the draft, and
continue through the same exact review flow. No draft is sent automatically;
account-wide conversation queues, durable job storage, model-provider
integration, and production-safe idempotency remain future contracts.

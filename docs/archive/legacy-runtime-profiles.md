# Legacy runtime profiles and early API notes

> **Historical.** This is the part of the README written before the 2026-11-21
> cutover to Vercel Functions and Turso. It describes the standalone Node (BFF)
> profile, the Vite dev proxy and the Cloudflare Worker profile, which now
> exist only as local tooling and as the frozen rollback. For how NodeHub runs
> today, read the [README](../../README.md) and [Vercel runtime](../architecture/vercel-runtime.md).

## Runtime boundaries

For the new single-process hosted profile and current acceptance status, see
[production release](../operations/production-release.md). The loopback defaults below
remain in place unless that explicitly configured profile is selected.

The server now also has a multi-tenant SaaS foundation: verified wallet
identities provision an account and organization binding, account reads and
message-assist usage are entitlement-checked, and subscription events have a
Stripe-compatible normalization/idempotency boundary. No public signup or live
subscription billing is enabled. See [multi-tenant SaaS foundation](../architecture/multi-tenant-saas.md).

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
The [migration record](../architecture/cloudflare-migration.md) lists what is verified, the
staging acceptance results, and which phases remain.


## Evidence and requirements

- [Current live connection status](../unetwork-api/live-connection-status.md)
- [API evidence register](../unetwork-api/README.md)
- [Authentication evidence](../unetwork-api/auth.md)
- [Backend requirements](../architecture/backend-requirements.md)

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
appears in a fresh conversation read. See [messaging findings](../unetwork-api/messaging-contracts.md).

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

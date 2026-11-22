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
[legacy runtime profiles](docs/archive/legacy-runtime-profiles.md). The Vite build also feeds the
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


## Rollback profiles (frozen)

Before the cutover, the same `src/` and BFF ran as a standalone Node process and
as a Cloudflare Worker on D1. The Worker, its D1 database and the Node profile
are kept as the rollback and are not deployed to. Their configuration, commands
and the early API research notes are preserved in
[legacy runtime profiles](docs/archive/legacy-runtime-profiles.md); the rollback
order is in [Cloudflare migration](docs/cloudflare-migration.md) and the
[cutover record](docs/vercel-backend-migration.md).

## Verification

```bash
npm run verify
```

`verify` runs lint, the Vite and Next builds, the unit and integration tests, the
API contract audit, the secret scan, the client and bundle audits and the public
canary. Tests use synthetic provider responses; a green run does not prove live
sign-in or provider behavior. Review automation (Open Code Review, nightly
auto-fix) is described in [code review automation](docs/code-review.md).

## Performance measurement

With the production bundle built and the local BFF and preview server running:

```bash
npm run perf:benchmark
```

It repeats the initial demo-session reads five times and reports route timing
distributions plus raw and gzip sizes for the initial JavaScript, lazy
workspaces, all JavaScript and CSS. Set `NODEHUB_PERF_RUNS` or
`NODEHUB_PERF_BASE_URL` to change the run.

## Documentation

[`docs/README.md`](docs/README.md) indexes the current documentation: runtime
and release, security, product areas and the uNetwork API notes.

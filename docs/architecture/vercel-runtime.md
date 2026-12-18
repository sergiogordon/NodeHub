# Vercel Functions runtime (`NODEHUB_DEPLOYMENT=vercel-functions`)

This is the code half of moving NodeHub's backend from the Cloudflare Worker + D1 to
Vercel. The same BFF (`server/bff.mjs`) runs as a Vercel Function (Node.js runtime,
Fluid compute) with Turso/libSQL behind the D1 API, the `*/15` cron on Vercel Cron,
and the automation queue on Vercel Queues.

**Status: live.** Since the 2026-11-21 cutover, production serves the frontend and this
API from one Vercel project, on Turso. The Cloudflare Worker and D1 are frozen and kept
only as the rollback; see `docs/architecture/vercel-backend-migration.md` for the cutover
record and `docs/architecture/cloudflare-migration.md` for the rollback order.

```
browser -> Vercel (frontend + route handlers) -> server/vercel/*-route.mjs -> BFF -> libSQL (Turso)
Vercel Cron  (*/15) -> GET  /api/vercel/cron/automation  -> automation.scheduled()
Vercel Queues (push) -> POST /api/vercel/queue/automation -> automation.process(workId)
```

## Pieces

| File | Role |
| --- | --- |
| `server/storage/libsql-d1.mjs` | D1-compatible database over libSQL: `prepare().bind().all()/first()/run()`, transactional `batch()`, `exec()`. Remote URLs use Hrana over HTTPS (`@libsql/hrana-client`, no native binary); `file:` / `:memory:` use `@libsql/client` (loaded lazily). |
| `server/runtime/vercel-runtime.mjs` | Builds `env.DB` + `env.AUTOMATION_QUEUE` and exposes `fetch`, `cron`, `consume` with the Worker's semantics. |
| `server/vercel/entry.mjs` | Per-instance runtime cache and the three Web handlers. |
| `server/vercel/{bff,cron,queue}-route.mjs` | One-line re-export targets for Next.js route files. |
| `server/production-config.mjs` | `vercel-functions` deployment shape (see below). |
| `scripts/libsql-migrate.mjs` | `npm run libsql:migrate`: applies `migrations/*.sql` to libSQL. Dry run unless `--apply`. |
| `scripts/vercel-runtime-local.mjs` | `npm run dev:vercel`: the runtime on `127.0.0.1:8787` over a local libSQL file. |

### D1 parity in the adapter

- `batch()` is one transaction (`BEGIN IMMEDIATE ... COMMIT`, `ROLLBACK` on any failing
  statement) and rethrows the original SQLite error, so the stores' message checks
  (`UNIQUE constraint failed`, `FOREIGN KEY constraint failed`, `RAISE(ABORT, ...)` codes) work.
- **Foreign keys:** D1 enforces them; SQLite/libSQL (and Turso) do not by default, and the
  pragma is per connection and ignored inside a transaction. Every Hrana stream the adapter
  opens starts with `PRAGMA foreign_keys = ON` as a separate step ahead of `BEGIN`; the local
  executor sets it once on its single connection. This keeps `ON DELETE CASCADE` and the
  account references from `0003_account_foreign_keys.sql` real.
- `undefined` bindings are refused before any I/O (D1 rejects them too).
- Results are D1-shaped (`results`, `meta.changes`, `meta.last_row_id`). Reads report
  `changes: 0` and `... RETURNING` writes report their real count, as on D1 (both libSQL
  transports otherwise surface SQLite's stale change counter).

### Queue: native delayed delivery

`@vercel/queue` `send(topic, payload, { delaySeconds })` delays delivery natively (up to the
message retention, 24 h by default; the application never asks for more than 3600 s). So:

- the producer is the Cloudflare binding's `send(message, { delaySeconds })` over `send()`;
- a consumer **retry** throws `AutomationQueueRetry(delay)` and the route's `retry` option
  returns `{ afterSeconds: delay }`; any other throw backs off 60 s;
- a **reschedule** is a delayed send of the next work id, then an acknowledgement;
- `busy` retries in 30 s, `failed` in 3600 s, `PROVIDER_SESSION_RECONNECT_REQUIRED` pauses
  (acknowledges), an invalid message is logged and acknowledged;
- after the Worker's `max_retries: 8` (delivery 9) a would-be retry is written to
  `<topic>-failed` (retained 7 days, no consumer) and acknowledged, like Cloudflare's DLQ.

No cron-polled fallback was needed.

### Review deployments

On a Vercel preview without a storage key or Turso database, the API route
serves the read-only synthetic demo at the deployment and branch URLs supplied
by Vercel. Open **Explore the demo** to start and **Exit demo** to leave.
Wallet sign-in, provider writes and the agent are unavailable. The demo uses
no production bindings. All demo responses are private and uncached.

### Production request boundary

- Canonical host only: anything other than the host of `UNETWORK_ALLOWED_ORIGINS` (including
  `*.vercel.app` and preview hosts) gets 421, as on the Node and Worker profiles.
- Only `/api/*` and `/widget.js`; everything else is the frontend's (404 here).
- HSTS on every answer; a JSON 500 with no detail on failure.
- On Vercel nothing overwrites `cf-connecting-ip`, so a client-supplied one is dropped, as
  are `x-nodehub-origin-auth` / `x-nodehub-client-ip`; the address Vercel sets in `x-real-ip`
  is handed to the BFF as `cf-connecting-ip` (the name its rate limiting already reads).
- `SUPPORT_KNOWLEDGE_TEXT_ONLY` defaults to `"1"` when unset, matching the Worker's default
  (bff.mjs keys that default on `cloudflare-workers`). Production sets it explicitly anyway.

### Cron

`GET` with `Authorization: Bearer ${CRON_SECRET}` (constant-time compare). Missing or wrong:
401, before the database is opened. `CRON_SECRET` unset: 503 (never open). The BFF gets
`scheduledTime` floored to the 15-minute slot, like Cloudflare's controller, so schedule keys
(`ulo-reply:<bucket>`, the 08:00/20:00 slots) stay stable when an invocation is late or retried.

The route may run for 300 s, but no cron step starts once 180 s of the run have passed
(`AUTOMATION_CRON_STEP_BUDGET_MS` in `server/bff.mjs`). The step in flight finishes, the storage
flush still runs, and the skipped steps are logged once as `automation_cron_steps_skipped`.
The steps after reward dispatch (community planner, quarantine, ULO reply, Grok broadcast,
License Pass inventory, early match) rotate with the 15-minute slot, so one slow step cannot
leave the same steps skipped on every tick. Ready-lease chain pickup
(`signalReadyLeaseChains`) runs before them and outside the budget on every tick. A run that throws, a message dead-lettered after its last retry, and a
dead-letter publish that fails each log one `nodehub_automation_alert` line (deduplicated per
kind and code for an hour per instance), which a Vercel log alert can match. With
`NODEHUB_AUTOMATION_ALERT_WEBHOOK_URL` set the same body is also POSTed there
(`server/automation-alert.mjs`).

## Environment variables (Vercel project, Production)

| Name | Required | Notes |
| --- | --- | --- |
| `NODEHUB_DEPLOYMENT` | yes | `vercel-functions` |
| `NODE_ENV`, `BFF_MODE` | yes | `production`, `live` |
| `UNETWORK_ALLOWED_ORIGINS` | yes | `https://manage.unetworknodes.io` (single HTTPS origin) |
| `TURSO_DATABASE_URL` | yes | `libsql://<db>-<org>.turso.io` (or `https://`). File, loopback, credentials-in-URL and query strings are refused in production. |
| `TURSO_AUTH_TOKEN` | yes | Sensitive. Database token. |
| `NODEHUB_STORAGE_KEY_NEXT` | yes* | Sensitive. 64 hex. The Vercel host runs on the rotated key only. `NODEHUB_STORAGE_KEY` is also accepted by the config check; see "Storage key" below. |
| `CRON_SECRET` | yes | Sensitive, at least 32 characters. Vercel Cron sends it as the bearer token. |
| `NODEHUB_AUTOMATION_TOPIC` | no | Vercel Queues topic, default `nodehub-automation`. Must match the trigger topic. |
| `NODEHUB_AUTOMATION_ALERT_WEBHOOK_URL` | no | HTTPS URL that receives `nodehub_automation_alert` bodies for cron failures and dead letters. Unset: log line only. |
| `NODEHUB_AUTOMATION_ALERT_WEBHOOK_KEY` | no | Sensitive. Sent as `Authorization: Bearer <key>` to the alert webhook. |
| `NODEHUB_LICENSE_PASS_INCIDENT_SWEEP` | no | `1` turns the 2026-10-17 incident reconcile and pool audit back on in the 15-minute cron. Off by default. |
| `NODEHUB_LICENSE_PASS_READY_IDLE_DELAY_SECONDS` | no | Seconds an idle ready-lease chain (pool full, nothing to review or create) waits between hops, 60 to 240, default 180. `60` restores the old pace. |
| everything in `wrangler.jsonc` `env.production.vars` and the Worker secrets | as today | Same names; drop `NODEHUB_DEPLOYMENT=cloudflare-workers` and `NODEHUB_ORIGIN_HOST`. |

`assertProductionConfig` refuses the `vercel-functions` shape unless `DB` and
`AUTOMATION_QUEUE` are present (the runtime builds them), the URL/token/key/cron secret are
valid, and none of the filesystem store variables (`NODEHUB_*_STORE_PATH/_KEY`,
`NODEHUB_EARNING_HISTORY_*`) is set. It goes through the same durability gate as the Worker.

### Storage key

`assertProductionConfig` accepts `NODEHUB_STORAGE_KEY_NEXT` or `NODEHUB_STORAGE_KEY`. The
stores themselves (via `requireStorageKey` in `bff.mjs`) read `NODEHUB_STORAGE_KEY` until the
dual-key re-encryption work (separate branch, `cloudflare-crypto.mjs` and the `d1-*` stores)
lands and teaches them `NODEHUB_STORAGE_KEY_NEXT`. Until both branches are merged, a host with
only `NODEHUB_STORAGE_KEY_NEXT` fails closed at boot (`NODEHUB_STORAGE_KEY_REQUIRED`).

## Frontend wiring (done)

Wired in `app/api/[...path]/route.ts`, `app/widget.js/route.ts`,
`app/api/vercel/cron/automation/route.ts` and `app/api/vercel/queue/automation/route.ts`.
Under `cacheComponents` Next.js rejects `runtime`/`dynamic` segment config, so the route
files call `await connection()` before delegating (request time, Node.js runtime by default)
and declare only `maxDuration`. `vercel.json` (generated by `scripts/vercel-config.mjs`)
carries the cron and the queue trigger; `next.config.ts` has `serverExternalPackages`.

**The cutover switch is `NODEHUB_ORIGIN_URL`.** While it is set (Vercel Production env),
`proxy.ts` forwards `/api/*` and `/widget.js` to the Worker and server reads go to the
Worker origin; Vercel cron requests are forwarded too and refused there, so nothing runs
against Turso. Removing it (and redeploying) makes `proxy.ts` pass those paths to the
route handlers above, and `app/(workspace)/origin-read.ts` reads the BFF in-process.

The original notes follow for reference.

### Original wiring notes

Nothing here is placed where Vercel picks it up on its own: a root `api/` directory is not
used by the Next.js framework preset, and on the current Vite deployment it would ship
Functions shadowed by `middleware.ts`. The Next.js branch adds four route files and config:

```ts
// app/api/[...path]/route.ts
export { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } from "../../../server/vercel/bff-route.mjs";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// app/widget.js/route.ts   (the public dispenser loader, same handler)
export { GET, HEAD } from "../../server/vercel/bff-route.mjs";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// app/api/vercel/cron/automation/route.ts
export { GET } from "../../../../../server/vercel/cron-route.mjs";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;   // cron does refresh + dispatch; the Worker had more headroom

// app/api/vercel/queue/automation/route.ts
export { POST } from "../../../../../server/vercel/queue-route.mjs";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;   // >= QUEUE_VISIBILITY_TIMEOUT_SECONDS (300)
```

Segment config (`runtime`, `dynamic`, `maxDuration`) must be written in each route file;
Next.js reads it statically and does not follow re-exports for it. The specific
`app/api/vercel/...` routes take precedence over the catch-all.

`vercel.json` (or `vercel.ts`) additions:

```json
{
  "crons": [{ "path": "/api/vercel/cron/automation", "schedule": "*/15 * * * *" }],
  "functions": {
    "app/api/vercel/queue/automation/route.ts": {
      "experimentalTriggers": [{ "type": "queue/v2beta", "topic": "nodehub-automation" }]
    }
  }
}
```

`next.config.ts`: `serverExternalPackages: ["@libsql/client", "libsql"]`, so the native
local-file client is not bundled (the remote path only needs `@libsql/hrana-client`).

Proxy / middleware: today `middleware.ts` rewrites every `/api/*` and `/widget.js` request to
the Worker. When the backend moves, that rewrite has to stop for those paths (or the Next.js
`proxy.ts` must not match them), otherwise the route handlers above never run. The cutover can
keep the rewrite and flip it by environment, for example proxy only when `NODEHUB_ORIGIN_URL`
is set.

Cron needs a Vercel plan that allows a 15-minute schedule (Pro). Cron requests go to the
production deployment and the cron handler does not check the host, so they are not affected
by the 421 canonical-host rule; the BFF route is.

## Running locally against a libSQL file

```bash
export TURSO_DATABASE_URL=file:./.data/nodehub-vercel.db
export NODEHUB_STORAGE_KEY=$(openssl rand -hex 32)   # keep it with the file
npm run libsql:migrate                 # dry run: lists all migrations as pending
npm run libsql:migrate -- --apply      # creates the file, applies every migration
npm run dev:vercel                     # BFF on http://127.0.0.1:8787, fixture mode by default
npm run dev                            # Vite proxies /api to it
```

`dev:vercel` uses an in-process, non-durable queue that delivers after the requested delay
(capped at 60 s) with the same retry directive, and serves the cron at `GET /__cron` with the
bearer check (it prints a generated secret, never one from the environment). Set
`BFF_MODE=live` for the provider, as with `npm run dev:bff:live`.

## Moving the data (when approved)

1. `npx wrangler d1 export nodehub-production --remote --output nodehub.sql` (read-only).
2. Create the Turso database and import the dump (`turso db shell <db> < nodehub.sql`, or
   `turso db import` for a SQLite file). The dump carries `d1_migrations`.
3. `TURSO_DATABASE_URL=... TURSO_AUTH_TOKEN=... npm run libsql:migrate` should then report
   nothing pending; it uses wrangler's ledger table and only applies files D1 never saw.

## Tests

- `server/storage/libsql-d1.test.mjs`: the adapter on a real local libSQL engine and over the
  real Hrana batch/condition code (a node:sqlite-backed stream stands in for Turso).
- `server/storage/libsql-d1-suites.serial.mjs` (`npm run test:libsql`, run after `test:bff` so it never competes with timing tests): re-runs every suite built on the node:sqlite
  shim (store suites, `d1-sqlite-integration`, `d1-cross-isolate`, BFF suites) with
  `NODEHUB_TEST_D1_BACKEND=libsql`, so the same tests exercise the same SQL on libSQL. Two
  shim-internals tests are excluded and named in that file.
- `server/vercel-runtime.test.mjs`: request boundary, cron auth, every queue disposition,
  dead-lettering, producer, entry points, the production shape booting the real BFF, and a
  wallet sign-in persisted to libSQL and read back by a fresh runtime.
- `server/vercel-production-config.test.mjs`, `scripts/libsql-migrate.test.mjs`,
  `scripts/vercel-runtime-local.test.mjs`.

## Not yet equivalent

Features gated on `NODEHUB_DEPLOYMENT === "cloudflare-workers"` stay **off** on
`vercel-functions` (they fail closed) until each gate is reviewed for the new shape:

- `server/bff.mjs` `hostedMessagingEnabled` (production sets `NODEHUB_REVIEWED_MESSAGING=1`, so
  reviewed messaging would be off on Vercel);
- `server/stripe-billing.mjs` live billing readiness (production billing is disabled today);
- `server/community-production-executor.mjs`;
- `server/owner-manual-production-worker.mjs`, `server/owner-beta-ocr-api.mjs` (also need a
  second D1 binding, `BETA_PROOF_DB`, with no Vercel equivalent yet);
- `server/beta-policy.mjs` restricted-release safety set.

Also to confirm against a real Turso database before cutover: `PRAGMA foreign_keys = ON` per
Hrana stream (the adapter's tests prove the step program, not Turso's server), and Vercel
Queues delivery/latency for delayed messages.

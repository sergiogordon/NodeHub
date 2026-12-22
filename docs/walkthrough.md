# Code tour

A reading order for the NodeHub source. Each stop names the file, what it does, and what to notice. About two hours covers all of it; the first four stops give the whole shape in twenty minutes.

## The idea in one paragraph

An operator's Unetwork account data lives at the Unetwork provider. NodeHub does not copy it. A Next.js app on Vercel serves the pages and a single backend handler (the BFF) that reads the provider on the operator's behalf, using a session the server holds. NodeHub keeps only its own state in Turso: sessions, settings, the audit log, License Pass, messaging queues. Anything that writes to the provider is gated, audited and, for the agent, approved by the operator first.

## Stops

### 1. How a request gets in

| File | What to notice |
| --- | --- |
| [`vercel.json`](../vercel.json) | The whole platform config: Next.js framework, a `*/15` cron, and a queue trigger on topic `nodehub-automation`. |
| [`next.config.ts`](../next.config.ts) | `cacheComponents` turns on Partial Prerendering. Security headers come from `scripts/vercel-config.mjs`. |
| [`proxy.ts`](../proxy.ts) | Next.js 16's name for middleware. Gives every document a fresh CSP nonce. Static shells cannot carry a nonce, so their constant inline scripts are allowed by hash. |
| [`app/layout.tsx`](../app/layout.tsx) | The empty `RequestTime` hole that keeps pages as a static shell plus a per-request resume. |
| [`app/api/[...path]/route.ts`](../app/api/%5B...path%5D/route.ts) | One catch-all route for the entire `/api/*` surface. It only forwards to `server/vercel/`. |

### 2. The pages

| File | What to notice |
| --- | --- |
| [`app/page.tsx`](../app/page.tsx) | The landing page, server-rendered. Demo buttons and the signed-in redirect are small client islands. |
| [`app/(workspace)/layout.tsx`](../app/%28workspace%29/layout.tsx) | One layout for every dashboard route. The client workspace mounts here and stays mounted between pages. |
| [`app/(workspace)/overview/page.tsx`](../app/%28workspace%29/overview/page.tsx) | A page is almost empty: it names the API reads to stream in. |
| [`app/(workspace)/server-reads.tsx`](../app/%28workspace%29/server-reads.tsx) and [`origin-read.ts`](../app/%28workspace%29/origin-read.ts) | The visitor's own data is read on the server and streamed into the HTML behind the prerendered frame. |
| [`src/lib/session-read-cache.ts`](../src/lib/session-read-cache.ts) | The browser-side half: take the streamed body instead of requesting the route again. |
| [`src/App.tsx`](../src/App.tsx) | The client workspace: sign-in, shell and every page, with secondary workspaces loaded lazily. |

### 3. The backend

| File | What to notice |
| --- | --- |
| [`server/vercel/entry.mjs`](../server/vercel/entry.mjs) | Three handlers (`bff`, `cron`, `queue`) plus the agent gateway. The runtime is built once per Function instance and rebuilt if building failed, so a transient database error is not cached. |
| [`server/runtime/vercel-runtime.mjs`](../server/runtime/vercel-runtime.mjs) | Gives the BFF a database and a queue, and implements cron auth, canonical-host enforcement and queue retry rules. |
| [`server/bff.mjs`](../server/bff.mjs) | The request handler, about 5,000 lines: do not read it top to bottom. `configFromEnv` reads configuration, `createBffRequestHandler` builds the stores and routes, and `durableBffRequestHandler` near its end brackets each request with hydrate, handle, flush. `automation.scheduled()` and `automation.process()` below it are the cron and queue entry points. |
| [`server/route-registry.mjs`](../server/route-registry.mjs) | Every upstream route is disabled until a captured response proves its shape. Unknown routes cannot be proxied by accident. |
| [`server/production-config.mjs`](../server/production-config.mjs) | Refuses to start a public deployment without durable storage and the right secrets. |

### 4. Storage

| File | What to notice |
| --- | --- |
| [`server/storage/contract.mjs`](../server/storage/contract.mjs) | The contract: synchronous reads and writes in memory, with `hydrate()` and `flush()` owned by the request boundary. A response never returns before its writes land. |
| [`server/storage/libsql-d1.mjs`](../server/storage/libsql-d1.mjs) | Turso behind the D1 API. Foreign keys are switched on per connection, batches are transactions, `undefined` bindings are refused. |
| [`migrations/`](../migrations/) | Numbered SQL files, applied by `npm run libsql:migrate`. Applied files are never edited. |
| [`server/storage/cloudflare-crypto.mjs`](../server/storage/cloudflare-crypto.mjs) | Encryption of provider tokens at rest, with the record identity bound in as authenticated data so a ciphertext cannot be replayed into another row. |

### 5. The product features

| Area | Where to look |
| --- | --- |
| License Pass | [`server/license-pass.mjs`](../server/license-pass.mjs) (routes and admission), [`app/widget.js/route.ts`](../app/widget.js/route.ts) (the embeddable loader), [`public/docs/license-pass.md`](../public/docs/license-pass.md) (the public contract), [`docs/features/license-pass/`](features/license-pass/). |
| Messages and replies | `server/message-*.mjs`, `server/license-messaging.mjs`, `server/support-*.mjs`, [`docs/features/messages/`](features/messages/). Sends are previewed, then confirmed. |
| Background automation | `automation.scheduled()` and `automation.process()` at the end of `server/bff.mjs`, reached from `app/api/vercel/cron/` and `app/api/vercel/queue/`. |
| The agent | `agent/agent.ts`, `agent/lib/tiers.ts`, `agent/lib/approval.ts` and `agent/instructions.md` in the private `sergiogordon/nodehub-agent` repository, and the server side in [`server/agent/`](../server/agent/). |

The agent source snapshot under [agents/nodehub](../agents/nodehub) supports contract checks and a standalone evaluation job. Run `npm ci` and `npm run eval:offline` there. The [evaluation guide](../agents/nodehub/README.md) explains how the real-model and scripted runs differ.

### 6. How it is checked

| File | What to notice |
| --- | --- |
| [`package.json`](../package.json) | `npm run verify` chains lint, both builds, tests, and the audits. |
| `server/contract-audit.mjs`, `server/secret-scan.mjs`, `server/client-artifact-audit.mjs`, `server/bundle-audit.mjs` | Repository-specific audits: API contracts, credential patterns in app, src and both browser builds, forbidden things in the client bundle, bundle size. |
| [`.github/workflows/verify.yml`](../.github/workflows/verify.yml) | Builds Vite and Next.js, tests the backend and checks both browser bundles. The external bundle audit runs on pushes and full-ci requests. |
| `scripts/next-static-shell.test.mjs` | Checks every prerendered shell against the CSP hash list after each build. |

## Decisions worth explaining

- **One handler, several hosts.** The same BFF ran under Node and Cloudflare Workers before Vercel. The runtime adapters in `server/runtime/` keep host details out of the application code, which is why the migration was a wiring change.
- **Do not store the provider's data.** It stays at the provider and is read per request. NodeHub's database holds only what NodeHub owns.
- **Deny by default.** Routes, agent tools and write paths start disabled and are enabled by evidence or an explicit tier.
- **Durable before responding.** Serverless instances can be recycled right after a response, so writes are awaited before the response goes out.
- **Frozen rollback.** The Cloudflare Worker and D1 are kept, frozen, as a rollback path ([cutover record](architecture/vercel-backend-migration.md)).

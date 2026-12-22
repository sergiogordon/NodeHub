# NodeHub

NodeHub is an operator dashboard for Unetwork node licenses. An operator signs in with a wallet signature and sees rewards, licenses, nodes and messages in one place. NodeHub also runs **License Pass**, an embeddable widget that hands a website visitor a lease code for one of the operator's licenses.

Production: **https://manage.unetworknodes.io**. The landing page has an "Explore the demo" button that opens the dashboard on repository fixtures, with no wallet needed. Demo data is always labelled as demo data. The signed-in dashboard never shows synthetic balances, earnings or activity.

## Try the agent

Choose **Explore the demo**, then **Ask NodeHub** in the lower corner. On a phone, tap the chat icon. Ask about the active fleet or weekly rewards, then review a sample reply. Try both declining and simulating approval. The guided tour reads the same synthetic dashboard summary as the workspace. It never calls a model, sends messages or changes leases.

Signed-in operators with agent access use the live Eve conversation in the same panel. See the [agent architecture](docs/architecture/eve-agent.md) for tools, approval and delivery.

## How it works

```
Browser
  │
  ▼
Next.js 16 on Vercel ──── app/        pages, layouts, API route files
  │   proxy.ts                        per-request CSP nonce, API forwarding
  │
  ▼
Backend-for-frontend ──── server/     one request handler for every /api/* call
  │                                   (server/bff.mjs, hosted by server/vercel/)
  ├──► Unetwork API                   the operator's data, read per request, never stored
  └──► Turso (libSQL)                 NodeHub's own state: sessions, settings, audit log,
                                      License Pass, messaging queues
```

- The browser never calls the Unetwork API. The server holds the operator's provider session and the browser only holds a NodeHub cookie.
- The UI in `src/` is a React workspace. Next.js prerenders its frame and streams the first reads into the HTML, then the client takes over.
- A Vercel Cron job (every 15 minutes) and a Vercel Queues consumer run the background automation: reward review, message triage, community replies and License Pass maintenance.
- The NodeHub agent lives in its own private repository, `sergiogordon/nodehub-agent`, and deploys as the separate Vercel project `nodehub-agent`: a chat agent that can read an operator's account and, with the operator's approval, send replies or end inactive leases.

The [code tour](docs/walkthrough.md) walks through these pieces in reading order.

## Repository layout

| Path | What is in it |
| --- | --- |
| `app/` | Next.js App Router: pages, the shared workspace layout, and the API route files that hand requests to `server/`. |
| `src/` | The React workspace: components, client libraries, styles. Shared by the Next.js app and the Vite dev entry. |
| `server/` | The backend: request handler, route registry, provider clients, storage adapters (`storage/`), runtime adapters (`runtime/`, `vercel/`), and the audit tools run by `npm run verify`. Tests sit next to the code they cover. |
| `migrations/` | Numbered SQL migrations for NodeHub's database. Applied migrations are never edited. |
| `scripts/` | Build, release, benchmark and browser-check scripts, plus their tests. |
| `docs/` | Architecture, feature, security and operations documentation. Start at [docs/README.md](docs/README.md). |
| `public/` | Static files: `robots.txt`, `sitemap.xml`, `llms.txt`, public docs, landing assets. |
| `support/knowledge/` | Reviewed knowledge packs used by the support assistant. |
| `deploy/`, `wrangler.jsonc`, `index.html`, `vite.config.ts` | The earlier Node and Cloudflare Workers profiles, kept as a frozen rollback. See [docs/architecture/cloudflare-migration.md](docs/architecture/cloudflare-migration.md). |
| `proxy.ts`, `next.config.ts`, `vercel.json` | Next.js and Vercel configuration at the root, where those tools look for it. |

## Run it locally

Requires Node.js 24.

```bash
npm install
```

**Next.js app on demo data** (the production framework with a fixture backend). Run these in order, the first in its own terminal:

```bash
UNETWORK_ALLOWED_ORIGINS=http://localhost:3100,http://127.0.0.1:8787 npm run dev:bff:demo
```

```bash
npm run build:next
```

```bash
TZ=UTC NODEHUB_ORIGIN_URL=http://127.0.0.1:8787 NODEHUB_ORIGIN_SECRET=local-dev-only npm run start:next -- -p 3100
```

Open http://localhost:3100. The local backend listens on port 8787; `NODEHUB_ORIGIN_URL` makes `proxy.ts` forward `/api` to it.

With both servers running and Playwright Chromium installed, run `node scripts/agent-demo-browser.mjs` to check the tour at four screen widths. Set `CHROMIUM_PATH` to use a system Chromium executable.

For hot reload use `npm run dev:next` (port 3000, add `http://localhost:3000` to `UNETWORK_ALLOWED_ORIGINS`).

**Vite app with a live Unetwork session** (two terminals):

```bash
npm run dev:bff:live
```

```bash
npm run dev
```

Open http://localhost:5173 in a browser with a wallet extension and choose **Sign in with wallet**. The wallet only signs an authentication message; no spending or transfer is requested.

## Quality gate

```bash
npm run verify
```

This runs lint, the Vite and Next.js builds, the unit and integration tests, an API contract audit, a secret scan, client and bundle audits, and a canary against the public site. Tests use synthetic provider responses, so a green run does not prove live sign-in or provider behaviour.

Individual checks: `npm run lint`, `npm run typecheck`, `npm test`.

## Deployment

Pushes to `main` build a Vercel production deployment, but nothing goes live until that deployment is promoted. Cron, queue, the API and the pages all ship in the one Vercel project. How the runtime is wired is in [docs/architecture/vercel-runtime.md](docs/architecture/vercel-runtime.md); the cutover record and rollback order are in [docs/architecture/vercel-backend-migration.md](docs/architecture/vercel-backend-migration.md).

## Documentation

- [Code tour](docs/walkthrough.md): where to start reading and what each part does.
- [Documentation index](docs/README.md): architecture, features, security, operations, Unetwork API notes.
- [AGENTS.md](AGENTS.md): working rules for coding agents on this repository.

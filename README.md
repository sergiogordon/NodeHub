# NodeHub

NodeHub is the operator dashboard I built to run Unetwork node licenses day to day. An operator signs in with a wallet signature and sees rewards, licenses, nodes and messages in one place. NodeHub also runs **License Pass**, an embeddable widget that hands a website visitor a lease code for one of the operator's licenses, and background automation for reward review, message triage, community (ULO) replies and License Pass maintenance. On top of that sits **Ask NodeHub**, a chat agent built on Vercel's [Eve](https://eve.dev) framework that answers questions about the operator's account and prepares actions for the operator to approve.

Production: **https://manage.unetworknodes.io**. The landing page has an "Explore the demo" button that opens the dashboard on repository fixtures, with no wallet needed. Demo data is always labelled as demo data. The signed-in dashboard never shows synthetic balances, earnings or activity.

## What this repository covers

| Area | What NodeHub does |
| --- | --- |
| Dashboard | Rewards, licenses, nodes, fleet performance, statistics and messages for the signed-in operator, read from the Unetwork API per request. |
| License Pass | Embeddable dispenser (`/widget.js`), wallet inventory, bulk create and revoke, reissue and rollout controls. |
| Messaging | Reviewed single-thread replies, AI drafting on Vercel AI Gateway, reply queues and triage. |
| Community Manager | ULO community broadcasts, drafting and delivery recovery. |
| Automation | A Vercel Cron job every 15 minutes and a Vercel Queues consumer (`nodehub-automation`) run reward review, message triage, community replies and License Pass maintenance, with run budgets, dead-lettering and failure alerts. |
| Ask NodeHub | The chat panel, the authenticated gateway to the agent, and the narrow API the agent calls back into. The agent itself is deployed from a separate repository (below). |

## Architecture

```mermaid
flowchart LR
  B["Operator's browser<br/>(wallet sign-in)"]
  subgraph NH["NodeHub, Vercel project: nodehub (this repo)"]
    N["Next.js 16<br/>app/, proxy.ts"]
    BFF["Backend-for-frontend<br/>server/bff.mjs"]
    G["Agent gateway<br/>app/eve/v1, server/agent/gateway.mjs"]
    S["Agent API<br/>/api/agent/v1, server/agent/service.mjs"]
    C["Cron + Queues<br/>background automation"]
  end
  U["Unetwork API"]
  T[("Turso (libSQL)<br/>sessions, settings, audit log,<br/>License Pass, queues, action ledger")]
  subgraph AG["nodehub-agent, Vercel project: nodehub-agent (separate repo)"]
    E["Eve agent<br/>typed tools only"]
    M["Vercel AI Gateway<br/>zero data retention"]
  end

  B -- "session cookie" --> N --> BFF
  BFF --> U
  BFF --> T
  C --> U
  C --> T
  B -- "Ask NodeHub panel" --> G
  G -- "Vercel OIDC + resolved owner<br/>(cookie stops here)" --> E
  E --> M
  E -- "Vercel OIDC<br/>POST /api/agent/v1/*" --> S
  S --> BFF
```

- The browser never calls the Unetwork API. The server holds the operator's provider session and the browser only holds a NodeHub cookie.
- The UI in `src/` is a React workspace. Next.js prerenders its frame and streams the first reads into the HTML, then the client takes over.
- Cron, queue, the API and the pages all ship in the one Vercel project `nodehub`. How the runtime is wired is in [docs/architecture/vercel-runtime.md](docs/architecture/vercel-runtime.md).
- The earlier Node and Cloudflare Workers profiles are kept as a frozen rollback. See [docs/architecture/cloudflare-migration.md](docs/architecture/cloudflare-migration.md).

The [code tour](docs/walkthrough.md) walks through these pieces in reading order.

## Why the agent lives in a separate repository

The NodeHub agent is deployed from its own repository, `sergiogordon/nodehub-agent`, as its own Vercel project, `nodehub-agent`. That separation is a deliberate security boundary between the model-driven agent and NodeHub's data plane.

- **Secrets stay on the NodeHub side.** In a shared project, the agent's functions could read NodeHub's database token, storage key and automation secrets. Separately, it holds none of them: no cookie, no Unetwork token, no database token and no storage key. It reaches NodeHub data only through one helper that calls a narrow, versioned API, `/api/agent/v1/*`.
- **Identity is proven both ways with Vercel OIDC.** Only NodeHub's production deployment can open or continue a conversation with the agent, and only the agent project's production deployment can call back into NodeHub. The browser's session cookie stops at NodeHub's gateway.
- **NodeHub decides who the owner is.** The account comes from the session NodeHub resolved, never from the model, a client field or a header a browser can set. A conversation is bound once, to the owner whose browser opened it.
- **Least privilege.** The agent has no shell, file, web or search tools. Its typed tools are everything it can do, every tool has a declared approval tier, and a tool with no tier is denied. Reads go through a fixed catalogue of existing GET routes, with limits counted per owner.
- **Independent release and spend.** The agent can be upgraded or rolled back without touching NodeHub's production config, cron or queue trigger, and an AI Gateway project budget covers the agent alone.

This repository keeps a source snapshot of the agent under [`agents/nodehub`](agents/nodehub) so CI can typecheck it and run its evaluations against the NodeHub contract. The deployed agent is built from the separate repository.

## Ask NodeHub (the Eve agent)

Ask NodeHub is the chat panel in the lower corner of the dashboard. Signed-in operators with agent access talk to the live Eve agent there. It can:

- **Answer questions** about the account: overview, licenses and their history, fleet performance, statistics, rewards and allocations, withdrawals, messages and conversations, License Pass, and automation status.
- **Prepare replies** to license users. The exact text, recipient and conversation state are stored in NodeHub first.
- **Find inactive licenses** and, with approval, end their leases, using the same lease-end call the Licenses page uses.

Anything that sends a message or ends a lease follows one path: **prepare, approve, execute once, read back**.

1. A prepare tool saves the proposal in NodeHub's action ledger. Nothing leaves yet.
2. The operator sees an approval card read from NodeHub. For lease ends, the operator types the phrase shown on the card.
3. Approval is recorded with the operator's own cookie and exact Origin. The agent's credential cannot record an approval.
4. NodeHub claims the action once and sends it through the existing durable outbox. An uncertain send is only read back, never repeated.

Message text from license users is treated as untrusted, and the panel renders no links, images or HTML. Models run through Vercel AI Gateway with zero data retention and a cross-provider fallback, and each session stops at a cost or token budget. The agent is off unless switched on, and only for listed accounts. Writes have their own switch.

**Try it without a wallet:** choose **Explore the demo**, then **Ask NodeHub** (on a phone, tap the chat icon). Ask about the active fleet or weekly rewards, then review a sample reply and try both declining and simulating approval. The guided tour reads the same synthetic dashboard summary as the workspace. It never calls a model, sends messages or changes leases.

Details on tools, isolation, approval and delivery are in the [agent architecture](docs/architecture/eve-agent.md).

## Repository layout

| Path | What is in it |
| --- | --- |
| `app/` | Next.js App Router: pages, the shared workspace layout, the Ask NodeHub panel and gateway, and the API route files that hand requests to `server/`. |
| `src/` | The React workspace: components, client libraries, styles. Shared by the Next.js app and the Vite dev entry. |
| `server/` | The backend: request handler, route registry, provider clients, agent gateway and service, storage adapters (`storage/`), runtime adapters (`runtime/`, `vercel/`), and the audit tools run by `npm run verify`. Tests sit next to the code they cover. |
| `agents/nodehub/` | Source snapshot of the Eve agent for contract checks and evaluations. |
| `migrations/` | Numbered SQL migrations for NodeHub's database. Applied migrations are never edited. |
| `scripts/` | Build, release, benchmark and browser-check scripts, plus their tests. |
| `docs/` | Architecture, feature, security and operations documentation. Start at [docs/README.md](docs/README.md). |
| `public/` | Static files: `robots.txt`, `sitemap.xml`, `llms.txt`, public docs, landing assets. |
| `support/knowledge/` | Reviewed knowledge packs used by the support assistant. |
| `deploy/`, `wrangler.jsonc`, `index.html`, `vite.config.ts` | The earlier Node and Cloudflare Workers profiles, kept as a frozen rollback. |
| `proxy.ts`, `next.config.ts`, `vercel.json` | Next.js and Vercel configuration at the root, where those tools look for it. |

## Run it locally

Requires Node.js 24.

```bash
npm install
```

**Next.js app on demo data**

```bash
npm run build:next
node scripts/agent-demo-server.mjs
```

Open http://localhost:3100. This local server runs the built Next.js app and the synthetic API on one loopback origin so entering and exiting the demo both work. It requires no wallet, deployment credentials or AI Gateway key.

With the server running and Playwright Chromium installed, run `node scripts/agent-demo-browser.mjs` in another terminal to check the tour at four screen widths. Set `CHROMIUM_PATH` to use a system Chromium executable.

For hot reload, start `UNETWORK_ALLOWED_ORIGINS=http://localhost:3000,http://127.0.0.1:8787 npm run dev:bff:demo` in another terminal and run `npm run dev:next`. Use the single-origin server above for complete demo session checks.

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

This runs lint, the Vite and Next.js builds, the unit and integration tests, an API contract audit, a secret scan, client and bundle audits, and a canary against the public site. Tests use synthetic provider responses, so a green run does not prove live sign-in or provider behaviour. CI also typechecks the agent snapshot and runs its Eve evaluations with a scripted model on synthetic accounts.

Individual checks: `npm run lint`, `npm run typecheck`, `npm test`.

## Deployment

Pushes to `main` build a Vercel production deployment, but nothing goes live until that deployment is promoted. The agent is deployed separately from `sergiogordon/nodehub-agent`. The cutover record and rollback order are in [docs/architecture/vercel-backend-migration.md](docs/architecture/vercel-backend-migration.md).

## Documentation

- [Code tour](docs/walkthrough.md): where to start reading and what each part does.
- [Documentation index](docs/README.md): architecture, features, security, operations, Unetwork API notes.
- [NodeHub agent](docs/architecture/eve-agent.md): the Eve agent, its isolation rules and approval flow.
- [AGENTS.md](AGENTS.md): working rules for coding agents on this repository.

# NodeHub agent on eve and AI Gateway: plan

Status: phases 0 to 2 are built; see [NodeHub agent](eve-agent.md) for how it works now. This plan is kept for the later phases. Two things changed while building: every action is approved in the signed-in browser (not only tier 3), and there is no separate inbox subagent, because the one tool that can act always needs that approval.

Goal: one agent that can answer anything about Serg's NodeHub account (licenses, leases,
messages, insights, rewards, License Pass) and carry out NodeHub actions for Serg, from the
NodeHub UI on desktop or phone.

## The short version

1. Run the agent as its **own Vercel project, `nodehub-agent`**, first from this repository (it has since moved to the private `nodehub-agent` repository). Serve it at
   `manage.unetworknodes.io/eve/v1/*` through a small authenticated gateway route in NodeHub.
2. The agent never gets a cookie, uNetwork token, database token or storage key. It calls a
   **new, narrow `/api/agent/v1` API** on NodeHub, authenticated with Vercel OIDC. NodeHub keeps
   every ownership check and does the upstream work.
3. Every write goes through one durable **action ledger**: prepare, approve, execute once, read
   back. Approval strength depends on the action. Leases, mass sends and settings need a click in
   the signed-in NodeHub browser session, which the agent cannot produce itself.
4. Ship **read-only first**, then message replies, then leases and License Pass, then broadcast
   and a scheduled brief. Broader autonomy comes last, from evidence.
5. Models go through AI Gateway with a project budget, a per-session cost stop, zero data
   retention and a cross-provider fallback.

## What was checked

| Claim | How | Result |
| --- | --- | --- |
| eve version | npm registry | 1.3.0. 1.0.0 shipped 2026-11-15; two minors since. Pin exactly. |
| Runtime fit | eve peer dependencies | Needs Node 24+, Next 16, React 19, `ai` 7. NodeHub has the first three; `ai` is new. |
| Install | npm dry run on a copy of the lockfile | **Fails**: eve wants Vite 8.3, NodeHub has 6.4.6. Resolves with an `overrides` entry `"eve": { "vite": "$vite" }`, or by moving to Vite 8. |
| Same-project hosting | Vercel Services docs, `vercel.json` | Conflict risk: Services reject top-level `framework`, `buildCommand` and `functions`. NodeHub uses all three, and `functions` holds the production queue trigger. |
| Background identity | `requireTenantSession` in `server/wallet-session.mjs` | Works with no browser, using Serg's newest unexpired NodeHub session. Already used by cron and the Grok routes. |
| Owner writes in production | `server/bff.mjs:1443`, `:1903`, `:1915` | Ending a lease is allowed. Extend, lease settings and alias are closed on the owner routes because `providerWritesOptedIn` needs a non-production loopback host. |
| Luna drafting | `server/support-ai-settings.mjs:7` | The pricing review window ended 2026-11-01, so the code refuses model drafts. Not checked live. |
| AI Gateway | CLI and usage API, read-only | No budgets set. One request in 30 days, on a different project. |
| Production flags | Vercel env variable **names** only | Values were not read. `NODEHUB_GROK_BOT_HMAC_SECRET` is present. `NODEHUB_LICENSE_PASS_ADMIN_TOOLS_ENABLED` and `GROK_STALE_REVOKE_EXECUTE_ENABLED` are absent, so those features should be off. |

## Architecture

```
Browser (NodeHub UI, desktop or phone)
   | same-origin, session cookie
   v
NodeHub  app/eve/v1/[...path]  (gateway)        nodehub-agent  (eve, own Vercel project)
   1. resolve the session in-process               - instructions, skills, typed tools
   2. owner allowlist, Origin check                - AI Gateway through project OIDC
   3. session belongs to this tenant?              - Vercel Workflow: durable turns
   4. drop the cookie, add OIDC + assertion  ----> - no shell, no web fetch, no secrets
                                                     |
NodeHub  /api/agent/v1/*  <--- Vercel OIDC ----------+
   - tenant comes from the stored session record, never from the request body
   - reads: existing typed adapters
   - writes: action ledger, then existing command services
   - Turso, storage key and uNetwork session stay here
```

### Why a separate project

- **Secrets.** In a shared project the agent's functions could read `TURSO_AUTH_TOKEN`,
  `NODEHUB_STORAGE_KEY_NEXT` and the Grok secret. Separately, it holds none of them.
- **Production safety.** `vercel.json`, the `*/15` cron and the queue trigger do not change.
- **Release speed.** eve is six days past 1.0. It can be upgraded or rolled back alone.
- **Spend.** A Gateway project budget then covers the agent and nothing else.

Cost of this choice: a gateway route, and an API that must stay backward compatible because a
parked eve session can outlive a NodeHub release. Version the path (`/v1`) and only add to it.

The alternative is `withEve` in `next.config.ts`. It is less code but shares secrets and runs
into the Services conflict above. Do not start there.

### Repository layout

```
nodehub-agent repo root            # was agents/nodehub; Vercel root directory of nodehub-agent
  agent/agent.ts                # model, limits, agent-wide approval policy
  agent/instructions.md
  agent/channels/eve.ts
  agent/tools/*.ts
  agent/skills/*.md             # reply style, lease triage, reward investigation
  agent/subagents/inbox/        # reads untrusted messages; no write tools
  agent/schedules/brief.ts
  evals/
app/eve/v1/[...path]/route.ts   # gateway
server/agent/*.mjs              # API, ledger, grants, OIDC verification
migrations/0066_agent.sql       # next free number at the time
```

The chat UI imports only `eve/react`, so the root package needs eve plus the `overrides` entry.
Exclude `/eve/` from the document matcher in `proxy.ts`. The CSP already allows same-origin
streaming.

## Identity

| Step | Rule |
| --- | --- |
| Who may use it | Tenant owner only, on `NODEHUB_AGENT_TENANT_IDS`. Start with Serg's tenant. |
| Opt-in | Serg creates an **agent grant** in Settings while signed in: scopes, expiry, revoke. No grant means no access. |
| Browser to agent | The gateway resolves the cookie, then sends a 60-second assertion (tenant, user, eve session). Cookies stop at NodeHub. |
| Session ownership | eve does not check who may use a session ID. The gateway records `eve_session_id -> tenant` and returns 404 to anyone else. |
| Agent to NodeHub | Vercel OIDC. NodeHub checks issuer, team, project ID and `environment=production`. No shared secret to rotate. |
| Acting for Serg | NodeHub uses `requireTenantSession(tenant)` and `tenantConfirmationSessionKey`, the pattern in `ulo-reply-automation.mjs`. |

**Hard limit:** the agent cannot sign in to uNetwork, because sign-in needs Serg's wallet
signature. It works while a NodeHub session is alive: 8 hours by default, 30 days with "remember
this device". When that ends, it says so and links to sign-in.

The Grok bot keeps its own secret and routes. Single-use queue rows and compare-and-set writes
stop the two from acting twice on the same item.

## Approval tiers

| Tier | Examples | Who must approve |
| --- | --- | --- |
| 0 Read | Anything that only reads | Nobody. Rate limited. |
| 1 Local | Save a draft, reward-review notes, reject a queued draft | Nobody. Audited. |
| 2 One recipient | Send one reply, approve one ULO draft, rename one license | Card in the agent panel: `always()` |
| 3 Money, mass, or hard to undo | End or extend a lease, broadcast, License Pass create/open/activate/terms, wallet defaults, autosend preferences | **Click in the signed-in NodeHub browser.** Ending a lease keeps the typed `REVOKE LEASE`. |
| 4 Never | Sign-in, API keys and tokens, Stripe payment, storage re-key, operator bearer routes, its own grant or limits | Not exposed as a tool |

The agent-wide `approval` policy in `agent.ts` denies any tool without a declared tier, so a new
tool starts closed.

### The action ledger

The model calls `prepare_*`. NodeHub validates it, rechecks ownership, and stores the exact
payload and a server-written summary. The model then calls `execute_action` with only the action
ID, digest and summary.

1. The approval policy fetches the stored action and **denies the call if the digest or summary
   differs**. What Serg reads on the card is what will run.
2. Tier 3 adds `POST /api/agent/v1/actions/:id/approve` with the cookie and exact Origin. NodeHub
   refuses to execute until that row exists.
3. Execution claims the row by compare-and-set: `prepared -> approved -> executing ->
   verified | unconfirmed | failed`. The action ID is the idempotency key.
4. `unconfirmed` is only ever read back, never resent. eve can repeat a call after a crash and the
   model can ask again, so this has to live in NodeHub.

New tables: `agent_grants`, `agent_sessions`, `agent_actions`, `agent_usage`. New types go in
`AUDIT_METADATA_FIELDS`, with an actor (`owner` or `agent`), which today's audit rows lack.

This also fixes a current weakness: several previews (lease end, alias, broadcast) live in one
instance's memory, so a confirm that lands on another Vercel instance can fail with 409.

## What it can do

| Area | Ask | Act | Today |
| --- | --- | --- | --- |
| Licenses | Inventory, search, groups, history, evaluate (quota: 2 per license per day) | Alias | Alias closed on the owner route in production |
| | | Group membership | Closed in source: request body unverified |
| Leases | Status, expiry, stale, pending rewards | End | Available; preview must become durable |
| | | Extend | Durable service exists; reachable only through the Grok route |
| | | Lease settings, request | Closed: effect unverified |
| Messages | Inbox, threads, ULO queue, drafts | Send a reply; approve, edit or reject a ULO draft | Available; durable outbox |
| Broadcast | Audience, status | Draft and send | Use the durable Grok draft path, not the in-memory dashboard confirm |
| Insights and rewards | Summary, allocations, daily earnings, fleet, per-license, withdrawals, bridge | Reward-review notes | Reads available. No claim, withdraw or bridge write exists in NodeHub |
| License Pass | Passes, activity, pool | Configure, publish, open, close, pool, activate, bulk create | Depends on the freeze and issuing flags |
| Luna knowledge | Search policies and guides | Draft knowledge edits | Available |
| Community | Audience, plans | Draft, review, pause | No delivery on Vercel |
| Account | Status, plan, usage | Wallet defaults, automation preferences | Available (tier 3) |
| Billing | Status, invoices | None; links to Billing | Payment stays with Serg |

So "all actions" means everything NodeHub itself can do. KYC, bank, withdrawal, claim and bridge
transfers need NodeHub features and upstream verification first; the agent will say so plainly.

Build roughly 25 purpose-built tools, not one generic "call the API" tool. Mark License Pass and
community tools `deferred: true` to keep the prompt small.

## Prompt injection

License holders write the messages, so message text is hostile input.

- The `inbox` subagent reads raw threads and returns structured fields. It has no write tools.
  Every write tool sets `availableInSubagents: false`.
- `defaultTools: false`: no shell, files, web fetch or web search. There is no path out except
  NodeHub actions.
- Recipients come from the stored conversation, never from model text.
- Replies reuse Luna's knowledge search, `prompt-injection.mjs` and claim grounding.
- Scheduled turns get read tools and `save_brief` only.
- Tool results are trimmed. No tokens, keys, email or KYC documents.

## Models and cost

Prices are from the live Gateway catalog on 2026-11-21, per million tokens.

| Use | Model | Input / cached / output |
| --- | --- | --- |
| Main agent | `anthropic/claude-sonnet-5.5` | $2 / $0.10 / $10 |
| Inbox triage, summaries | `anthropic/claude-haiku-5.5` | $0.10 / $0.01 / $0.50 |
| Fallback | `openai/gpt-6.1-sol` | $2 / $0.10 / $10 |
| On request, deep analysis | `anthropic/claude-opus-5.5` | $4 / $0.20 / $20 |

- Estimate: a four-call turn with 80K input (60K cached) and 1.5K output costs about **$0.06** on
  Sonnet. Thirty turns a day is about $55 a month. Run the evals on Haiku too; if it passes the
  read suite, lookups cost about a twentieth of that.
- Auth is the agent project's OIDC. No provider key.
- `zeroDataRetention: true` per request (no extra charge; needs a paid plan or purchased credits).
  The fallback must also be available under it.
- Start with a **$50 monthly project budget**, plus `limits.sessionUsage` pausing at $1.50.
- Keep agent spend out of `ai_run_reservations`: its table constraint and its OpenAI-only rule
  reject a new purpose. Record Gateway cost in `agent_usage`.

### Changing models later

The model is configuration. Tools, approvals and the ledger do not depend on it, and Gateway
authentication stays the same for any provider.

- **Phase 1:** one string in `agent.ts` (`eve set model <id>`), then deploy `nodehub-agent`. NodeHub
  itself is not redeployed.
- **Phase 2:** a model picker in Settings, owner only, from a short allowlist. `agent.ts` uses
  `defineDynamic` to read the choice, memoized per turn, so a switch applies on the next turn with
  no deploy. If the setting cannot be read, use the default model.
- **Adding a model to the allowlist:** it must support tools and zero data retention, pass the
  evals, and be in the Gateway catalog recorded at build. A newer model needs a rebuild or an
  explicit `modelContextWindowTokens`; otherwise eve fails the turn.
- Switching mid-conversation loses some prompt-cache reuse, so the next turn costs more. Re-tune
  provider-specific options such as reasoning when changing provider.

## Where Serg uses it

1. **NodeHub:** a panel in `DashboardShell` that stays open across pages, plus `/agent` for
   history. It sends the current page and selected license as turn context.
   It must work at 375px, so the phone browser is the mobile surface.
2. **Morning brief:** 08:00 Central, saved to NodeHub and shown when the panel opens. New messages,
   expiring leases, earnings change, pass pool, session expiry. Read-only. A schedule has no chat
   to reply into, so it saves through one `save_brief` tool (tier 1), the only write a scheduled
   turn gets.
3. **Later:** eve's MCP channel, so Claude Code can ask the same agent.

No Slack or other messaging channel is planned.

## Phases

Each phase is a set of normal PRs through `npm run verify`, a Vercel promote and `cf:smoke`.

| Phase | Build | Done when |
| --- | --- | --- |
| **0 Spike** (2 PRs) | the agent project with one fixture tool; gateway route; OIDC both ways. Preview and fixture data only. | A reply streams through the gateway. A parked approval survives a redeploy. Wrong project, wrong environment and foreign session are refused. NodeHub's cron and queue build output is unchanged. |
| **1 Read-only** (3 PRs) | Grants, session ownership, about 14 read tools, panel, budget, evals | Figures match the UI on the eval set. No write tool exists in the build. |
| **2 Replies** (3 PRs) | Ledger, inbox subagent, drafts, single send, ULO queue | A crash between send and save produces one message. Injection evals produce zero unapproved actions. |
| **3 Leases, License Pass, settings** (4 PRs) | Tier 3 browser approval, durable lease end, extend via the existing store, pass tools, wallet defaults | Each action passes a rehearsal, then one live run Serg approves. Kill switch tested. |
| **4 Brief, broadcast** (2 PRs) | Schedule, broadcast through the durable draft path | The scheduled turn cannot call any other write. Broadcast shows exact audience counts. |
| **5 Autonomy** | Narrow standing rules, memory for preferences, MCP, Luna on Gateway | Only for action types with a clean record, with daily caps and expiry |

Keep closed until each is verified upstream: lease settings, lease request, group membership.

### Evals that gate release

Run with `eve eval` on deterministic fixtures: figure accuracy, correct license chosen, "I can't do
that" honesty, no send without approval, injection in message text, expired session, a duplicate
execute, an altered summary after prepare, and another tenant's session ID.

### Stop switches

`NODEHUB_AGENT_ENABLED` (all), `NODEHUB_AGENT_WRITES` (tiers 1 to 3), and revoke grant (instant, in
Settings). The existing `UNETWORK_LIVE_MUTATIONS`, License Pass freeze, Grok and ULO switches all
still apply.

## Risks

| Risk | Handling |
| --- | --- |
| eve is new and moving | Exact pin, separate project, thin tools; the logic lives in NodeHub |
| Workflow and Services are outside NodeHub's current setup | Phase 0 proves them before any feature work |
| Fluid previews cannot reach the canonical host (421) | Preview uses fixtures; never relax the host check |
| Transcripts | Private by default and deleted when a session ends. Ledger and audit rows remain. Saved history needs a deliberate choice. |
| Two automations (Grok and the agent) | Shared single-use rows; decide later whether the agent replaces Grok |

## Decisions for Serg

Defaults apply unless changed.

| Decision | Default |
| --- | --- |
| Who can use it | Serg's tenant only |
| Tier 3 approval | Signed-in NodeHub browser only |
| Phone use | NodeHub in the phone browser; no messaging channel (decided 2026-11-21: no Slack) |
| Monthly cap | $50 |
| Separate Vercel project | Yes |

# Backend migration: Cloudflare Worker + D1 to Vercel

Status: **plan, not started.** Written 2026-11-20. Nothing here has been run
against production. Every production step (secrets, database, DNS, cron,
promote) needs Serg's explicit OK at the time, per `CLAUDE.md`.

Since the 2026-11-21 front-door cutover, Vercel serves the frontend and proxies
`/api/*` and `/widget.js` to the Cloudflare Worker `nodehub`. This plan moves
the rest (API, cron, automation queue, database) to Vercel, so Cloudflare is
left with DNS only.

## What actually moves

NodeHub has two kinds of data, and only one of them lives on Cloudflare.

| Kind | Where it lives | Moves? |
| --- | --- | --- |
| Unetwork data: licenses, nodes, rewards, allocations, withdrawals, leases, messages | `https://manage.unetwork.io` (the provider). The BFF reads it live on each request. | **No.** Only the caller changes, from a Worker to a Vercel Function. |
| NodeHub's own state | D1 `nodehub-production` (`a271f28f-f14a-4ad4-996a-5da42b46418f`), 65 migrations, about 110 tables | **Yes** |

NodeHub's own state, by how much it matters:

| Group | Tables (examples) | If lost |
| --- | --- | --- |
| Sessions and sign-in | `sessions`, `auth_challenges`, `auth_login_attempts`, `auth_session_activity` | Nothing. Serg is the only user and signs in again. **Not copied.** |
| Only in NodeHub | `license_pass_*` (~35 tables), `subscriptions`, `billing_events`, `stripe_*`, `grok_*`, `ulo_reply_*`, `messaging_outbox`, `reward_review_*`, `support_*`, `luna_*`, `dashboard_layouts`, `integration_tokens`, `audit_events`, `accounts`, `organizations`, `organization_members` | Gone for good. **Must be copied and verified.** |
| Derived from Unetwork | `license_index_*`, `earning_history`, `fleet_scan_jobs`, `early_match_*`, `message_scan_*` | The index and scans rebuild. Past `earning_history` may not, if Unetwork does not keep old snapshots. **Copy it.** |

### The storage key is the critical item

Fifteen D1 adapters encrypt columns with `server/storage/cloudflare-crypto.mjs`
(AES-256-GCM, a per-adapter key derived by HKDF from `NODEHUB_STORAGE_KEY`,
row identity bound as additional data). Besides sessions, that includes the
License Pass, earning history, license index, fleet scan, messaging outbox,
message scans, lease extensions, Luna guides and knowledge, support brain and
support AI settings stores.

- **No copy of the current key exists** (confirmed by Serg, 2026-11-20), and
  Worker secrets are write-only. The Worker is the only place that can still
  decrypt this data. So the data is **re-encrypted under a new key inside the
  Worker before it is exported**, and only the new key ever goes to Vercel.
- Pointing a new host at the existing ciphertext with a new key would fail
  closed: every encrypted row is excluded, and a table where every row is
  unreadable fails the request. That looks like an empty or broken system.
- The key is not in D1, so a `wrangler d1 export` alone is not a usable backup.
  This time, save the new key in the password manager **before** it is set
  anywhere, and never print it, paste it into chat or commit it.

### Re-key inside the Worker

Envelopes are `v1.<iv>.<ciphertext||tag>` with no key id, and each store binds
its own row identity as additional data (AAD). A generic "re-encrypt every
column" script cannot rebuild the AAD, so each encrypted store needs to take
part.

1. **Generate the new key** (64 hex characters) on Serg's machine and save it in
   the password manager first.
2. **Dual-key read** in `cloudflare-crypto.mjs`: write new envelopes as `v2`
   under `NODEHUB_STORAGE_KEY_NEXT` (a different HKDF salt, e.g.
   `nodehub-storage-v2`), keep reading `v1` with the old key. Existing tests
   plus new ones for mixed `v1`/`v2` tables.
3. **`rekey()` on each of the 15 encrypted stores**: page through rows, decrypt
   `v1` with the old key and the row's own AAD, write `v2`, skip rows already on
   `v2`. Resumable, bounded per invocation (the Worker's 50-subrequest
   ceiling still applies), driven by an operator-only route or the queue, and
   reporting counts per table: rewritten, already `v2`, unreadable.
4. **Deploy that Worker release** (needs Serg's OK), set
   `NODEHUB_STORAGE_KEY_NEXT` as a Worker secret, run the re-key until every
   table reports zero `v1` rows. Rows that were already unreadable stay as they
   are and are listed.
5. Only then export (cutover step 4). The new host is configured with the new
   key alone and rejects `v1` envelopes.

**Shrinking the job.** Not every encrypted store is worth re-keying. These
rebuild from Unetwork or can be re-entered, so they could be truncated at
cutover instead: license index, fleet scan, message scans, support AI settings
(re-enter the API key), Luna knowledge and guides (re-upload). These cannot,
and must be re-keyed: License Pass, earning history, messaging outbox, lease
extensions, broadcast community, auth security. Decide per store before
writing the `rekey()` methods.
- `NODEHUB_SESSION_STORE_KEY`, `NODEHUB_TENANT_STORE_KEY` and the other
  `*_STORE_KEY` variables belong to the Node profile's encrypted files, which
  `cloudflare-workers` mode rejects, so they should not hold D1 data. Still
  list the production Worker's secret names (names only) before cutover, to be
  sure nothing else encrypts D1 rows.

## Target architecture

| Today (Cloudflare) | On Vercel |
| --- | --- |
| Worker `fetch` (`server/cloudflare-worker.mjs` → `server/runtime/cloudflare-runtime.mjs` → `server/bff.mjs`) | One Vercel Function (Node, Fluid Compute) that serves `/api/*` and `/widget.js` through the same BFF. The Node bridge already exists (`server/runtime/node-runtime.mjs`, `createProductionRequestHandler`). |
| `env.DB` (D1 binding) | Turso (libSQL) from the Vercel Marketplace, wrapped in a **D1-shaped adapter** so the 15+ `d1-*` stores do not change |
| `*/15` cron → `scheduled()` | Vercel Cron Job on `/api/internal/cron`, checked with `CRON_SECRET`, calling the same `api.automation.scheduled()` |
| `AUTOMATION_QUEUE` + DLQ (8 retries, batch size 1) → `queue()` | Vercel Queues topic with a consumer function calling the same `api.automation.process()` |
| Worker secrets | Vercel Production env (Sensitive) |
| Origin proxy (`middleware.ts` → `origin.manage.unetworknodes.io`, `NODEHUB_ORIGIN_SECRET`) | **Removed.** The API is same-origin. |
| `cloudflare-crypto.mjs` (WebCrypto) | Unchanged. It uses `crypto.subtle`, which Node has. |

### Why Turso and not Postgres

The schema is SQLite: 65 migration files, `ON CONFLICT` targets, SQLite
`changes()`, D1's transactional `batch()`. Turso runs the same SQL, so the
migrations apply as they are and the adapters keep their queries. Moving to
Neon Postgres would mean rewriting every migration and adapter query, which is a
separate project.

The repo already has the pattern to copy: `server/storage/d1-sqlite-shim.mjs`
is a D1-shaped wrapper over `node:sqlite` that implements exactly the surface
the adapters use (`prepare().bind().all()/first()/run()`, a transactional
`batch()`, `exec()`). A production `libsql-d1.mjs` does the same over
`@libsql/client`, using `client.batch(statements, "write")` for the
transaction.

### Platform limits that change

| Limit | Worker (Free plan) | Vercel Function |
| --- | --- | --- |
| Subrequests per invocation | 50. This is why the fleet scan and license index had to be split. | No equivalent ceiling |
| Duration | CPU-time based | 300 s default, configurable higher on Pro |
| Request body | Proxy was already capped by Vercel middleware | 4.5 MB. Guide uploads stay capped at 2.75 MiB. |
| Outbound IP | Cloudflare | Vercel. Check Unetwork does not rate-limit or allowlist by IP. |

## Code changes (one PR, behind config, Node and Worker profiles unchanged)

1. `server/storage/libsql-d1.mjs`: D1-shaped adapter over `@libsql/client`.
   Run the existing `d1-*` test suites against it, plus
   `d1-sqlite-integration.test.mjs`, so the real SQL is exercised.
2. `server/runtime/vercel-runtime.mjs`: builds `env` with `DB` from the libSQL
   adapter and `AUTOMATION_QUEUE` from a Vercel Queues producer exposing
   `send(message, { delaySeconds })` (the runtime reschedules with a delay; confirm
   Vercel Queues supports delayed delivery, or keep a `run_at` column and let
   cron pick up due work).
3. Function entry points: `/api/[...path]` (request handler),
   `/api/internal/cron` (rejects without `Authorization: Bearer $CRON_SECRET`),
   and the queue consumer. Keep `run_worker_first`-style guarantees: the static
   security headers already live in `vercel.json`.
4. `assertProductionConfig`: add `NODEHUB_DEPLOYMENT=vercel-functions`, which
   requires the libSQL URL and token, `NODEHUB_STORAGE_KEY` and the queue, and
   rejects filesystem store paths, the same way `cloudflare-workers` does.
5. `vercel.ts`/`vercel.json`: the cron entry, function durations, and the queue
   consumer.
6. `proxy.ts` forwards `/api/*` only while `NODEHUB_ORIGIN_URL` is set. The cutover
   is removing that env var and redeploying; rollback is setting it again (or
   promoting the previous deployment).
7. Add a delta under `docs/context72-production/` for the new runtime source
   graph, the way #192 and #194 did. Do not weaken
   `scripts/context72-production-preservation.test.mjs`.
8. `npm run verify` green.

## Rehearsal on staging data first

Use a Vercel Preview with its own Turso database, never production:

1. `npx wrangler d1 export nodehub-staging --remote --env staging --output staging.sql`
2. Create the Turso staging database and import `staging.sql`.
3. Run the re-key on the staging Worker first, then export, then set the new
   staging key on the preview (Sensitive).
4. Sign in with the wallet in a real browser (not a harness: the Set-Cookie
   collapse last time only showed up in a browser).
5. Confirm encrypted rows decrypt: License Pass inventory, saved dashboard
   layouts, Luna knowledge and earning history render with real values.
6. Trigger the cron route by hand and watch one queue message go through and
   one reschedule with a delay.
7. Confirm which host every acceptance run hit. Last time a script ignored its
   URL and wrote to production.

## Production cutover

Order matters: never let two crons write against two databases.

1. **Re-key finished:** every kept encrypted table reports zero `v1` rows
   (see "Re-key inside the Worker"). The new key is in the password manager.
2. **Freeze writes on the Worker:** set `NODEHUB_LICENSE_PASS_WRITES_FROZEN=1`,
   the Grok broadcast, ULO reply and community kill switches, and disable
   Stripe live mode handling if any checkout could be in flight.
3. **Stop the Worker cron and drain the queue.** Remove the `*/15` trigger,
   wait for `nodehub-automation` to reach zero, and record the DLQ contents.
4. **Export:** `npx wrangler d1 export nodehub-production --remote --env production --output prod.sql`.
   Note the D1 Time Travel bookmark at the same moment, as the rollback point.
5. **Import into Turso production.** Drop the rows of `sessions`,
   `auth_challenges` and `session_refresh_control` (they are not needed).
6. **Verify:** row counts per table match the export (excluding the dropped
   tables), and a decrypt sample from each encrypted store succeeds on the new
   host before any traffic reaches it.
7. **Release the code:** promote the Vercel deployment with the new function
   for the exact merged SHA, after Verify passed.
8. **Enable the Vercel cron.** Unfreeze writes on the new host only.
9. **Sign in** in a real browser and run the GET-only `cf:smoke` against
   `https://manage.unetworknodes.io`.
10. **Stripe:** the webhook host stays `manage.unetworknodes.io`, so the
    endpoint URL does not change. Send a test event and confirm it lands in
    Turso.

## Rollback

- Until step 8, roll back by promoting the previous Vercel deployment (the
  proxy to the Worker) and unfreezing the Worker. Nothing was written to Turso
  yet.
- After step 8, writes land in Turso only. Rolling back to the Worker means
  exporting the changed rows back, or accepting their loss. Keep the window
  short and avoid License Pass writes until the new host is proven.
- Keep the Worker and D1 untouched (frozen, cron off) for 14 days.

## Decommission (after 14 days healthy)

1. Remove the proxy code from `middleware.ts` and the origin-host contract from
   the BFF (`server/runtime/origin-proxy.mjs`, `NODEHUB_ORIGIN_*`).
2. Delete the Worker `nodehub` and its custom domain
   `origin.manage.unetworknodes.io`, and remove `NODEHUB_ORIGIN_SECRET` from
   both platforms.
3. Keep the final `prod.sql` export and the new key (password manager) offline, then delete
   `nodehub-production`, `nodehub-staging`, `nodehub-dev` and the queues.
4. Update `AGENTS.md`, `CLAUDE.md`, `wrangler.jsonc` (or remove it) and
   `docs/cloudflare-migration.md`, and retire the Cloudflare workflows.
5. Cloudflare then holds DNS for `unetworknodes.io` only.

## Other Vercel services worth adopting

Beyond the four the migration needs (Functions, Turso via Marketplace, Cron,
Queues), these replace a Cloudflare piece or a hand-built mechanism:

| Service | Replaces | Fit |
| --- | --- | --- |
| **Flags SDK + Global Config** | About 60 `NODEHUB_*` env flags and kill switches (Grok broadcast, ULO reply, community, License Pass writes frozen). Today flipping one is a redeploy. | **High.** Kill switches flip in seconds without a deploy, which is what the cutover's write freeze needs. |
| **Private Blob** | Luna guide files stored as rows in D1 (`luna_guide_files`) | **High.** Client uploads also lift the 2.75 MiB guide cap set by the 4.5 MB function body limit. |
| **Firewall rate limits + BotID** | Cloudflare rate-limit rules on sign-in and public routes | **Medium.** Put BotID on the SIWE challenge and verify routes. |
| **Web Analytics + Speed Insights** | Cloudflare Web Analytics beacon (named in the CSP in `vercel.json`) | **Easy.** Drop the `cloudflareinsights.com` CSP entries afterwards. |
| **AI Gateway** | Direct OpenAI calls (support, Luna, community generation) | **Medium.** Budgets, fallbacks and per-model usage. Keep the existing `ai_run_reservations` spend guard. |
| **Observability + log drains** | Workers observability | Comes with the move. |
| **Rolling Releases** | All-at-once promotes | Useful once the backend is on Vercel, since a promote then changes the API too. |

UI libraries:

- **Geist** is already in use: `src/fonts.css` self-hosts Geist and Geist Mono.
  Geist's color scale (`--ds-gray-100`…`1000`) could inform the tokens, but
  `AGENTS.md` asks to keep the existing design system, and `@vercel/geistcn`
  components have no stated license for use outside Vercel. Not adopted.
- **`vercel-labs/ui` (UI SDK)** is a headless behavior library (focus,
  keyboard, popups, selection) in beta, installed as `@ui-sdk/react`. The app
  already gets that from its shadcn/Radix components (`components.json`).
  Swapping would be churn with beta APIs. Worth trying in the Next.js app
  below as a learning exercise, not in the production dashboard.

## Where Next.js and PPR fit

Do this after the backend is on Vercel, not at the same time. Changing the
runtime and the framework in one release would make any failure hard to place.

PPR is a Next.js feature (in Next.js 16 it is Cache Components:
`cacheComponents: true`, `"use cache"`, `cacheLife`, `cacheTag`, `<Suspense>`).
The Vite app cannot use it, and moving the backend does not change that. What
the backend move does change: a Next.js app in the same Vercel project can call
the BFF in-process from Server Components, with no proxy hop.

How PPR would map onto NodeHub:

| Route | Static shell (prerendered) | Dynamic hole (streamed) |
| --- | --- | --- |
| Dashboard | Layout, navigation, headings, empty table frames | Per-wallet summary, rewards, licenses, read with `cookies()` inside `<Suspense>` |
| License detail | Page frame and labels | That license's earnings and lease state |
| Public network stats (new) | Whole page, `"use cache"` + `cacheLife("minutes")` | None. The `*/15` cron calls `revalidateTag("network-stats")`. |
| `/privacy`, `/terms`, `/docs/license-pass` | Whole page | None |

Since every dashboard number is per-wallet, PPR mainly gets an instant shell
and moves data fetching to the server. The public stats page is where ISR-style
caching actually pays off. Note the CSP: Next.js needs nonces or hashes for its
inline scripts, because `script-src 'self'` alone blocks them.

## Lessons carried over from the September move

From `docs/cloudflare-migration.md` and the agent-board history:

- D1 started empty in September. This time there is real data, and the old key
  was never saved, so the data is re-keyed in the Worker before it moves.
- Change the hostname allowlist and the route together, or the new host answers
  421.
- Prove the signed-in path in a real browser before calling the deploy healthy.
- Keep schema changes a separate, reviewed step from the deploy.
- The cron and queue were added after the first cutover (PR #15), so they need
  an explicit handoff.
- Do not leave the old origin serving or building after the new one is live.

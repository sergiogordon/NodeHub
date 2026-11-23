# Frontend Quality Bar

For customer-facing frontend work:

- Use the installed `frontend-app-builder` skill for visually led pages and UI.
- Preserve the existing design system, component conventions, tokens, and accessibility patterns before introducing new patterns.
- Build production-ready responsive interfaces for mobile, tablet, and desktop.
- Do not default to generic SaaS cards, purple gradients, excessive pills, stat strips, logo clouds, or rounded containers.
- Prefer strong hierarchy, purposeful whitespace, deliberate typography, one visual idea per section, and one primary CTA per decision point.
- Use real product and brand content; never leave placeholder copy or generic “innovative solutions” language.
- Use CSS variables or design tokens for all new color, spacing, type, radius, and shadow choices.
- Use cards only when they clearly contain an interaction or separable unit of information; otherwise use layout, dividers, columns, and spacing.
- For landing pages, make the first viewport a cohesive composition with a clear brand signal, short promise, CTA, and dominant visual anchor.
- For product UI, prioritize operational clarity, state, orientation, and action over marketing language.
- Before finishing frontend work, verify 375px, 768px, 1280px, and 1440px widths.
- Run lint, typecheck, build, and visual/browser checks before declaring frontend work done.
- Do not stop at a plan: implement, test, inspect, and refine when frontend changes are requested.

## Vercel agent skills

- For UI SDK components, follow the `ui-sdk` skill when available and read `node_modules/@ui-sdk/react/docs/llms.txt` and the installed component docs.
Use the installed Vercel skills when the task matches their scope:

- `vercel-react-best-practices` (`react-best-practices`) for React/Vite bundle, data-fetching, render, and re-render performance work. Read the specific rule files that apply before refactoring.
- `web-design-guidelines` for UI, accessibility, interaction, and responsive audits. Fetch its current guideline source before each review.
- `building-components` and `vercel-composition-patterns` for accessible, themed, composable shadcn-style primitives and feature components.
- `agent-browser` with `before-and-after` for rendered browser checks and PR visual evidence when screenshots are requested.
- `react-view-transitions` only when route or component transitions are explicitly in scope, with reduced-motion support.
- `writing-guidelines` for README and product-copy reviews; `find-skills` when a task needs another capability.
- `vercel-optimize` only after the exact Vercel project and account scope are linked and metric collection is available. This Vite worktree is not a substitute for a linked, metric-backed Vercel audit.
- Since the 2026-11-21 backend cutover, Vercel serves BOTH the frontend and the API. The Next.js app in `app/` runs `/api/*`, `/widget.js`, the `*/15` cron (`/api/vercel/cron/automation`) and the `nodehub-automation` queue consumer as Vercel Functions on Turso `nodehub-production` (`NODEHUB_DEPLOYMENT=vercel-functions`; see `docs/architecture/vercel-runtime.md` and the "Cutover record" in `docs/architecture/vercel-backend-migration.md`). `proxy.ts` still sets the per-request CSP nonce; it proxies to the Worker only when `NODEHUB_ORIGIN_URL` is set, and that variable is now absent from Production. The Cloudflare Worker `nodehub` and D1 are FROZEN as the rollback (License Pass writes frozen, cron schedule empty, version `b99b5b80`); do not deploy, unfreeze or delete them without Serg's explicit OK. The origin-host contract below (`NODEHUB_ORIGIN_HOST`, `NODEHUB_ORIGIN_SECRET`, `x-nodehub-origin-auth`, 421 without it) still guards `origin.manage.unetworknodes.io`: never put the secret in the repository and never relax the origin check. A merge is not evidence the Vercel release is live (it must be promoted).

## Cloudflare runtime

The Cloudflare profile runs the same BFF as a Worker, with `dist/` served from
the `ASSETS` binding (`server/cloudflare-worker.mjs`, `server/runtime/*`).

- `npm run cf:dev` runs it under workerd; `npm run cf:dry-run` bundles and lists bindings without deploying.
- D1 schema changes go in `migrations/` and are applied with `npx wrangler d1 migrations apply <db> --local|--remote`. Never edit an applied migration; add the next one.
- Storage adapters live in `server/storage/`. The application layer is synchronous, so a durable adapter must implement `hydrate()`/`flush()` and the request boundary in `server/bff.mjs` owns calling them. A response must never be returned before a write it depends on has landed.
- Encrypt with `server/storage/cloudflare-crypto.mjs`, never `node:crypto`: the Worker cannot import `node:fs`, and record identity must be authenticated as additional data so a ciphertext cannot be replayed into another row.
- `NODEHUB_DEPLOYMENT=cloudflare-workers` makes `assertProductionConfig` require the D1 binding and the storage secret, and reject filesystem store paths outright.
- The Node profile remains the deployed rollback. `npm run verify` must stay green after every runtime change.
- Keep `assets.run_worker_first: true`. Without it the asset server answers `/` and `/assets/*` before the Worker, and the static security headers are never applied.
- Never put secrets in `wrangler.jsonc`, `.env`, or the repository. Session keys, provider credentials, and the Stripe webhook secret belong in Worker Secrets.
- Do not weaken the boundary while migrating: host enforcement, HSTS, the CSP and cache policy on static files, the disabled mutation registry, and loopback-only live-mode gating stay as they are.
- `.github/workflows/deploy.yml` remains manual beta-source validation and does not deploy. `.github/workflows/cloudflare-release.yml` is now a read-only readiness report after successful same-repository `Verify` on `main`; it confirms the exact verified SHA is still the `main` tip and names the existing Cloudflare Workers Builds publisher. It must not deploy through Wrangler, access Cloudflare secrets, run signed acceptance on the retired staging host, or apply D1 migrations. The authorized release path has two halves, because production is split across two platforms since the 2026-11-21 Vercel front-door cutover:
  - **Worker (API, cron, queue, D1):** isolated CI on the reviewed commit, merge through normal checks, then start the existing `NodeHub production (manual)` Workers Builds trigger for that exact merged SHA. If that trigger is unavailable, the documented fallback is `npx wrangler deploy --env production` from a clean checkout of that exact merged `main` SHA after `npm ci && npm run build` (there are no build-time environment variables). Record the resulting Worker version ID. The deploy output must list `origin.manage.unetworknodes.io (custom domain)` and the `*/15` schedule, and must not list `manage.unetworknodes.io`. Never re-add `manage.unetworknodes.io` to `wrangler.jsonc`: that hostname is a DNS-only CNAME to Vercel, and a deploy would reattach it to the Worker.
  - **Frontend (Vercel project `nodehub`):** every push to `main` builds a Vercel production deployment, but `autoAssignCustomDomains` is off, so nothing goes live on merge. Release by promoting the deployment built from the exact merged SHA (`vercel promote <deployment-url>` or the dashboard) after Verify passed. Roll back by promoting the previous deployment (Instant Rollback). A change that only touches Worker code or docs needs no promote.
  - **Order for changes that touch both:** release the Worker first, then promote Vercel, so the API is already compatible when the new client loads. Never roll the Worker back to a version without the origin proxy (anything before `5e7b0732`) while Vercel serves the hostname.
  - **After either half:** run the GET-only `cf:smoke` against `https://manage.unetworknodes.io` (this now exercises Vercel plus the Worker), and confirm `https://origin.manage.unetworknodes.io/api/health` returns 421 without the `x-nodehub-origin-auth` header. The full cutover, rollback order and deploy-freeze rule are in `docs/architecture/cloudflare-migration.md` ("Hostname cutover"). Keep `staging.unetworknodes.io` blocked; do not add an alternate hostname or change WAF/Access controls to reach it. Do not retrieve secret-bearing trigger configuration or build payloads. Before any publisher call, confirm the SHA is current `main` and Verify passed. A merge alone does not prove release or health. `cf:accept` must use a local Workerd/Miniflare fixture with ephemeral D1, loopback origin, stubbed provider egress, and temporary auth state; it must never target production or the retired staging host. Preserve the existing GitHub Production environment and secret names; never read secret values or bypass action-time grants.

## Pre-production code review

Open Code Review runs nightly at 2 AM through the operator-side Codex automation
"Nightly OCR auto-fix", which runs in the Codex lane instead of dispatching the
GitHub workflow: detection and fixes both run on `gpt-5.6-luna` through the
operator's Codex subscription, with no provider API key. The lane resolves its
range with `npm run review:range` against `origin/main` and
`.opencodereview/last-reviewed.json`, takes the authoritative file set and rules
from `ocr delegate preview` and `ocr delegate rule`, and records what it covered
with `npm run review:range -- --mark-reviewed <sha>`; when `main` has not moved
it resolves to `mode=none` and makes no model call at all. There is no pre-push
requirement:
`npm run ocr:review` is no
longer a required step before a production push. The commands below stay
available for ad-hoc use when you want review sooner than the next nightly run.
They use the configured OpenCode Go provider, and one-time local setup
registers the provider in `~/.opencodereview/config.json` and reads the key
from `OPENCODE_GO_API_KEY` or the Codex router's key file:

- `npm run ocr:provider:go` — register/re-register the provider (no key printed)
- `npm run ocr:preview` — file set only, no LLM calls
- `npm run ocr:scan` — full-file scan of the project
- `npm run ocr:review` — staged/unstaged/untracked diff review

Project rules live in `.opencodereview/rule.json`. The operator-side nightly run is the routine OCR review gate. Do not run `npm run ocr:review`, `npx ocr session compare`, or a full scan automatically after each task, merge, or push. Use the local commands only for an explicitly requested ad-hoc review or to investigate a production-blocking finding before the next nightly run. Do not full-scan merely to see what is already done; `npm run verify` remains the normal implementation gate and nightly OCR remains a separate review lane.

CI still runs the same diff review via `npm run ocr:ci` in
`.github/workflows/ocr-review.yml`, but it is no longer the nightly path. It is
the fallback for a night when this machine was off and the second-opinion
review, run on manual dispatch with `range=auto`, pinned to OpenCode Go
(`https://opencode.ai/zen/go/v1`, OpenAI-compatible) with model
**`deepseek-flash`** (V4.1 Flash) and `OPENCODE_GO_API_KEY` as an Actions
secret. GitHub's scheduler dropped the scheduled event, so no cron is relied on.
A manual `workflow_dispatch` with `range=auto` is the way to force the same
review by hand. The endpoint routes by an `x-opencode-session` header, so every
lane sends a fresh one; a request without it fails with
`MissingSessionID`. A same-name repository variable is only accepted when repo
variable `OCR_ALLOW_VARIABLE_KEY=true` is set, because repository variables are
readable by anyone with repository read access; either source is masked in
logs. Each CI run reviews everything that landed on `main` since the head of
the most recent successful review of `main`, whichever trigger produced it, and
a run when `main` has not moved makes no model call at all. The review job is
`contents: read` plus `actions: read` with
`persist-credentials: false`. Both jobs check out the repository's default
branch, never the dispatched ref, so a `workflow_dispatch` from a feature ref
never runs that ref's scripts next to the review key or the write token; the
notification job holds `contents: write` for the optional dispatch. Default is
advisory; set repo variable
`OCR_MERGE_GATE=true` to fail on critical/high — the enforcement step runs
after the artifact upload, so a failing gate still hands off. Skipped or
zero-file reviews are explicit NOT REVIEWED failures
(`OCR_ALLOW_EMPTY_REVIEW=1` to allow), partial reports always fail, and manual
dispatch reviews the dispatched commit unless `range=auto` is passed, or
`from` and `to` select an explicit range.
Agent handoff: `npm run ocr:notify` after a local CI report, or rely on the CI
webhook (`OCR_AGENT_WEBHOOK_URL`, optional `OCR_AGENT_REPOSITORY_DISPATCH`).
The notify lane always binds the report to a revision: set
`OCR_EXPECTED_HEAD_SHA` to the reviewed 40-character commit, otherwise it
loads nothing, publishes nothing, and sends nothing.

Findings from that review are also worked automatically by an operator-side
Codex automation named "Nightly OCR auto-fix". The lane follows
`docs/operations/nightly-autofix.md` and runs on `gpt-5.6-luna` for both detection and
fixes. It may merge its own fixes after the gates in that doc pass. The local
`ocr:*` commands stay available for ad-hoc use.

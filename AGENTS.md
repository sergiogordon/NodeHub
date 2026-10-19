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

Use the installed Vercel skills when the task matches their scope:

- `vercel-react-best-practices` (`react-best-practices`) for React/Vite bundle, data-fetching, render, and re-render performance work. Read the specific rule files that apply before refactoring.
- `web-design-guidelines` for UI, accessibility, interaction, and responsive audits. Fetch its current guideline source before each review.
- `building-components` and `vercel-composition-patterns` for accessible, themed, composable shadcn-style primitives and feature components.
- `agent-browser` with `before-and-after` for rendered browser checks and PR visual evidence when screenshots are requested.
- `react-view-transitions` only when route or component transitions are explicitly in scope, with reduced-motion support.
- `writing-guidelines` for README and product-copy reviews; `find-skills` when a task needs another capability.
- `vercel-optimize` only after the exact Vercel project and account scope are linked and metric collection is available. This Vite worktree is not a substitute for a linked, metric-backed Vercel audit.
- Vercel is no longer a serving target: production is the Cloudflare Worker `nodehub` at `https://manage.unetworknodes.io`. Do not add Vercel deployment steps, and do not treat a Vercel build as evidence a release is live. Use `vercel-cli` only to inspect or detach the leftover project, never to publish.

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
- `.github/workflows/deploy.yml` remains manual beta-source validation: it checks out the supplied beta source SHA and runs `npm ci`, `npm run verify`, and `npm audit --omit=dev --audit-level=high`; it does not deploy. `.github/workflows/cloudflare-release.yml` handles Cloudflare releases after a successful same-repository `Verify` push to `main`, checking out the exact verified SHA, deploying staging, waiting up to 180 seconds on an unauthenticated GET of the fixed staging health URL (retrying only known transient DNS/connectivity errors and 5xx), then running the default signed staging acceptance before production and the read-only smoke check. It fails readiness immediately on 403/421, redirects, malformed JSON, or a wrong health envelope. The default acceptance uses a fresh throwaway wallet and is pinned to staging; the workflow does not opt into the message-triage queue branch or optional license-pass acceptance modules, and the default invocation does not send customer messages or run payment/claim flows. The latest recorded staging report is draft PR #77, still open and unresolved; it reported a WAF block after an initial transient DNS error. Current Cloudflare WAF settings and origin response are unverified (a direct GET was blocked by the executor's outbound CONNECT proxy, and settings were not inspected). The readiness check does not bypass a WAF rule. The workflow serializes GitHub release runs and checks whether the SHA is still the `main` tip before each publish; a newer commit can still land during a Cloudflare upload, with a later successful Verify release run following it. The workflow uses the existing GitHub environment named `Production`, confirmed by the owner; its protection settings are not fully visible and have not been verified. Repository secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` are confirmed by name, while validity and permission scope remain to be tested. Preserve existing protections and stop if the job requires approval. A merge alone does not prove that a release completed or the Worker is healthy; verify the release run and smoke result through the current release evidence and `docs/cloudflare-migration.md`. D1 migrations remain a separate reviewed step and are never applied by either workflow.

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
`docs/nightly-autofix.md` and runs on `gpt-5.6-luna` for both detection and
fixes. It may merge its own fixes after the gates in that doc pass. The local
`ocr:*` commands stay available for ad-hoc use.

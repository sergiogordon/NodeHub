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
- `npm run verify` must stay green after every runtime change.
- Keep `assets.run_worker_first: true`. Without it the asset server answers `/` and `/assets/*` before the Worker, and the static security headers are never applied.
- Never put secrets in `wrangler.jsonc`, `.env`, or the repository. Session keys, provider credentials, and the Stripe webhook secret belong in Worker Secrets.
- Do not weaken the boundary while migrating: host enforcement, HSTS, the CSP and cache policy on static files, the disabled mutation registry, and loopback-only live-mode gating stay as they are.

## Production releases

Vercel serves Next.js, APIs, cron and queue consumers. Verify the merged SHA in CI and Vercel before promotion. Confirm the custom domain resolves to the intended deployment after promotion. Roll back by promoting the previous verified Vercel deployment. The separate Eve project has its own release history.

Keep the Worker and D1 frozen as described above. Cloudflare validation is for rollback compatibility only. Keep staging blocked, use only local fixtures for acceptance and never retrieve secret-bearing configuration or publish without authorization.

## Code review

Run `npm run verify` for runtime changes. Open Code Review is an optional manual review. Never run an external scan automatically. Keep the review key in GitHub Actions secrets. Only review explicitly requested revisions and bind reports to the expected commit before sharing.

# Next.js migration (frontend)

The Vercel front door moves from a static Vite build to Next.js (App Router) in
four phases, each its own PR and each releasable alone. The backend move is a
separate plan: `docs/vercel-backend-migration.md`. Never ship a frontend phase
and the database cutover in the same release.

## Why the Vite build stays (for now)

`dist/` is still what the Worker serves from its `ASSETS` binding, what the Node
rollback profile serves, and what `audit:client`, `audit:bundle`,
`canary:public` and the browser checks inspect. So `npm run build` (Vite) keeps
running, and `npm run build:next` builds the same `src/` for Vercel. Both are in
`npm run verify`. The Vite build can go once the backend no longer runs on the
Worker and the audits read `.next/` instead.

PostCSS: `postcss.config.mjs` (Tailwind's PostCSS plugin) is for Next.js only.
`vite.config.ts` passes an inline PostCSS config so Vite never loads that file
and keeps using `@tailwindcss/vite`.

## Phase 1: Next.js shell (this PR)

- `app/layout.tsx`: the head from `index.html` through the Metadata API
  (`app/site-metadata.ts`), `app/icon.svg`, a nonce'd inline theme script so
  dark mode does not flash, and `<div id="root">`.
- `app/spa.tsx`: the existing `PublicEntry` mounted with
  `next/dynamic({ ssr: false })`, after `src/theme-bootstrap.ts`. Routing is
  unchanged: pathname for public pages, hash for the workspace.
- `app/page.tsx`, `app/privacy/page.tsx`, `app/terms/page.tsx`,
  `app/not-found.tsx` (404 status, branded page).
- `proxy.ts` replaces `middleware.ts`: same API forwarding, plus the CSP nonce.
  `script-src 'self'` alone would refuse Next.js's inline bootstrap scripts.
- Every page is dynamic (the layout reads the nonce), and Next.js sends
  `Cache-Control: private, no-cache, no-store` on them, matching the old
  `no-store` HTML.

Release: merge, then promote the Vercel deployment built from that SHA. The
Vercel project's framework setting follows `vercel.json` (`nextjs`). Rollback:
promote the previous deployment. A Worker release is not needed.

Local run: `npm run dev:next` (Next.js dev server; set `VITE_BFF_URL` to point
the proxy at a local BFF). The Node BFF checks the `Host` header, which a
proxied request does not keep, so the local demo-session button only works
against the Worker profile or with the BFF's allowed origins set to match;
everything else proxies normally.

## Phase 2: server-render the public site

- Landing page, `/privacy`, `/terms` and `/docs/license-pass` as Server
  Components, statically rendered, with per-page `generateMetadata` replacing
  `applyPublicMetadata()`.
- The SPA is then mounted only for the workspace (`#/...`) and the demo.
- Static pages cannot carry a per-request nonce: either keep these pages free of
  inline scripts that need one, or keep them dynamic. Decide in that PR.

## Phase 3: real routes for the workspace

- `/overview`, `/rewards`, `/licenses`, `/nodes`, `/insights`, `/trends`,
  `/messages`, `/license-pass`, `/dispenser`, `/tasks`, `/bridge`,
  `/network-incentives`, `/community-manager`, `/account`, `/billing`,
  `/security`, `/settings` under one workspace layout (navigation as a shared
  layout instead of in `App.tsx`).
- A small client redirect keeps old `#/...` links working.
- Insights state currently lives in the hash (`parseInsightsState`); move it to
  search params.

## Phase 4: PPR (Cache Components)

- `cacheComponents: true`. The workspace layout and page frames prerender; each
  wallet's data streams in a `<Suspense>` boundary that reads `cookies()`.
- Until the backend moves, Server Components reach the API through the same
  origin contract the proxy uses (`NODEHUB_ORIGIN_URL` + `x-nodehub-origin-auth`),
  server side only.
- A public network-stats page with `"use cache"` + `cacheLife`, revalidated by
  the `*/15` cron with `revalidateTag`.

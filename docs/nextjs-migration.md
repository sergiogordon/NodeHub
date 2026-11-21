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

## Phase 1: Next.js shell (shipped)

- `app/layout.tsx`: the head from `index.html` through the Metadata API
  (`app/site-metadata.ts`), `app/icon.svg`, a nonce'd inline theme script so
  dark mode does not flash, and `<div id="root">`.
- `app/spa.tsx`: the existing `PublicEntry` mounted with
  `next/dynamic({ ssr: false })`, after `src/theme-bootstrap.ts`. Routing is
  unchanged: pathname for public pages, hash for the workspace. (Removed in
  phase 2.)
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

## Phase 2: server-render the public site (shipped)

- `app/page.tsx`, `app/privacy/page.tsx`, `app/terms/page.tsx` and
  `app/not-found.tsx` render `LandingPage`, `LegalPage` and `NotFoundPage` as
  Server Components, so the page source carries the real copy. Each page's head
  comes from the Metadata API (`publicPageMetadata()` in `app/site-metadata.ts`:
  title, description, canonical, Open Graph, Twitter card).
  `applyPublicMetadata()` is now used only by the Vite build (`src/public-entry.tsx`).
- The shared components hold no state. Interactivity is in small client
  islands (`src/components/landing/landing-islands.tsx`): the demo buttons and
  their status line (one `LandingDemoProvider`), the theme toggle (rendered after
  mount, behind a same-size placeholder, because the stored theme is unknown on
  the server), and on Next.js a signed-in redirect. The cookie notice is a
  client island in the root layout; the stored accent is applied by
  `app/accent-bootstrap.tsx` after load.
- Landing captures carry both theme variants and CSS shows the one matching
  `data-theme`; the hidden one is `display: none` + `loading="lazy"`, so it is
  never fetched.
- The workspace and demo still use the SPA: on `/`, a `#/...` hash mounts the
  client-only workspace (`app/hash-workspace-gate.tsx`); the head script marks
  the hash so the landing page is hidden before paint.
- `/docs/license-pass` stays the markdown file behind the existing rewrite: it
  is a machine-readable integration guide, and an HTML page would change its
  content type for agents that already fetch it.

Behaviour change on Next.js only: the Vite build waits for the session check
before drawing the landing page ("unknown authentication must not reveal example
account captures"); Next.js serves the landing page immediately and a signed-in
visitor is redirected once the check answers. The captures are labelled
synthetic, and server rendering the page is the point of this phase.

### Static pages and the nonce

Decision: the public pages are server-rendered **per request**, not prerendered,
and the CSP is unchanged (`script-src 'self' 'nonce-…'`, no `'unsafe-inline'`).

Why: an App Router page always carries inline scripts (the RSC payload,
`self.__next_f.push(...)`). A statically prerendered page has no request, so
Next.js cannot stamp a nonce on them, and the only ways to let them run are
`'unsafe-inline'` (rejected: it would make the front door weaker than the
Worker's policy) or per-build hashes of every inline script on every page
(fragile, and the payload changes with every build). Rendering these pages is
cheap and they read no data, so the cost of per-request rendering is small. The
pages stay `Cache-Control: private, no-store` as before. Phase 4 revisits this
with Partial Prerendering, where the static shell and the nonce can coexist.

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

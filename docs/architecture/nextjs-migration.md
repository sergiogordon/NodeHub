# Next.js migration (frontend)

The Vercel front door moves from a static Vite build to Next.js (App Router) in
four phases, each its own PR and each releasable alone. The backend move is a
separate plan: `docs/architecture/vercel-backend-migration.md`. Never ship a frontend phase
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

### Static pages and the nonce (superseded by phase 4)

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

## Phase 3: real routes for the workspace (shipped)

- `app/(workspace)/` has one page per section: `/overview`, `/nodes`,
  `/licenses`, `/insights`, `/trends`, `/rewards`, `/community-manager`,
  `/messages`, `/license-pass`, `/tasks`, `/bridge`, `/account`, `/billing`,
  `/security`, `/settings`, plus the legacy `/dispenser` and
  `/network-incentives`, which the workspace canonicalizes client-side to
  `/license-pass` and `/insights?view=network` exactly as the hash build does.
  Each page sets its title (`Overview · NodeHub`) and `noindex`; anything else
  under a section (`/nodes/extra`) is a 404.
- The shared `app/(workspace)/layout.tsx` hosts the client workspace
  (`src/App.tsx` via `workspace-app.tsx`), so session, wallet, caches and the
  navigation shell stay mounted while the route segment changes. Until the
  workspace bundle has loaded it shows `workspace-frame.tsx`: the console's
  navigation (real links to every section, the shell's own classes) and the
  section heading, rendered on the server. The live `DashboardShell` still owns
  the interactive navigation once mounted, because it depends on session and
  wallet state that lives in `App.tsx`; splitting that state out is not part of
  this phase.
- `src/lib/workspace-location.ts` is the one place that knows where the route
  lives. Everything in `src/` still speaks the route string `#/section?query`;
  in hash mode (the Vite build, the default) that is `location.hash` as before,
  and in path mode (set by `app/(workspace)/path-routing.ts`) it is the
  pathname plus the route's own search keys. Readers call `readWorkspaceHash()`,
  links use `workspaceHref()` / `operatorContextHref()`, programmatic moves use
  `navigateWorkspace()` (native `history` for a query-only change, the Next.js
  router for a section change), and listeners use
  `subscribeWorkspaceLocation()` instead of `hashchange`.
- Insights state (`view`, `period`) and the other route query keys (`window`,
  `license`, `status`, the Nodes and Tasks view keys) are search params on
  Next.js: `/insights?view=network&period=30D`. The license view's `license_*`
  keys were already in `location.search` and stay there.
- Old links: the head script (`app/head-script.ts`) replaces `/#/nodes?window=7d`
  with `/nodes?window=7d` before anything renders (an unknown section opens
  `/overview`). Inside the workspace, same-tab clicks on workspace links (path
  or literal `#/...`) are routed client-side, and any `#/...` hash that still
  appears is moved to its path with `replace`.
- The Vite build is unchanged: hash routes, `src/public-entry.tsx`, and the
  Worker and Node profiles serve `dist/` as before.

Known pre-existing quirk, unchanged: `#/tasks?range=7d` (and so
`/tasks?range=7d`) is not accepted by `isValidOperatorContextQuery`, because
the tasks allowlist there has `q` and `page` but not `range`. On Next.js the
section still opens (the path names it) with the query dropped.

## Phase 4: PPR (Cache Components) (shipped)

- `next.config.ts`: `cacheComponents: true` (with `partialPrefetching: true`,
  which Next.js 16.4 asks for alongside it; the app has no `<Link>`s, so it
  changes nothing today). Every document route is now Partial Prerender (◐):
  a static shell built at `next build`, plus a per-request resume.
- What prerenders: the root layout, the full landing page, `/privacy`,
  `/terms`, the 404 page, and for every workspace route the workspace layout
  and frame (navigation and section heading). The landing copy and the legal
  text are in the static shell, so they are in the page source.
- What streams per request: an empty `connection()` hole in the root layout
  (see below), and on `/overview` and `/licenses` the visitor's own data.

### Partial Prerendering and the nonce

Next.js documents nonces and PPR as incompatible, because a static shell is
built without a request. Measured on this app (Next.js 16.4.6), the conflict is
narrower: with a request-time hole in the page, Next.js emits *all* of its
inline RSC payload scripts in the resume, and stamps them with the request's
nonce. A prerendered shell then contains exactly two inline scripts, both
build-time constants:

1. the app's head script (`app/head-script.ts`: theme before paint, old
   `#/...` link redirect), and
2. React's reveal-timing script, `requestAnimationFrame(function(){$RT=performance.now()});`.

So the policy is `script-src 'self' 'nonce-<per request>' 'sha256-<head script>'
'sha256-<React script>'` plus the Worker's analytics sources, still with no
`'unsafe-inline'`. proxy.ts computes both hashes from the same constants the
page uses (`STATIC_SHELL_SCRIPT_HASHES`), and
`scripts/next-static-shell.test.mjs` reads every prerendered shell after each
`next build` (it runs in `npm run verify`) and fails if any inline script is
neither one of them. A React upgrade that changes its script, or a page that
loses its request-time hole (which would put nonce-less RSC scripts in the
shell), fails that test instead of breaking hydration in production.

The empty hole is `<Suspense><RequestTime /></Suspense>` in `app/layout.tsx`
(`await connection()`). Removing it would make the public pages fully static
and their RSC scripts nonce-less, so keep it. Documents stay
`Cache-Control: private, no-store`; Next.js's built-in `_global-error` page is
the one exception that is still fully static (it only renders if the root
layout itself throws; its markup shows, its scripts are refused).

### Server data with streaming

- `app/(workspace)/origin-read.ts` (`import "server-only"`) reads a route from
  the NodeHub API on the server through the same origin contract proxy.ts uses:
  `NODEHUB_ORIGIN_URL`, `x-nodehub-origin-auth: NODEHUB_ORIGIN_SECRET`,
  `x-nodehub-client-ip`, and the visitor's own `Cookie`. The secret stays in
  the server process; only response bodies the browser could read itself are
  sent on. It accepts only an allowlist (`SERVER_READS`), only a complete `ok`
  envelope for the exact route, and gives up after 4 s.
- `app/(workspace)/server-reads.tsx`: a page names its reads in the static
  frame (`<template data-nodehub-read-expected>`), and a `<Suspense>` boundary
  streams each body as `<template data-nodehub-read>` (empty on any failure).
  The reads start after `await connection()`: the in-process BFF calls
  `Date.now()`, which aborts a runtime prefetch and used to run every read
  twice per request (`scripts/next-server-reads.test.mjs`).
- `src/lib/session-read-cache.ts`: the first browser read of such a route in
  this document takes the streamed body from the DOM instead of the network
  (waiting, at most until the document finishes streaming, if it has not
  arrived). Bodies are read from the DOM, not passed through React props,
  because React can hydrate a streamed boundary seconds after the workspace
  has already asked for its data. A body is used once and only by the first
  session the document opens; any later session, refresh or write drops them.
  The Vite build never has such templates, so it always reads from the network.

| Section | Server data (streamed) | Still client-fetched |
| --- | --- | --- |
| Overview | `/api/dashboard/summary`, `/api/statistics?page=1` | dashboard layouts, fleet scan, daily allocations, messages inbox, tasks warm-up |
| Licenses | `/api/licenses/pending-rewards` | the license catalog (`/api/licenses/inventory`): its request (`view=head`, `since=…`, full) depends on the catalog cached in this browser's IndexedDB, which the server cannot see |
| All other sections | none | everything, as before |

The UI itself still renders on the client (`src/App.tsx` owns session, wallet
and every section component); server data removes the browser round trips,
not the client render. Converting a section to Server Component UI would mean
moving its session-dependent state out of `App.tsx` first.

### Not built

- A public network-stats page: there is no public, non-wallet statistics
  endpoint. The only anonymous upstream reads are `kyc.countries` and
  `bridge.config` (`server/public-canary.mjs`); every statistics route is
  account-scoped. Revisit if the API adds one (then `"use cache"` +
  `cacheLife`, revalidated by the `*/15` cron through `revalidateTag`).

### Remaining work

- More sections on server data: Rewards (`/api/rewards/*?page=1`), Bridge
  (`/api/bridge`) and Account/Security/Settings (`/api/account/status`) are
  plain GET entry reads and could join `SERVER_READS` the same way.
- Server-rendered section UI, once session state is lifted out of `App.tsx`.
- Drop the Vite build when the Worker no longer serves `dist/` (see the top of
  this file).

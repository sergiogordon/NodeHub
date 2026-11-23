# Vercel front door

Vercel builds the Next.js app (`app/`, wrapping the same `src/`) and proxies
`/api/*` and `/widget.js` to the existing Cloudflare Worker, which stays the
system of record (D1, Queue, `*/15` cron). The Vite build (`dist/`) is still
produced for the Worker and Node profiles and the client audits. See
`docs/architecture/nextjs-migration.md` for the phases.

```
browser -> Vercel (Next.js + proxy.ts) --/api/*, /widget.js--> Worker origin hostname
```

## Pieces

- `vercel.json` is generated (`npm run vercel:config`, CI-checked by `scripts/vercel-config.test.mjs`)
  and only names the framework (`nextjs`) and `npm run build:vercel` (= `next build`).
- `next.config.ts` applies `nextHeaders()` and `nextRewrites()` from `scripts/vercel-config.mjs`:
  the Worker's static security headers (minus the CSP), the cache and content-type rules for
  `public/` files, and the exact `/docs/license-pass` rewrite. No catch-all rewrite, no `crons`.
- Pages: `/`, `/privacy`, `/terms`. Any other path renders `app/not-found.tsx` with status 404,
  which mounts the SPA so it shows the branded not-found page (what `dist/404.html` did).
- `proxy.ts` (Next.js proxy, Node.js runtime) does two things:
  - Documents: a fresh nonce per request, a CSP from `contentSecurityPolicyWithNonce()` in
    `server/front-door-csp.mjs` (the Worker's policy with `'nonce-…'` in place of hashes), set
    on the response and on the request so Next.js stamps its inline scripts. The root layout
    reads `x-nonce` for the theme script. `next dev` alone adds `'unsafe-eval'`.
  - `/api/*` and `/widget.js`: rewrites to `NODEHUB_ORIGIN_URL` + path + query and sets,
    overwriting client values:
    - `x-nodehub-origin-auth: <NODEHUB_ORIGIN_SECRET>`
    - `x-nodehub-client-ip: <x-real-ip, else first x-forwarded-for>`
    If either env var is missing or invalid it returns 503 `no-store` and never proxies.

## Environment variables (Vercel project, Production only)

| Name | Notes |
| --- | --- |
| `NODEHUB_ORIGIN_URL` | Worker origin hostname, e.g. `https://origin.manage.unetworknodes.io` |
| `NODEHUB_ORIGIN_SECRET` | Sensitive. Must match the Worker's expected value. Never commit it. |

Preview deployments have no secret, so their `/api` and `/widget.js` return 503 by design.

## Parity check

GET-only, no auth, no mutations:

```
npm run parity:vercel -- https://manage.unetworknodes.io https://<vercel-deployment-or-staging-host>
```

It compares status plus content-type, cache-control, CSP, HSTS, nosniff, referrer-policy,
frame-options and permissions-policy for `/`, a hashed `/assets/*` file, `/robots.txt`, `/sitemap.xml`,
`/llms.txt`, `/api/health` and `/does-not-exist`, and exits non-zero on any difference.
HSTS on Vercel uses the Worker's `HSTS_MAX_AGE` (imported from `server/runtime/node-runtime.mjs`), so it should match.

## Rollback

Reattach the Worker custom domain (`manage.unetworknodes.io`) to the Worker and repoint DNS.
The Worker still serves static assets and the API itself, so no Worker change is needed to roll back.

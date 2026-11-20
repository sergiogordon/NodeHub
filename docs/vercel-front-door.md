# Vercel front door

Vercel serves the Vite build (`dist/`) and proxies `/api/*` and `/widget.js` to the
existing Cloudflare Worker, which stays the system of record (D1, Queue, `*/15` cron).

```
browser -> Vercel (static dist + middleware.ts) --/api/*, /widget.js--> Worker origin hostname
```

## Pieces

- `vercel.json` is generated: `npm run vercel:config` (CI-checked by `scripts/vercel-config.test.mjs`).
  The CSP is `contentSecurityPolicy([])` from `server/static-policy.mjs`, the same source the Worker
  uses. `index.html` must keep zero inline scripts; the test fails if one appears.
- Build: `npm run build:vercel` = `npm run build` + `dist/404.html` (copy of `index.html`). Unknown
  extensionless URLs get that document with status 404 and `no-store`. There is no SPA catch-all
  rewrite and no `crons`. `/privacy`, `/terms` (and trailing-slash forms) are exact rewrites to `index.html`.
- `middleware.ts` (Routing Middleware, Node.js runtime, matcher `/api/:path*` and `/widget.js`)
  rewrites to `NODEHUB_ORIGIN_URL` + path + query and sets, overwriting client values:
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

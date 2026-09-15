# Cloudflare migration

Target: NodeHub runs as a Cloudflare Worker plus static assets, with D1 as the
shared transactional store, so the product is publicly hostable and safe for
more than one account. The plan is the pasted roadmap; this file records what is
actually true in the repository today, phase by phase.

## Guardrail

Product behavior, authentication, tenant isolation, Unetwork contracts, safety
gates, missing-data semantics, and review-before-send behavior do not change
during this migration. The Node profile stays available as the rollback until
the Cloudflare profile passes staging acceptance.

## What exists now

| Plan phase | Status | Evidence |
| --- | --- | --- |
| 1. Runtime boundary | Done | `server/runtime/node-runtime.mjs`, `server/runtime/http-bridge.mjs`, `server/runtime/cloudflare-runtime.mjs`, `server/cloudflare-worker.mjs` |
| 2. Wrangler configuration | Done for the runtime shell | `wrangler.jsonc` with `ASSETS`, `DB`, `NODE_ENV`, `BFF_MODE`, `UNETWORK_ALLOWED_ORIGINS`; `development`, `staging`, `production` environments |
| 3. Replace the Node HTTP boundary | Done | The Worker executes the same `createBffRequestHandler` the Node server runs; `server/cloudflare-runtime.test.mjs` covers the bridge contract |
| 8. Static frontend hosting | Done | The Worker serves `dist/` through the `ASSETS` binding with the same CSP, `nosniff`, `referrer-policy`, `frame-options`, cache rules, and no SPA fallback as `static-site.mjs` |
| 4. Storage interfaces | Not started | Session, tenant, and earning-history storage are still the Node stores selected by `*_STORE_PATH`/`*_STORE_KEY` |
| 5. D1 schema | Not started | The databases exist; no migrations are written yet |
| 6. D1 session store | Not started | Sessions are in-memory in the Worker, so an isolate recycle ends them |
| 7. D1 tenant store | Not started | Tenant directory is in-memory in the Worker |
| 8-10. Public auth acceptance, subscription persistence, Stripe webhook | Not started | Loopback-only live mode and the disabled mutation registry are unchanged |
| 11-14. Audit log, fleet-scan job, Durable Objects, R2 | Not started | No code yet; Durable Objects and R2 remain explicitly out of scope until justified |

Two configuration rules are load-bearing:

- `assets.run_worker_first` must stay `true`. Without it the asset server answers
  `/` and `/assets/*` before the Worker, and the static security headers are
  never applied.
- The Worker host check uses the first entry of `UNETWORK_ALLOWED_ORIGINS`, so
  each environment must declare exactly one origin for the domain it serves.

## Verified evidence

`npx wrangler deploy --dry-run` bundles `server/cloudflare-worker.mjs` with the
`DB` (D1), `ASSETS`, and var bindings, 35 asset files, ~450 KiB total.

`npx wrangler dev` (workerd, local) answers, with `UNETWORK_ALLOWED_ORIGINS`
set to the local origin:

```text
GET /              200  text/html, cache-control: no-store, CSP + nosniff + frame-options
GET /assets/*.js   200  immutable cache, correct content type
GET /api/health    200  {"status":"ok","mode":"live"} with strict-transport-security
GET /api/licenses  401  SIGN_IN_REQUIRED (anonymous, live mode)
GET /settings      404  no SPA fallback
Host: evil.example 421  canonical host enforced
```

`npm run verify` still passes for the Node profile, so nothing in this phase
changes the existing deployment.

## D1 databases

| Environment | Database | ID |
| --- | --- | --- |
| development | `nodehub-dev` | `eadf7118-d165-4bd8-ac94-b195920cf87c` |
| staging | `nodehub-staging` | `167f457a-fded-49a3-94ab-2d5b00b95869` |
| production | `nodehub-production` | `a271f28f-f14a-4ad4-996a-5da42b46418f` |

The `DB` binding name is the same in every environment; the IDs are not.

## Running it

```bash
npm run build        # vite build -> dist/
npm run cf:dev       # wrangler dev, http://localhost:8787
npm run cf:dry-run   # bundle and show bindings without deploying
npm run verify       # Node profile regression suite
```

Secrets (`NODEHUB_SESSION_KEY`, provider keys, Stripe webhook secret) belong in
Worker Secrets, never in `wrangler.jsonc`, `.env`, or the repository.

## Next

1. Storage interfaces plus D1 adapters for sessions, tenants, and observed
   earning history, with the migration files applied to `nodehub-dev` first.
2. Encrypted provider-token storage in D1, keyed by a Worker Secret, so sessions
   survive redeploys.
3. Environment-aware allowed origins, then public-origin authentication
   acceptance on `nodehub-staging`.
4. Billing webhook verification, plan entitlements, and the audit trail.

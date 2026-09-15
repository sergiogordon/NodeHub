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
| 4. Storage interfaces | Done | `server/storage/contract.mjs` defines the `hydrate()`/`flush()` lifecycle and `createStorageRegistry`; the request boundary in `server/bff.mjs` awaits both around every handler |
| 5. D1 schema | Done | `migrations/0001_init.sql`, 10 tables, applied to `nodehub-dev` (21 statements) |
| 6. D1 session store | Done | `server/storage/d1-session-store.mjs` + `server/storage/cloudflare-crypto.mjs`; 12 adapter tests and a live Worker round trip |
| 7. D1 tenant store | Not started | The tenant directory is still the Node file/in-memory store, so `accounts`/`organizations`/`subscriptions` stay empty in D1 |
| 8. D1 earning-history store | Not started | Observed scans still use the Node file/in-memory snapshot store |
| 9-10. Public auth acceptance, subscription persistence, Stripe webhook | Not started | The Cloudflare deployment shape is accepted by `assertProductionConfig`, but no public-origin acceptance run has happened and the disabled mutation registry is unchanged |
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

The D1 session store was then verified against a real local database, not only
against a fake:

```text
npx wrangler d1 migrations apply nodehub-dev --local   -> 21 commands executed
npx wrangler dev                                       -> D1, ASSETS and the
                                                          Worker Secret bound
POST /api/auth/challenge                               -> 200, cookie set
SELECT ... FROM auth_challenges                        -> 1 row, message is
                                                          "v1." ciphertext
# the Worker was then fully restarted
POST /api/auth/verify (same cookie, bogus signature)   -> WALLET_SIGNATURE_INVALID
SELECT count(*) FROM auth_challenges                   -> 0
```

The second `verify` is the redeploy-survival proof. A fresh isolate had to
decrypt the challenge message from D1 and match it byte for byte before it could
reach signature recovery; a challenge that had not been hydrated would have
failed earlier with `SIGN_IN_CHALLENGE_EXPIRED_OR_INVALID`. The row count going
to zero shows the consumed challenge was deleted through the same flush.

## D1 databases

| Environment | Database | ID |
| --- | --- | --- |
| development | `nodehub-dev` | `eadf7118-d165-4bd8-ac94-b195920cf87c` |
| staging | `nodehub-staging` | `167f457a-fded-49a3-94ab-2d5b00b95869` |
| production | `nodehub-production` | `a271f28f-f14a-4ad4-996a-5da42b46418f` |

The `DB` binding name is the same in every environment; the IDs are not.

## Storage boundary

The application layer was written against synchronous in-process stores, and a
database is not synchronous. Rather than rewrite the call sites, the contract in
`server/storage/contract.mjs` keeps the existing read/mutate surface and adds two
lifecycle calls that the request boundary owns:

| Call | Meaning |
| --- | --- |
| `hydrate()` | Load the working set before the first read of an isolate |
| `flush()` | Await every queued write, and fail the request if one did not land |

`server/bff.mjs` awaits `hydrate()` before the handler and `flush()` after it.
The Worker bridge buffers the response, so a failed write replaces a buffered
`200` with a clean `500` instead of confirming state D1 does not have. The
in-memory and encrypted-file adapters implement neither call, so the Node
profile is unchanged.

### What is encrypted, and what is not

The D1 session adapter encrypts the provider access token, the provider refresh
token, and the SIWE challenge message with AES-256-GCM. Each ciphertext is bound
to its own row and column as additional authenticated data, so a value copied
from another session, or from the refresh column into the access column, fails
to decrypt instead of silently becoming that session's token.

An unreadable row is scoped to that row: it is excluded from the working set,
left in the database for investigation, and counted, so one poisoned record
cannot take down every account served by the isolate. The exception is a table
where *every* row is unreadable, which is what a wrong storage key looks like;
that fails closed, because it must never be reported as "this account has no
sessions".

Wallet address, Unetwork subject, origin, chain id, and expiry are stored in the
clear. They are the identity columns the schema indexes and the plan defines as
plain columns on `accounts`/`organization_members`, and the Node file adapter
cannot offer the same guarantee once more than one account shares a database.
This is a deliberate change from the single-file envelope, recorded here so it
is not mistaken for an oversight.

### Known limits

- The session working set is bounded (256 sessions, 256 challenges) and is
  loaded whole per isolate; exceeding either bound fails loudly rather than
  truncating. Tenant and earning-history working sets are not yet
  database-backed, so that bound has not been exercised.
- A failed write leaves the affected records dirty and retries on the next
  flush. A session whose write failed after the upstream exchange leaves an
  unreferenced row behind; the session TTL bounds it.
- `flush()` drains every delta, including one a concurrent request queues while
  the write is suspended, so two overlapping requests in one isolate cannot drop
  each other's write.

### Public hosting stays closed

`server/storage/readiness.mjs` records which stores are durable enough for
public hosting, and `assertProductionConfig` refuses the
`cloudflare-workers` deployment shape until the tenant directory and observed
earning history are both database-backed. This is deliberate: a Worker can host
the BFF correctly while `authorize()` and `runMetered()` still read per-isolate
state, and deploying that would produce a durable sign-in over volatile
entitlements. The gate is code, not an environment variable, so it cannot be
configured away. Staging and production deployments therefore fail with
`PRODUCTION_TENANT_STORE_NOT_DURABLE` until the next phase flips the flag in the
change that makes it true.

## Running it

```bash
npm run build                              # vite build -> dist/
npx wrangler d1 migrations apply nodehub-dev --local
cp .dev.vars.example .dev.vars             # then set a real `openssl rand -hex 32`
npm run cf:dev                             # wrangler dev, http://localhost:8787
npm run cf:dry-run                         # bundle and show bindings without deploying
npm run verify                             # Node profile regression suite
```

`wrangler dev` loads `.dev.vars` and never uploads it. It is gitignored; the
example file carries a placeholder that must not be deployed.

Secrets (`NODEHUB_STORAGE_KEY`, provider keys, Stripe webhook secret) belong in
Worker Secrets, never in `wrangler.jsonc`, `.env`, or the repository.
`NODEHUB_STORAGE_KEY` is one 64-hex-character value from which each adapter
derives its own key with HKDF, so a leak of one store's derived key does not
open another.

## Next

1. D1 tenant store: move `accounts`, `organizations`, `organization_members`,
   `subscriptions`, `usage_counters`, and `billing_events` off the encrypted
   file, with transaction-safe provisioning so simultaneous authentication
   cannot create duplicate bindings.
2. D1 earning-history store, preserving observed-only semantics and the
   provider-native versus NodeHub-observed distinction.
3. Add the deferred `sessions.account_id` / `earning_history.account_id`
   references once the tenant store owns the write ordering.
4. Public-origin authentication acceptance on `nodehub-staging` using the
   separate staging database and secret.
5. Billing webhook verification, plan entitlements, and the audit trail.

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
| 7. D1 tenant store | Done | `server/storage/d1-tenant-store.mjs`; 16 adapter tests, plus a real-SQLite sign-in round trip |
| 8. D1 earning-history store | Done | `server/storage/d1-earning-history-store.mjs`; 17 adapter tests, plus a real-SQLite record/hydrate round trip |
| 9. Public-origin hosting | Done | Deployed as `nodehub-staging` and as `nodehub` for production; each public HTTPS origin issues an encrypted, `__Host-`-prefixed, `Secure`/`HttpOnly`/`SameSite=Strict` challenge and rejects a foreign origin |
| 10. Public auth acceptance | Done | `scripts/cloudflare-acceptance.mjs` signs a real SIWE challenge with a real secp256k1 key against the deployed origin: 29/29 checks on both staging and production, then 12/12 after a redeploy including upstream revocation on logout. A cross-isolate staleness defect that failed about 40% of sign-ins is fixed by the read-through described below |
| 11. Subscription persistence + Stripe webhook | Done | `server/billing-boundary.mjs` + `server/stripe-signature.mjs`, route in `server/bff.mjs`; 7 route tests and 12 signature tests, including replay, conflict and customer-mismatch paths |
| 12. Audit log | Done, all eleven events | `server/audit-log.mjs` (the rules) with `server/storage/audit-store.mjs` and `server/storage/d1-audit-store.mjs`; account, login, session-refresh, logout, subscription, fleet-scan start/completion, billing-delivery, metered message-assist and authorization-denied events, each written by the path that owns it (`server/bff.mjs`, `server/wallet-session.mjs`, `server/fleet-scan-service.mjs`), metadata bounded to an allowlisted set of scalars per event type, and a refused or failed write counted and logged instead of failing the request |
| 13-14. Fleet-scan job, Durable Objects, R2 | Partial | `server/fleet-scan-service.mjs` runs the `/api/statistics/fleet-performance` scan as a bounded, account-scoped job — durable id, executor, start time and a six-field outcome — with the same response, envelope and error codes; the executor argument is the drop-in seam for a Queue/Workflow consumer. The job store is durable: `server/storage/d1-fleet-scan-store.mjs` writes the summary to `fleet_scan_jobs` (`migrations/0002_fleet_scan_jobs.sql`), the request boundary hydrates and flushes it with the other adapters, and `server/bff.mjs` selects it whenever the D1 binding is present. A Queue/Workflow executor, Durable Objects and R2 remain out of scope |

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

### The whole store set against a real database

`server/storage/d1-sqlite-integration.test.mjs` runs the committed migration and
the real adapters against a real SQLite engine behind a D1-shaped API
(`server/storage/d1-sqlite-shim.mjs`), because a hand-written fake proves
behaviour but not SQL. It signs in through the real BFF with a real signature and
then reads the database directly:

```text
migrations/0001_init.sql applied            -> 10 tables; duplicate subject rejected by
                                              UNIQUE, mixed-case wallet rejected by CHECK
sign-in                                     -> accounts, organizations, members,
                                              subscriptions and sessions rows written
sessions.encrypted_access_token             -> "v1.<iv>.<ciphertext>", no plaintext token
auth_challenges after the exchange          -> 0 rows, deleted before the 200
adapters rebuilt over the same database      -> the same cookie still authenticates
second identity                              -> its own account id, never the first
usage_counters after a metered consume       -> the row appears and /api/session reports it
earning_history record + fresh hydrate       -> observed days round-trip; the gap day is absent
```

### Deployed staging acceptance

`npx wrangler deploy --env staging` published `nodehub-staging` at
`https://nodehub-staging.nodehub-uno.workers.dev` with the `nodehub-staging` D1
database (21 migration statements applied remotely) and a staging-only
`NODEHUB_STORAGE_KEY` Worker Secret.

```text
GET /                       200  text/html, CSP, HSTS, x-frame-options, no-store
GET /api/health             200  {"status":"ok","mode":"live"}
GET /api/session            200  {"authenticated":false} (anonymous)
POST /api/auth/challenge   403  CORS_ORIGIN_NOT_ALLOWED  (foreign Origin)
POST /api/auth/challenge   200  __Host-nodehub_challenge; Path=/; HttpOnly;
                                SameSite=Strict; Max-Age=300; Secure
  D1 SELECT auth_challenges 1 row, message stored as "v1.<iv>.<ciphertext>"
  SIWE statement            "unitynodes.io wants you to sign in ..." (provider audience)
POST /api/auth/verify      400  WALLET_SIGNATURE_INVALID   (bogus signature)
  -> the challenge had to be decrypted out of D1 to reach ECDSA recovery
```

That was the public-origin proof for everything except the wallet-signed
exchange. The assumption recorded here — that the exchange needs a real
Unetwork account, because the upstream is not stubbable in a deployed Worker —
was wrong twice over, and both errors are worth keeping:

1. The exchange does **not** need a populated account. Unetwork's GoTrue
   provisions a first identity on `grant_type=web3`, so a throwaway key
   completes the exchange and lands on an empty account. What it reaches is
   real product data (all zeros, because the wallet owns nothing), never a
   fixture.
2. The Worker could not have completed the exchange with any key. See
   [The transport defect](#the-transport-defect) — every upstream call from the
   Worker was failing, and this section's "bogus signature" result was being
   read as a transport success.

### The transport defect

`server/provider-http.mjs` passed `redirect: "error"`, which Node accepts and
workerd rejects outright:

```text
TypeError: Invalid redirect value, must be one of "follow" or "manual"
("error" won't be implemented since it does not make sense at the edge; use
"manual" and check the response status code).
```

The throw happened before a request was sent, so `PROVIDER_NETWORK_ERROR`
covered every upstream call the Worker made. Every anonymous route kept working,
which is why a deploy and a challenge/verify acceptance run both looked healthy:
nothing signed in, so nothing called upstream. The first real sign-in produced
`502 PROVIDER_NETWORK_ERROR` at the exchange.

The rule the option expressed is still enforced — the request asks for manual
redirects and a 3xx or `opaqueredirect` response is refused as
`PROVIDER_REDIRECT_BLOCKED`, so a provider redirect can never carry the
publishable key to another host. `server/bundle-audit.mjs` already used exactly
that shape. The swallowed transport error now reports its name and cause,
because a generic code with no cause is what hid this.

`server/provider-http.test.mjs` pins the option the runtime accepts, the
refusal to follow a redirect, and the rest of the transport's status mapping.

### Wallet-signed acceptance, measured

`scripts/cloudflare-acceptance.mjs` (`npm run cf:accept`) is the execution half
of plan tasks 10 and 17. It drives a deployed origin over HTTPS, signs the
returned challenge with a real secp256k1 key, and checks the message against the
browser client's own `AUTH_CHALLENGE_INVALID` rules rather than a second copy of
them.

```text
staging    https://nodehub-staging.nodehub-uno.workers.dev   29/29, then 12/12 after a redeploy
production https://nodehub.nodehub-uno.workers.dev           29/29, then 12/12 after a redeploy
```

What those runs prove, per check:

```text
GET / and /api/*            served, CSP + HSTS + nosniff + frame-options intact
foreign Origin              403 CORS_ORIGIN_NOT_ALLOWED
second hostname             421 (loopback pair; the check keys off the request URL)
challenge cookie            __Host-, Secure, HttpOnly, SameSite=Strict
SIWE message                unitynodes.io audience, lowercase address, chain id,
                            nonce, NodeHub origin in statement and Resources
other wallet's signature    400 WALLET_SIGNATURE_MISMATCH
replayed challenge          400 SIGN_IN_CHALLENGE_EXPIRED_OR_INVALID
real signature              200, accountId acct_..., session cookie issued
/api/session                the signed-in wallet
9 client account reads      200 state=ok  (/api/account/status,
                            /api/dashboard/summary, /api/licenses,
                            /api/rewards/allocations, /api/rewards/withdrawals,
                            /api/statistics/earning-licenses,
                            /api/statistics/fleet-performance,
                            /api/reference/bridge-config,
                            /api/reference/kyc-countries)
client subject selector     400 CLIENT_SUBJECT_SELECTOR_NOT_ALLOWED
redeploy, same cookie       still authenticated, and all nine reads still answer
logout                      200 upstreamRevoked=true, then anonymous
```

### Signed-in browser pass

`scripts/browser-acceptance.mjs` is the half `cf:accept` cannot reach. It
injects an EIP-1193 provider backed by a throwaway secp256k1 key into a real
Chrome context, signs in through the UI, walks every route, and signs out.

```text
staging    sign-in ok, 13/13 routes rendered, 0 console errors, 0 failed requests
production sign-in ok, wallet shown in the shell, 13/13 routes, 0 console errors,
           0 failed requests, signed out at the end
```

`cf:accept` passing while this failed is the whole point of running it: the
harness reads cookie headers, a browser has to store them. Recorded here because
the next person to trust a green acceptance run should know which claim it
actually supports.

Read back from the production database while a session was live:

```text
accounts 2  sessions 1  subscriptions 2  auth_challenges 0
sessions.encrypted_access_token   "v1." + 1552 chars, no plaintext token
sessions.encrypted_refresh_token  "v1."
earning_history                   observed rows for the signed-in wallets
```

`auth_challenges` at zero is the consumption persisting; the session row is gone
after the resume phase signs out.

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

- Every working set is bounded. A set that is loaded whole per isolate fails
  loudly rather than truncating when it exceeds its bound: 10,000 tenants,
  50,000 billing events. Sessions and challenges are no longer loaded whole:
  they are read one row at a time by handle, and the working set an isolate
  keeps is capped at 128 rows each (`WORKING_SET_CAP` in
  `server/storage/d1-session-store.mjs`), evicting the oldest entry that has no
  unflushed delta. The deployment's live set no longer decides whether an
  isolate can serve a request, which is what the 256/256 ceiling did.
- A failed write leaves the affected records dirty and retries on the next
  flush. A session whose write failed after the upstream exchange leaves an
  unreferenced row behind; the session TTL bounds it.
- `flush()` drains every delta, including one a concurrent request queues while
  the write is suspended, so two overlapping requests in one isolate cannot drop
  each other's write.

### Cross-isolate visibility

`hydrate()` is memoized for the isolate's lifetime, and every lookup is a
synchronous `Map.get`. That made a record written by one isolate invisible to
another isolate that had already hydrated — for as long as that isolate lives.

Measured against the deployed staging Worker on 2026-09-15, five sign-in
attempts from one machine:

| Result | Count | Meaning |
| --- | --- | --- |
| `WALLET_SIGNATURE_INVALID` | 3 | the challenge was decrypted out of D1 by a fresh isolate |
| `SIGN_IN_CHALLENGE_EXPIRED_OR_INVALID` | 2 | the isolate had hydrated before the challenge existed |

About 40% of sign-ins failed, and the same staleness applies to sessions (random
`SIGN_IN_REQUIRED` for a valid cookie, and a logout that emitted no DELETE
because the delta is computed against a baseline that never held the row) and to
the tenant a session is bound to (`TENANT_NOT_FOUND` for a valid session).

The fix is a targeted read-through: a lookup that misses the working set loads
just that record by primary key from D1, inserts it, and retries once. The
loaders live on the D1 adapters, and the wiring is conditional on the loader
existing, so the Node profile is unchanged.

Re-measured after deploying it: 25 of 25 attempts on staging and 10 of 10 on
production reach the signature check, so the challenge is being read back from
D1 rather than assumed absent.

### Public hosting is now open

`server/storage/readiness.mjs` records which stores are durable enough for
public hosting, and `assertProductionConfig` refuses the
`cloudflare-workers` deployment shape until the tenant directory and observed
earning history are both database-backed. This is deliberate: a Worker can host
the BFF correctly while `authorize()` and `runMetered()` still read per-isolate
state, and deploying that would produce a durable sign-in over volatile
entitlements. The gate is code, not an environment variable, so it cannot be
configured away.

Both flags are now `true` because both adapters exist, so the gate admits the
`cloudflare-workers` shape: staging answers `/api/health` and issues a challenge
on its public origin with `NODE_ENV=production` set, which is the proof that the
assertion passes instead of throwing on the request path. The gate keeps a
deny-only parameter so `server/production-config.test.mjs` can still show that
removing the call reopens the shape, which is what stops the guard from quietly
becoming a no-op now that its flags are constants.

### Never hand-write tenant rows

Both tenant adapters fail closed when the `accounts` table yields rows it cannot
assemble into a complete tenant: an account whose organization or owner
membership is missing makes every request that needs the directory fail rather
than silently drop the account and provision a replacement. That is the correct
trade-off, and it means a manually inserted row outside the adapter is an
outage, not a shortcut.

### Two writers, one subject

Two simultaneous sign-ins for the same subject cannot create two accounts. The
identity rows are inserted with plain `INSERT`, so the
`accounts_subject_unique` index rejects the loser, the losing request fails with
`TENANT_DIRECTORY_BINDING_CONFLICT`, its hydration memo is dropped, and the next
request re-reads the winner and converges. The database, not the application, is
what makes the binding unique.

## Running it

```bash
npm run build                              # vite build -> dist/
npx wrangler d1 migrations apply nodehub-dev --local
cp .dev.vars.example .dev.vars             # then set a real `openssl rand -hex 32`
npm run cf:dev                             # wrangler dev, http://localhost:8787
npm run cf:dry-run                         # bundle and show bindings without deploying
npm run cf:accept                          # public-origin acceptance against the deployed origin
npm run verify                             # Node profile regression suite
```

`wrangler dev` loads `.dev.vars` and never uploads it. It is gitignored; the
example file carries a placeholder that must not be deployed.

Secrets (`NODEHUB_STORAGE_KEY`, provider keys, Stripe webhook secret) belong in
Worker Secrets, never in `wrangler.jsonc`, `.env`, or the repository.
`NODEHUB_STORAGE_KEY` is one 64-hex-character value from which each adapter
derives its own key with HKDF, so a leak of one store's derived key does not
open another.

## Production

`npx wrangler deploy --env production` published the `nodehub` Worker at
`https://nodehub.nodehub-uno.workers.dev`, bound to the `nodehub-production` D1
database with `0001_init.sql` applied (21 statements) and its own
`NODEHUB_STORAGE_KEY` Worker Secret, separate from staging's.

What the running origin was measured doing:

```text
GET /                       200  text/html, CSP, HSTS, nosniff, frame-options, no-store
GET /api/health             200  {"status":"ok","mode":"live"}
GET /api/session            200  {"authenticated":false} (anonymous)
POST /api/auth/challenge    403  CORS_ORIGIN_NOT_ALLOWED   (foreign Origin)
POST /api/auth/challenge    200  __Host-nodehub_challenge; Path=/; HttpOnly;
                                 SameSite=Strict; Max-Age=300; Secure
POST /api/auth/verify       400  WALLET_SIGNATURE_INVALID  (bogus signature)
GET /api/nope               404
GET /server/bff.mjs         404
```

Production was then re-deployed from the verified commit and re-measured with a
real signature: 29/29 checks, then 12/12 after a redeploy, in
[Wallet-signed acceptance, measured](#wallet-signed-acceptance-measured). The
`WALLET_SIGNATURE_INVALID` line above is what a bogus signature returns; it is
not evidence that the exchange worked, and it is kept here because believing it
was how the transport defect above survived a deploy.

Deploying from a clean worktree checked out at the verified commit is what makes
the deployed artifact the reviewed artifact:

```bash
DEPLOY_DIR=$(mktemp -d) && git worktree add --detach "$DEPLOY_DIR" <sha>
ln -s "$PWD/node_modules" "$DEPLOY_DIR/node_modules" && cp -R dist "$DEPLOY_DIR/dist"
(cd "$DEPLOY_DIR" && npx wrangler deploy --env production)
```

`UNETWORK_ALLOWED_ORIGINS` is the worker's own workers.dev hostname because the
Worker host check uses the first entry as the canonical origin. Replacing it with
a custom domain is a one-line change in `wrangler.jsonc`, and it must be made
together with the domain, or every request is refused as a foreign host.

The Node profile is untouched and still passes its own suite, so it remains the
rollback: `npm start` serves the same BFF from the file-backed stores.

## Next

1. Sign in on production with the real node-owning wallet. The acceptance harness
   proves the whole path with a throwaway key, which lands on an empty account:
   the remaining question is whether a *populated* Unetwork account's reads
   come back through the same routes at the volume they really are, which is the
   one thing a generated wallet cannot answer. `npm run cf:accept` is the same
   harness with `ACCEPT_PRIVATE_KEY` set.
2. A browser pass over the signed-in dashboard. Every route is proven to answer;
   `scripts/browser-acceptance.mjs` now renders all thirteen of them against the
   deployed origin with a real injected wallet. This is what found the Set-Cookie
   defect below: the API checks passed because the harness parses cookies itself,
   and only a browser has to actually store them. It signs out at the end, so it
   leaves no live session behind.
3. Choose the production domain, attach it to the `nodehub` Worker and update
   `UNETWORK_ALLOWED_ORIGINS` in the same change.
4. `sessions.account_id` / `earning_history.account_id` foreign keys. The write
   ordering is already correct (the tenant directory flushes first); this is the
   schema guard, and it needs a table rebuild because SQLite cannot add a
   constraint in place.
5. Audit trail follow-ups: all eleven events Task 14 names are recorded, so the
   only open item here is `logout`, which carries no account scope because the
   sign-out view is anonymous by construction. The trail is also optional on the
   Node profile (`NODEHUB_AUDIT_STORE_PATH` / `NODEHUB_AUDIT_STORE_KEY`), where it
   stays in memory when unconfigured; the D1 adapter is what makes it durable in
   the Worker. `session_refreshed` names the tenant a durable rotation extended
   and is filed only when the rotation landed; the fleet-scan pair names the
   tenant the scan ran for and carries the terminal status and elapsed time,
   never a payload, a license id or an upstream message.
6. Fleet-scan job durability. Done for the store. `server/storage/d1-fleet-scan-store.mjs`
   writes the six-field summary — identity, account scope, executor, timestamps
   and a bounded outcome, never the payload — to `fleet_scan_jobs`
   (`migrations/0002_fleet_scan_jobs.sql`), and `server/bff.mjs` selects it
   whenever the D1 binding is present while the Node profile keeps the
   in-memory store. The record is flushed by the request boundary, so a job
   started in one isolate is visible to a consumer in another through
   `loadJob()`; `settle()` stays first-writer-wins against a terminal status
   because no statement in the adapter can move a terminal row.
   `MAX_FLEET_SCAN_JOBS` (4096 records, terminal jobs kept for 15 minutes) is
   now the database's ceiling rather than a Map's: the insert statement counts
   the retained rows in the same statement it inserts, and a refusal is still
   `FLEET_SCAN_CAPACITY` rather than a dropped scan. Applying the migration is
   therefore part of deploying the Worker: a database that has only
   `0001_init.sql` cannot serve the fleet route. Every fixture that builds its
   schema from the committed migrations now applies both
   (`server/storage/d1-cross-isolate.test.mjs`,
   `server/storage/d1-sqlite-integration.test.mjs`, `server/audit-log.test.mjs`,
   `server/storage/d1-audit-store.test.mjs`, and the fleet-scan suite's own
   real-SQL layer), and `server/storage/cloudflare-wiring.test.mjs` counts the
   fleet store's retained-set read as part of the hydrate. The missing fixtures
   were a real break, not a tidy-up: the BFF hydrates every adapter before the
   handler runs, so a fixture holding only `0001` failed on
   `no such table: fleet_scan_jobs`. The remaining work is the consumer — a Queue
   or Workflow executor behind the same seam — which is what finally takes the
   scan out of the request.
7. `challenge()` still replaces a cookie-bound challenge by deleting the handle
   from the working set, so if that isolate had already evicted the row the
   `DELETE` is not emitted and the replaced row lives out its own five-minute
   TTL. Reads filter on `expires_at > ?`, so it is unreachable for a new
   challenge, but making it exact needs a read on the challenge-creation path.

## Resolved on the way

Four defects were found by insisting on an end-to-end measurement rather than a
plausible one. Three would have blocked the product rather than degraded it; the
fourth shipped, because a deployed page that renders in the wrong font and logs
a 404 on every load still looks healthy in a curl.

- **A browser could not sign in at all, and every check said it could.** The
  Worker's `http-bridge` collapsed an array-valued header with `join(", ")`, so
  the two `Set-Cookie` values `/api/auth/verify` sets — the session it just
  created and the challenge it just consumed — left as *one* comma-joined line.
  A browser parses that as a single cookie with a mangled attribute list and
  stores neither. The account was created, the exchange answered `200`, and the
  very next `/api/session` was anonymous, which the client reported as
  `SESSION_COOKIE_NOT_ESTABLISHED`. The Node profile was never affected (real
  Node http writes one line per element), and neither the 29- nor the 30-check
  acceptance run caught it: `scripts/cloudflare-acceptance.mjs` splits the header
  on `;` and takes the first name/value pair, so it recovered
  `__Host-nodehub_session=<handle>` out of the mangled line and passed every
  downstream check. Only a browser, which has to actually store the cookie,
  could tell the difference. The bridge now keeps Set-Cookie values separate and
  still comma-joins every other repeated header the way Node does
  (`server/runtime/http-bridge.mjs`), the acceptance harness asserts the shape a
  browser needs rather than the pair its own parser happens to salvage, and
  `scripts/browser-acceptance.mjs` is the check that would have caught it.

- **The upstream transport could not send a request at all** (see
  [The transport defect](#the-transport-defect)). Nothing the Worker does with
  Unetwork worked, including every signed-in read.
- **The 256-record session/challenge ceiling.** One isolate's `hydrate()`
  loaded the deployment's whole live set, so roughly the 257th concurrent
  session or live challenge failed every request a fresh isolate would have
  served. The read path is per record now, `hydrate()` proves the storage key
  against a bounded sample of live rows instead of loading the live set, and
  the working set is capped at 128 rows per isolate with eviction that skips
  any entry holding an unflushed write. Fail-closed behaviour is unchanged: a
  wrong secret or key version still fails, because nothing in the sample opens.
- **The deployed type was never the type the design used.** `index.html` loaded
  Geist from `fonts.googleapis.com`, and the static policy this runtime applies
  is `style-src 'self'` — so the deployed page silently fell back to the system
  stack while local `npm run dev` showed the intended face. The asset router
  publishes `/` and `/assets/*` only, so the fix is not a `public/` file: the
  faces moved to `src/fonts.css` + `src/assets/fonts/`, which Vite emits as
  hashed `/assets/*.woff2`. The same run added the missing tab icon — every load
  logged a `/favicon.ico` 404 — built from the paths in
  `src/components/brand-mark.tsx` so the icon and the header cannot drift apart.
  Both are proved in a browser rather than by status code: `document.fonts`
  reports the faces loaded, and the measured text width for `"Geist", monospace`
  (590px) differs from the fallback (653px), which is what "the face is actually
  in use" looks like.

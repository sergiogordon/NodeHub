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
| 5. D1 schema | Done | `migrations/0001_init.sql`, 10 tables, applied to `nodehub-dev` (21 statements); `0002_fleet_scan_jobs.sql` adds the durable job table and `0003_account_foreign_keys.sql` adds the three deferred `accounts` references |
| 6. D1 session store | Done | `server/storage/d1-session-store.mjs` + `server/storage/cloudflare-crypto.mjs`; 12 adapter tests and a live Worker round trip |
| 7. D1 tenant store | Done | `server/storage/d1-tenant-store.mjs`; 16 adapter tests, plus a real-SQLite sign-in round trip |
| 8. D1 earning-history store | Done | `server/storage/d1-earning-history-store.mjs`; 17 adapter tests, plus a real-SQLite record/hydrate round trip |
| 9. Public-origin hosting | Done | Deployed as `nodehub-staging` and as `nodehub` for production; each public HTTPS origin issues an encrypted, `__Host-`-prefixed, `Secure`/`HttpOnly`/`SameSite=Strict` challenge and rejects a foreign origin |
| 10. Public auth acceptance | Done | `scripts/cloudflare-acceptance.mjs` signs a real SIWE challenge with a real secp256k1 key against the deployed origin: 29/29 checks on both staging and production, then 12/12 after a redeploy including upstream revocation on logout. A cross-isolate staleness defect that failed about 40% of sign-ins is fixed by the read-through described below |
| 11. Subscription persistence + Stripe webhook | Done | `server/billing-boundary.mjs` + `server/stripe-signature.mjs`, route in `server/bff.mjs`; 7 route tests and 12 signature tests, including replay, conflict and customer-mismatch paths |
| 12. Audit log | Done, all eleven events | `server/audit-log.mjs` (the rules) with `server/storage/audit-store.mjs` and `server/storage/d1-audit-store.mjs`; account, login, session-refresh, logout, subscription, fleet-scan start/completion, billing-delivery, metered message-assist and authorization-denied events, each written by the path that owns it (`server/bff.mjs`, `server/wallet-session.mjs`, `server/fleet-scan-service.mjs`), metadata bounded to an allowlisted set of scalars per event type, and a refused or failed write counted and logged instead of failing the request |
| 13-14. Fleet-scan job, Durable Objects, R2 | Partial | `server/fleet-scan-service.mjs` runs the `/api/statistics/fleet-performance` scan as a bounded, account-scoped job — durable id, executor, start time and a six-field outcome — with the same response, envelope and error codes; the executor argument is the drop-in seam for a Queue/Workflow consumer. The job store is durable: `server/storage/d1-fleet-scan-store.mjs` writes the summary to `fleet_scan_jobs` (`migrations/0002_fleet_scan_jobs.sql`), the request boundary hydrates and flushes it with the other adapters, and `server/bff.mjs` selects it whenever the D1 binding is present. A Queue/Workflow executor, Durable Objects and R2 remain out of scope |

### Audit events in production, measured

Production `audit_events` holds 121 rows covering 7 of the eleven event types
the plan names:

```text
login_failed           28
account_created        21
login_success          21
fleet_scan_completed   17
fleet_scan_started     17
logout                 14
session_refreshed       3
```

The other four — `subscription_changed`, `message_assist_used`,
`billing_event_processed` and `authorization_denied` — have not occurred in
production: no webhook has been delivered, nothing has been metered, and no
denial has been recorded there. They are not missing from the implementation:
`server/audit-log.mjs` defines all eleven events with their allowlisted
metadata fields, and `server/audit-log.test.mjs` plus
`server/storage/d1-audit-store.test.mjs` cover the four. The row counts measure
what production has done, not what the code can write.

## Phase 13 and Phase 14 decisions

The plan asks for a decision on Durable Objects and R2 rather than adding them
by default. Both were evaluated and neither was added, and each carries the
trigger that would reverse the decision.

**Phase 13, Durable Objects: not added.** The only serialization requirement
identified is one assist preparation per tenant at a time, which the existing
D1-backed paths plus the app's per-tenant capacity counters already bound. The
current product has no live collaboration, no WebSocket state, no distributed
lock and no high-contention message operation, so a Durable Object would add a
second consistency model without a measured need. Revisit this if concurrent
writes to one tenant's assist state from different isolates need strict
serialization, or if a live or collaborative feature is added.

**Phase 14, R2: not used.** There is no export, generated CSV, report or
uploaded-artifact workflow yet, D1 remains the source of truth for application
state, and D1 Time Travel covers the backup need. Revisit this when a
customer-facing export or report, or an uploaded artifact, has to be stored.

This agrees with the phase table above, which keeps "13-14. Fleet-scan job,
Durable Objects, R2" at Partial: the fleet-scan job is durable, and the
Queue/Workflow executor, Durable Objects and R2 remain out of scope.

## The license index could not be built on one invocation either

The fleet scan was not the only read that exceeded one invocation. Search over
the account-wide license inventory — the Licenses page, and the same index behind
Tasks, Messages and License Pass — was broken in production for the same reason,
and the scan's fix did not cover it:

```text
provider_fetch_failed
  path:    /functions/v1/licenses_get_licenses
  message: Too many subrequests by single Worker invocation.
request:   GET /api/licenses/search?q=Zina&page=1&pageSize=100
wallTime:  12048
```

At 20 rows a page a 5,005-license index costs 251 reads plus membership. The
scan's answer was to probe for the largest page the provider honors, so the same
probe was tried here first, and the measurement retired the idea honestly: a
1000-row page is refused outright by this endpoint and so is every larger one —
the ladder asked for 1000, 500 and 250 and was refused three times
(`{"probes":3,"probeHonored":false,"probeFellBack":true,"pageSize":100}`),
landing back at the 100-row ceiling the request contract already knew about. At
100 rows a page the index needs 51 reads, still past 50. Unlike the scan, this
read has no large page to discover, and the deployment is on the Workers Free
plan where the ceiling cannot be raised.

So the index is now **durable and resumable** instead of one-shot.
`migrations/0004_license_index.sql` adds `license_index_state` and
`license_index_records`; `0005_license_index_chunk_ceiling.sql` restates the
chunk-index ceiling for the chunk size the row limit actually allows. Both are
applied to `development`, `staging` and `production`.
`server/storage/d1-license-index-store.mjs` persists one account's progress and
its projected records in 200-record chunks; a build spends at most its budget of
provider reads per invocation, queues every page it read, and the client
continues the build while the page is open. A complete, fresh index is served
from D1 with **no upstream inventory read at all**, which is what makes search
nearly instant rather than merely correct.

### License Pass schema status

`migrations/0006_license_pass.sql` is applied to both remote databases. The
reviewed run on 2026-09-17 applied it to `nodehub-staging` at 03:19:52Z and to
`nodehub-production` at 03:20:43Z; read-back at 03:20:18Z and 03:21:03Z found no
pending migrations, all four License Pass tables and seven indexes in each
database, and HTTPS health responses at both origins. The deploy workflow
deliberately does not apply D1 migrations, so future schema changes remain a
separate reviewed step. License Pass routes now have the schema they expect.
The reviewed main push `a6c0027` subsequently published the Worker through
the normal staged flow; run 35178167813 completed staging acceptance,
production deployment, and the read-only production smoke check.

One chunk is 200 records because 400 do not fit: a projected record serializes
to 589 characters with every provider string absent and 1,039 with generous ones
(a 100-character alias, 64-character ids, a 200-character flag reason), so 400
records is 236 KiB to 416 KiB against the 256 KiB row ceiling while 200 records
is 118 KiB to 208 KiB. The adapter's capacity check derives itself from that
constant, so the code and the migration cannot drift apart.

### The defect the deployment found

The first deployed revision of the durable store wrote only whole chunks, while
the state row counted every record the isolate held — including the trailing
partial chunk. Production held exactly that disagreement:

```text
license_index_state   : indexed_count = 300, provider_total = 5005, complete = 0
license_index_records : 0 rows
```

The read path refuses a state row its chunks do not back — correctly: that check
is what stops a truncated row set from being served as an account's inventory.
The writes were wrong, not the check. Because the check fired, every request
dropped the row set and restarted the build from zero, so the index could never
complete and the page never left "building". The flush now persists the trailing
partial chunk with the state row that counts it, and a local reproduction of the
production row set (one line returning the whole chunks without the trailing
partial) fails without that change and resumes cleanly with it.

### Measured on production, against the real 5,005-license account

The rows below record a build that completed. That run is history rather than
the state of the index today: read again on 2026-09-15T13:00Z, the index is
mid-rebuild, and the read-back is recorded under the table.

| Step | Result |
| --- | --- |
| First build, driven by the page | completes across invocations; `indexed 5005 / provider_total 5005, complete 1, 26 chunks` |
| Alias search `Sunday` | `1 of 1 indexed licenses` in 1.3 s including the debounce and the round trip |
| Last-four search `0355` | `3 of 3 indexed licenses` in **283 ms** — the search that used to take 15–20 s and then fail with a 502 |
| Browsing with no query | `100 of 5,005 indexed licenses` served from the stored index, no upstream inventory read |

Read from `nodehub-production` D1 at 2026-09-15T13:00Z, the index is not
complete:

```text
license_index_state    1 row (the operator's own account)
  next_offset          2900
  indexed_count        2900
  provider_total       5005
  complete             0
  page_size            100
  started_at           2026-09-15T10:28:22.820Z
  indexed_at           null
  updated_at           2026-09-15T10:28:48.582Z
license_index_records  15 chunks, chunk_index 0..14 contiguous, 1,883,143 bytes total
```

The stored index currently covers 2,900 of the provider's 5,005 records,
`complete` is 0, no `indexed_at` exists, and the last write was 10:28:48Z,
before PR #7 merged at 11:37:30Z and before the redeploy at 12:16Z. The build
is the designed resumable kind and is driven by the page, so it continues from
2,900 on the next use rather than restarting, and the row's 15 contiguous
chunks back its own `indexed_count`, which is what the read path requires
before it trusts a row. It is neither stuck nor complete. D1 still holds no
`:refresh` slot for the account.

The index is served whenever the store holds a complete snapshot. Past its TTL
that snapshot is still served, with a refresh beside it ("Indexing N of 5,005
licenses… The complete snapshot remains visible while it finishes."), and the
replacement is built behind that answer over the next requests, replacing the
snapshot only once it reaches the provider's own total. Only a snapshot past its
six-hour maximum age, no snapshot at all, or a verified alias write asks the
operator to wait, and a build in progress is reported as progress ("Indexing N of
5,005 licenses…"), never as an empty or failed inventory. That is the deployed
behaviour now, not only the worktree's: the durable index fix (PR #7) is
deployed, so the deployed Worker resumes the stored build from where it left
off rather than rebuilding in front of the search.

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

### Merged to `main`, redeployed, and re-verified

The work this file describes is on `main` now, not only on the branch it was
built on: PR #7 merged at 2026-09-15T11:37:30Z as `6aca857` ("Merge pull request
#7 from sergiogordon/codex/durable-license-index"), and PR #8 merged at
2026-09-15T12:13:54Z as `41419f5` ("Merge pull request #8 from
sergiogordon/codex/acceptance-target"). Three commits landed on top of those,
pushed straight to `main` rather than through a pull request: `25866a9` ("Serve
NodeHub from manage.unetworknodes.io") at 2026-09-15T13:43:26Z, `a883c72`
("Complete an empty fleet's license index instead of failing closed") at
2026-09-15T13:56:34Z, and `dad2251` ("Revoke a replaced challenge handle in the
database, not only in the working set") later the same day. Those three are the
whole runtime delta since `41419f5`: `git log --oneline 41419f5..HEAD -- server
src index.html vite.config.ts` returns exactly them and nothing else.
`6aca857`, `41419f5` and `eda7e45` are ancestors of `main`, verified with
`git merge-base --is-ancestor`.

```text
deployed revision          5188ab1  the beacon policy (c5c3606, 5188ab1) on top
                           of b8db201; b8db201, 25866a9, eda7e45, 41419f5 and
                           6aca857 are all ancestors of it. Commits to this file
                           after it are documentation only
runtime since 41419f5      a883c72, dad2251, 25866a9, c5c3606 and 5188ab1 only
workflows                  Verify and Open Code Review both pass on the pushes
                           carrying c5c3606 and 5188ab1, and on the a883c72 push
production worker version  6b29a1d6-da6d-4602-961b-4085124fad5d
                           e48e78ff-8703-4cbe-9b56-98e48bd6ddba immediately before it
staging worker version     600765c3-74d8-4766-9fd1-4d4ca35d3b05
                           cc1cdb7e-cc2c-46d1-9f1e-97bd0fb3fbcc immediately before it
served assets              assets/index-Bhj_o_3S.css   assets/index-D89do0Rr.js
                           unchanged from the previous deploy, because the delta
                           is server-side only; still sha256-identical to a
                           local `npm run build`
public-origin acceptance   production 30/30, staging 30/30
redeploy survival          production 12/12 and staging 12/12
migrations                 no migrations to apply on development, staging and production
NODEHUB_STORAGE_KEY        present as a Worker Secret in staging and production
```

The delta `6aca857..41419f5` touches only four files and no runtime code:
`docs/architecture/cloudflare-migration.md`, `scripts/acceptance-target.mjs` (new),
`scripts/cloudflare-acceptance.mjs`, `scripts/cloudflare-acceptance.test.mjs`
(new) — 247 insertions, 4 deletions. The served asset filenames are what makes
the deployed bundle the `main` bundle rather than a near copy: Vite hashes
content into the name, so a different byte produces a different name, and both
names came back identical to a local build of `41419f5`; the served bytes were
then compared by sha256 against that build, on production and staging alike, so
the match is byte-for-byte rather than name-only. Public-origin
acceptance is 30/30 on each target, one check more than the 29 recorded above,
because the harness now also asserts that `/api/auth/verify` returns each cookie
as its own `Set-Cookie` header, which is the shape a browser needs. The staging
figure is from a run whose printed header named
`https://nodehub-staging.nodehub-uno.workers.dev` and whose session file was
named for that hostname; the production figure is from the production runs
described below.

The earlier run of this check stands as history: it was made against `main` at
`6aca857` with production worker version `a3a7619b` and staging versions
`08850358` first then `9893ca92`, and its acceptance numbers, its asset-name
argument, and the target-resolution defect it exposed are all still accurate for
that revision. Public-origin acceptance and redeploy survival were re-run
against both targets after the PR #8 redeploy, and the two version ids above are
the ones that served those runs.

A staging claim stood in this file before it was earned, and the harness is why.
The script resolved its target from `ACCEPT_BASE_URL` alone and never read
`process.argv`, so `npm run cf:accept -- https://nodehub-staging.nodehub-uno.workers.dev`
deployed nothing different and drove production: the run this file first
recorded as "staging 30/30" was a second production acceptance, and it
provisioned its tenant in the production database. Nothing about the resume-file
naming was wrong — the file was named for the host the run actually reached —
which is exactly why the run looked like a staging run that wrote a production
file. The target was the defect, not its name. The script now resolves the
target as `ACCEPT_BASE_URL`, then a positional argument, then the production
origin, with `scripts/cloudflare-acceptance.test.mjs` covering those three cases
and the trailing-slash rule; the staging line above is from the run after that
fix, against the version id the staging deploy printed.

The redeploy-survival phase is 12/12 on production, and that is the only phase
that proves the thing it is named for: a fresh sign-in saved its cookie, a new
Worker version was deployed underneath it, and the resume then found the session
still authenticated with every account read still answering. The logout that
ends the phase revoked the session upstream and left the next `GET /api/session`
anonymous.

An earlier attempt at that same check reported eight `401 SIGN_IN_REQUIRED`
failures, and the honest reading of it is narrower than "the session was lost".
What is proven is that a fresh session survives a redeploy and that a cookie
which has been signed out is refused. The file that attempt replayed had been
written before an aborted run whose resume phase ends by signing out, so the
cookie it carried was already revoked upstream; the abort's internal timing is
not something these runs establish, and nothing here claims to know it. The
harness keeps one resume file per target hostname
(`/tmp/nodehub-acceptance-<hostname>.json`, or `ACCEPT_STATE_FILE`), so a replay
can only be wrong about the session, never about which target it belongs to.

Each acceptance run against production provisions a real account for its
generated wallet, because the exchange creates a first identity upstream and
`accounts` is then written by the sign-in path every other tenant uses. The
production D1 database therefore accumulates one throwaway tenant per run: 22 at
the time of writing, one of which is the operator's own, and one of which came
from the run that mistook staging for production.

The Open Code Review lane had an edge case of its own. A docs-only push to
`main` used to turn it red: push `0895bc5` changed one file,
`docs/architecture/cloudflare-migration.md`, across the range `41419f5..0895bc5`, and the
job failed as `NOT REVIEWED` with `OCR reviewed 0 files (status: skipped)` (run
34968152981). The check was right that nothing was reviewed and wrong that
anything was missing, because the range contained no code.

PR #9 ("Stop failing a review over a range with no code in it", merged
`eda7e45`) fixes it. `scripts/ocr-ci-review.mjs` now asks the CLI what it would
review before spending a model call: `ocr review --preview` describes the same
range, rule set and exclusions and makes no model call. A `reviewable_count`
above 0 runs the review unchanged; 0 with changed files present exits 0 with a
summary naming each skipped path and its reason and states plainly that this is
not a clean verdict on code, writing no report; and 0 with no changed files
stays a hard failure, where `OCR_ALLOW_EMPTY_REVIEW` is deliberately not
consulted because the CLI never ran. A preview that cannot be read fails closed,
and a file reporting `will_review: true` outranks a zero counter.

Measured against the real CLI:

```text
41419f5..0895bc5  reviewable_count 0 of total_files 1   (docs only)
6aca857..41419f5  reviewable_count 3 of total_files 4
```

On PR #9's final revision the review reported 0 critical, 0 high, 0 medium and
1 low. `npm run test:ci` is 63 tests.

## D1 databases

| Environment | Database | ID |
| --- | --- | --- |
| development | `nodehub-dev` | `eadf7118-d165-4bd8-ac94-b195920cf87c` |
| staging | `nodehub-staging` | `167f457a-fded-49a3-94ab-2d5b00b95869` |
| production | `nodehub-production` | `a271f28f-f14a-4ad4-996a-5da42b46418f` |

The `DB` binding name is the same in every environment; the IDs are not.
The staging and production databases are declared only inside the `env` blocks
of `wrangler.jsonc`, so `npx wrangler d1 migrations list nodehub-staging
--remote` without `--env staging` fails with "Couldn't find a D1 DB with the
name or binding"; add `--env staging` or `--env production` for those two.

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

### The fleet scan could not finish on one invocation, and now does

This was the one place where the Cloudflare profile did not carry the product,
and it was found by using it rather than by reasoning about it. The original
measurement is kept below as written, because it is what the fix was aimed at.

An operator signed into production with their real wallet and asked for the
earning-license counts. The request failed after about four seconds with a 502
and the UI showed "We couldn't load this section" — correctly refusing to draw a
guess. The Worker's own structured line named the cause:

```text
provider_fetch_failed
  path:    /rest/v1/rpc/statistics_license_performance
  message: Too many subrequests by single Worker invocation.
```

The arithmetic is unambiguous. `countEarningLicenses` reads the provider's
25-row page, matching the provider's own table, and re-reads membership before
and after, so a complete scan of an N-license fleet costs `N/25 + 2`
subrequests. The operator's fleet is 5,005 licenses: **203 subrequests**. A
Worker invocation gets **50** by default. The scan cannot reach the end of the
second page block, let alone the fleet, and it fails closed rather than
returning a partial count — which is the right failure, but it is still a
failure.

This is precisely the case the plan's Phase 12 anticipated ("Do not move this
immediately unless synchronous Worker execution proves problematic"). It has now
proven problematic, with a measurement rather than a hypothesis.

There are exactly two ways out, and they are not equivalent:

```text
1. Workers Paid plan + "limits": { "subrequests": 1000 }
   One line of config. 203 subrequests fits with headroom, and 1,000 also
   covers the scan's own MAX_LICENSES of 10,000 (400 pages + 2 membership
   reads). It is also the plan that unlocks the Queue/Workflow consumer the
   same phase calls for, so the scan can eventually leave the request path
   entirely. Cost: the Workers Paid subscription.

2. Several invocations, on the current plan
   Give the route an explicit page window and let the client walk the windows,
   aggregating only when every window reports complete coverage. Each request
   then spends its own 50-subrequest budget, so ~5 requests cover the fleet.
   No new spend, but it is a real change to a path whose whole design is
   "counts appear only when complete coverage is verified", and it moves the
   scan's shape — which is the shape Phase 12 wants anyway, just reached from
   the other direction.
```

#### The resolution: discover the page size instead of assuming it

Both routes out listed above assumed the scan would keep asking for 25 rows at a
time. It no longer does. `server/license-paging.mjs` probes the first page of a
scan for a much larger window and keeps whichever size the provider proved it
honors for that whole scan, so a scan never mixes page sizes. The first read
stands alone because it *is* the measurement; every later round keeps the same
four concurrent reads at that one size.

The probe had to be admitted by the request contract, and that is where the real
defect was hiding. `performanceRequest` validated its `take` through the shared
`pagedRequest`, whose 100-row ceiling is correct for the captured paged routes
and wrong for the one route whose page size is a variable. A 1000-row probe was
therefore rejected by this repository's own code, fell back to 25 on every scan,
and would have read as a working fix while changing nothing. The performance
route now owns an explicit ceiling, and a test pins the probe size to it so the
two cannot drift apart again.

A probe the provider refuses still retries once at 25 and continues, so the
degraded path is exactly the previous behaviour rather than a new failure, and
an outage still surfaces as itself.

Measured on production on 2026-09-15 against the operator's real 5,005-license
fleet, read back from the Worker's own log line:

```text
{"event":"license_scan_pages","source":"statistics.license-performance",
 "owned":5005,"pageSize":1000,"probeHonored":true,"probeFellBack":false}
```

The provider honors `pageLimit: 1000`, so a complete scan costs six pages plus
the two membership reads — **8 subrequests instead of 203** — against the same
50-subrequest ceiling that made it impossible. `/api/statistics/earning-licenses`
answered `200` in 2.7 s where it had failed at about four seconds, and
`/api/statistics/fleet-performance` returned all 5,005 rows through the same
probe.

The counts are the check that matters, because they are the part a wrong scan
could quietly get wrong. NodeHub's numbers and the provider's own Statistics
page, read in the same session:

| Window | NodeHub | Provider portal |
| --- | --- | --- |
| 24H rewards | $0.00 | 0.00 |
| 7D rewards | $69.40 | 69.39 |
| 30D rewards | $400.39 | 400.38 |
| Lifetime rewards | $3,330.24 | 3,330.24 |
| Earning licenses 24H / 7D / 30D | 0 / 376 / 969 | not shown as counts |

`earning_history` then recorded the observation itself — `total_licenses 5005`,
`last_24h 0`, `last_7d 376`, `last_30d 969` — so the observed-trend chart has a
real point instead of the empty state it had been showing.

That closed the scan's gap, but not every gap of that shape: the account-wide
license index behind search had the same defect and needed a different fix,
recorded under
[the license index](#the-license-index-could-not-be-built-on-one-invocation-either).
The paid-plan route is now an option rather than a
requirement for the scan: it would shrink the scan further and unlock the Queue/Workflow
consumer Phase 12 wants, but nothing depends on it any more.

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

`UNETWORK_ALLOWED_ORIGINS` names the origin the Worker is actually served from,
because the Worker host check uses the first entry as the canonical host and
refuses every other hostname with 421. It was the environment's own workers.dev
hostname, and it is now the custom domain: production is
`https://manage.unetworknodes.io` and staging is
`https://staging.unetworknodes.io`. The two are one change, not two — a route
attached without the matching origin refuses every request to the new host as a
foreign one, and an origin without the route refuses every request to the old
one. See [Custom domains](#custom-domains).

The Node profile is untouched and still passes its own suite, so it remains the
rollback: `npm start` serves the same BFF from the file-backed stores.

## Continuous deployment

`.github/workflows/deploy.yml` remains the manual beta-source validation
workflow; it does not deploy. `.github/workflows/cloudflare-release.yml` runs
after a successful same-repository `Verify` push to `main`. It performs a
read-only check that the verified commit is still the `main` tip and records
the SHA and approved publisher in the Actions summary. It does not build,
deploy, access Cloudflare credentials, contact staging, or apply migrations.

The approved production path uses the existing Cloudflare Workers Builds
trigger `NodeHub production (manual)` (`41eac24b-8389-43f0-b5b8-f5b4adf93210`).
Its safe metadata was checked on 2026-10-19: it points to
`sergiogordon/unetwork-uno-dashboard`, includes branch `main`, and has every
path excluded so normal pushes do not publish automatically. Before a publish,
confirm the exact reviewed merge SHA is still `main` and its required Verify
check passed. Start the existing trigger with that full SHA, review only the
safe build receipt for the same SHA and successful outcome, then run the
GET-only `npm run cf:smoke` against `https://manage.unetworknodes.io`. Do not
retrieve secret-bearing trigger settings or build payloads, use the retired
`staging.unetworknodes.io` host, or change WAF/Access rules to reach it.

`npm run cf:accept` is reserved for the local Workerd/Miniflare acceptance
harness. It uses ephemeral D1, synthetic credentials and data, a loopback
origin, stubbed provider egress that rejects unexpected destinations, and
temporary auth state with restrictive permissions. It never targets production
or staging and never creates real Stripe subscriptions or charges. The former
signed public-origin acceptance path is retired. `cf:smoke` remains GET-only;
do not run the write-capable `cf:accept` against a deployed origin.

The old staging deployment and WAF failure below are historical evidence only.
The staging host remains intentionally blocked; this release path does not
retry it or substitute another hostname. The existing GitHub `Production`
environment and Cloudflare secret names are preserved; do not read credential
values or bypass action-time grants. D1 migrations remain a separate reviewed
step. A merge alone does not prove that a Cloudflare build or smoke check passed.
the release workflow never runs a migration:

```bash
# Staging, when required by the reviewed migration plan
npx wrangler d1 migrations apply nodehub-staging --remote --env staging

# Production, after staging is verified
npx wrangler d1 migrations apply nodehub-production --remote --env production
```

The workflow expects `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` to be
available as GitHub secrets for its deploy steps. Worker secrets are untouched
by a deploy, so `NODEHUB_STORAGE_KEY` and the provider keys are not used by this
workflow.

The Vercel project left over from pre-Cloudflare hosting remains detached from
the repository unless and until the [Vercel front door](#vercel-front-door) is
set up. This workflow publishes the Worker; it does not change
Cloudflare's native build configuration. See [The retired Vercel
project](#the-retired-vercel-project).

## Vercel front door

Vercel is a serving target again, for the frontend only: it serves the static
build and its Routing Middleware proxies `/api/*` and `/widget.js` to this
Worker. The Worker stays the API, cron, queue and D1 host; no backend code runs
on Vercel. The public host (`manage.unetworknodes.io`) is whatever the DNS
cutover points at Vercel; the Worker is reached on a separate origin hostname.

### Origin-host trust contract

| Item | Where | Meaning |
| --- | --- | --- |
| `NODEHUB_ORIGIN_HOST` | Worker plain var | `origin.manage.unetworknodes.io`, set in `wrangler.jsonc` `env.production.vars`; the same hostname is attached as a second `custom_domain` route. |
| `NODEHUB_ORIGIN_SECRET` | Worker secret | Shared secret. Never in the repository or `wrangler.jsonc`. |
| `x-nodehub-origin-auth` | request header from Vercel middleware | Must equal the secret. |
| `x-nodehub-client-ip` | request header from Vercel middleware | One client IP. |

Behaviour (`server/runtime/origin-proxy.mjs`, `server/runtime/cloudflare-runtime.mjs`):

- If either variable is unset or empty (or the host is not a valid hostname, or
  equals the canonical host), the feature is off and the Worker behaves exactly
  as before: any non-canonical host gets 421.
- A request whose host equals `NODEHUB_ORIGIN_HOST` is accepted only when
  `x-nodehub-origin-auth` matches the secret, compared in constant time with
  WebCrypto (SHA-256 of both sides, then XOR). Anything else is a bare 421,
  identical to a foreign host. The header has no effect on the canonical host or
  any other host, and is stripped before the BFF sees the request.
- An authenticated request is rewritten to the canonical origin before the BFF
  runs: URL host and `Host` header become the canonical host, so the
  allowed-origin lookup, CSRF/Origin checks, `__Host-` cookies and the SIWE
  message behave identically to a direct canonical request. The browser's
  `Origin` and `Cookie` headers pass through untouched, so Vercel must forward
  them.
- Client IP: only for authenticated requests, a valid single IPv4/IPv6
  `x-nodehub-client-ip` replaces `cf-connecting-ip` (which would otherwise be
  Vercel's egress address). An invalid value (list, port, brackets, garbage)
  falls back to the existing behaviour. On every other request the header is
  ignored. This is the single helper `canonicalizeProxiedRequest`.
- On the origin host only `/api/*` and `/widget.js` reach the BFF; every other
  path (entry documents, `/assets/*`, `robots.txt`, ...) returns 404 because
  Vercel serves them.
- `scheduled` and `queue` handlers are unchanged.

### Hostname cutover (merge only after the DNS switch)

`manage.unetworknodes.io` moves from a Worker custom domain to a DNS-only
CNAME to Vercel. This change removes that custom-domain route from
`wrangler.jsonc` so a later `wrangler deploy` cannot reattach the hostname to
the Worker and pull traffic back from Vercel. Merge it immediately after the
cutover is verified, not before: while the Worker still owns the hostname,
deploying without the route would detach it outside the planned window.

Cutover state (2026-11-20): Worker `nodehub` serves the API on
`origin.manage.unetworknodes.io`; Vercel project `nodehub` serves the frontend
and proxies `/api/*` and `/widget.js`.

Rollback, in this order:

1. Freeze Worker deploys (no `wrangler deploy`, no Workers Builds trigger).
   With this change merged, a deploy would detach a dashboard-restored
   `manage.unetworknodes.io` custom domain again.
2. Delete the Vercel CNAME and reattach the Worker custom domain
   `manage.unetworknodes.io`. Verify TLS and `npm run cf:smoke`; the Worker
   still serves the static app.
3. Revert this change (restore the `manage.unetworknodes.io` route) and merge
   the revert before the next Worker deploy. Confirm that release's deploy
   output lists `manage.unetworknodes.io (custom domain)`, then lift the
   freeze.
4. Keep the proxy-capable Worker version running while DNS caches drain:
   clients still resolving to Vercel keep calling the origin host. Roll back
   Worker code to a pre-proxy version only as a separate step, after Vercel
   request logs show no `manage.unetworknodes.io` traffic for at least 60
   minutes.

### Release order

1. Serg sets `NODEHUB_ORIGIN_SECRET` as a Worker secret on `nodehub` (outside
   the repository), and the same value in the Vercel project.
2. Merge this change.
3. Run the existing manual Workers Builds trigger for the merged SHA; the
   deploy attaches the `origin.manage.unetworknodes.io` custom domain.
4. Confirm `cf:smoke` against `https://manage.unetworknodes.io` is green, and
   that `https://origin.manage.unetworknodes.io/api/health` returns 421 without
   the `x-nodehub-origin-auth` header.

Until the secret exists the origin host answers 421 to every request (the
feature needs both variables). The origin hostname was NXDOMAIN with no CAA
records before this change; the custom domain creates the DNS record itself.
`origin.manage.unetworknodes.io` is a two-level subdomain, which a
`*.unetworknodes.io` Universal certificate does not cover, so confirm on
readback that the custom domain's own certificate is active before pointing
Vercel at it.

### The retired Vercel project

The Vercel project `unetwork-uno-dashboard` was a residue of the pre-Cloudflare
hosting, not a second deployment of the same product: it built the same
frontend on every push and served it, with no API behind it, from its own
`vercel.app` hostname. Measured on 2026-09-15, before the detach:

```text
GET https://unetwork-uno-dashboard.vercel.app/            200  server: Vercel
                                                               the same 1053-byte SPA shell
GET https://unetwork-uno-dashboard.vercel.app/api/health  404  NOT_FOUND
GET https://manage.unetworknodes.io/api/health            200  {"mode":"live"}
GET https://staging.unetworknodes.io/api/health           200  {"mode":"live"}
```

Both NodeHub hostnames answer from Cloudflare, `server: cloudflare` with a
`cf-ray`, and both `custom_domain` routes are declared in `wrangler.jsonc`. The
`vercel.app` hostname served the front end with no API behind it, so a session
there could not complete a sign-in — not a working deployment and not a
fallback.

The link lived only in Vercel's own Git integration: this repository has no
`vercel.json`, no `.vercel` directory, no `vercel` script, and no workflow that
touches it. That is why nothing in the repository could detect it still building
on every push — detaching it is a Vercel-side action, not a code change. It was
done on 2026-09-15:

```text
$ vercel git disconnect --yes   # project-level: pushes stop producing builds
> Disconnected sergiogordon/unetwork-uno-dashboard.

$ GET https://api.vercel.com/v9/projects/unetwork-uno-dashboard
  "link": null
```

The last Vercel build is the merge commit `0219ac2` at 19:34Z; no push since has
produced one. The project was then deleted outright, later the same day, so no
stale copy of the frontend answers anywhere. Nothing in this repository depended
on it:

```text
$ vercel project rm unetwork-uno-dashboard
> Success! Project unetwork-uno-dashboard removed

$ vercel project ls                       # the project is gone from the account
  (no unetwork entry)
$ GET https://api.vercel.com/v9/projects/unetwork-uno-dashboard
  404  {"error":{"code":"not_found","message":"Project not found."}}
$ GET https://unetwork-uno-dashboard.vercel.app/
  404  DEPLOYMENT_NOT_FOUND
```

Linking the project to run the detach created `.vercel/` and `.env.local`
locally, and both are gitignored now.

Deleting it is not a cost decision. The account is on Vercel's Pro plan and
holds seventeen projects, so the subscription is the same whether
`unetwork-uno-dashboard` exists or not; removing it ends this app's build usage
and its duplicate public surface, and NodeHub itself runs entirely on
Cloudflare — a Worker plus D1 on the Free plan — with no Vercel component
anywhere in the serving path.

## Custom domains

Production and staging are served from their own subdomains of
`unetworknodes.io`, a zone this Cloudflare account owns. A Worker
`custom_domain` route is what makes that true rather than a hand-created DNS
record: Cloudflare creates the proxied record itself, serves the hostname from
the zone's certificate, and refuses to serve it at all until both exist. There
is therefore no CNAME to drift and no certificate to remember.

```text
zone        unetworknodes.io            e21a3f126b5bee59b88bea245caec694
                                       active, Free Website
                                       cosmin.ns.cloudflare.com, teresa.ns.cloudflare.com
production  manage.unetworknodes.io    -> nodehub          (custom domain)
staging     staging.unetworknodes.io   -> nodehub-staging  (custom domain)
```

The single-origin rule is what couples the route to the configuration.
`assertProductionConfig` refuses any deployment whose allowlist holds more than
one origin (`PRODUCTION_SINGLE_ORIGIN_REQUIRED`), and the runtime takes the
first entry as the canonical hostname, answering 421 to every other host. So
attaching the domain and naming it in `UNETWORK_ALLOWED_ORIGINS` have to land as
one change, and the workers.dev hostname stops being an entry point at the same
moment: it still resolves, and it answers 421.

The sign-in message is deliberately not part of this change. Its `domain` and
`uri` are the fixed `unitynodes.io` / `https://unitynodes.io` pair the
provider's web3 exchange requires, so the audience a wallet is asked to sign for
does not move with our hostname; only the statement and the resource entry name
the NodeHub origin the operator is actually on. The exchange is untouched by the
domain change, and no provider-side origin authorization is involved on either
side of it.

### What the two origins were measured doing

```text
                         manage.unetworknodes.io           staging.unetworknodes.io
GET /api/health          200, mode live, requestId        200, mode live, requestId
GET /                    200 text/html, 1,053 bytes       200 text/html, 1,053 bytes
GET /assets/index-*.js   200 immutable, CSP + HSTS        200 immutable, CSP + HSTS
GET /api/account/status  401 SIGN_IN_REQUIRED             401 SIGN_IN_REQUIRED
GET /server/bff.mjs      404                              404
GET /api/does-not-exist  404                              404
GET http:// (same host)  301 -> https                     301 -> https
TLS                      CN=unetworknodes.io, Google Trust Services WE1
npm run cf:accept        30/30, then 12/12 after redeploy 30/30, then 12/12 after redeploy
```

Both runs are `scripts/cloudflare-acceptance.mjs` driven at the custom domain
itself, so the challenge, the real signature, the six authenticated reads, the
replay refusal are all exercised through the new hostname, and the 12/12 half is
the redeploy-survival resume from the state file named for that hostname.

### Zone settings applied with the domain

Two zone-level settings were changed. Both only exist now that the zone does,
and both are reversible:

- `always_use_https: on`, so a plaintext request is redirected rather than
  answered. Measured: `http://manage.unetworknodes.io/api/health` answers `301`
  to the `https` URL.
- `min_tls_version: 1.2`, raised from Cloudflare's default of `1.0`. Nothing in
  this deployment speaks to the zone below that.

### The bare domain lands on NodeHub

The zone's apex and `www` answered nothing at first, because a `custom_domain`
route only creates the hostname it names. They now redirect to the production
origin, so the domain the operator bought is usable as a whole rather than only
at the one subdomain the app answers on:

```text
unetworknodes.io        proxied AAAA 100::   -> 301 -> https://manage.unetworknodes.io/<path>?<query>
www.unetworknodes.io    proxied AAAA 100::   -> 301 -> https://manage.unetworknodes.io/<path>?<query>
```

This is a zone-level dynamic redirect rule
(`http_request_dynamic_redirect`, one rule, `preserve_query_string: true`,
status `301`) rather than a Worker route, and that choice is the point. The
runtime treats the first allowlisted origin as canonical and answers `421` to
every other host, so a Worker route on the apex would make the apex refuse.
A redirect rule is evaluated in the zone, before the Worker is invoked, so the
single-origin rule is untouched: the Worker still sees exactly one hostname.

Measured 2026-09-15, immediately after the rule was created:

```text
https://unetworknodes.io/                    301 -> https://manage.unetworknodes.io/
https://unetworknodes.io/api/health?probe=1  301 -> .../api/health?probe=1
https://www.unetworknodes.io/nodes?tab=all   301 -> .../nodes?tab=all
http://unetworknodes.io/                     301 -> https://manage.unetworknodes.io/
following the apex redirect end to end        200 at https://manage.unetworknodes.io/api/health
manage / staging / workers.dev               200 / 200 / 421, unchanged
```

TLS needed nothing: the apex is covered by the custom domain's certificate
(`unetworknodes.io`, `manage.unetworknodes.io`, `*.manage.unetworknodes.io`) and
`www` by the zone's universal certificate (`unetworknodes.io`,
`*.unetworknodes.io`), both issued by Google Trust Services.

### The Web Analytics beacon, and the policy that now names it

Cloudflare injects its Web Analytics beacon
(`https://static.cloudflareinsights.com/beacon.min.js`) into the HTML document
at the edge, after this Worker has already answered, and the static policy this
app shipped was `script-src 'self'`. The two could not both hold: the browser
refused the script, so every page load logged a CSP violation and made one
failed third-party request, and the analytics the beacon exists to collect was
never sent. Measured on 2026-09-15: the beacon appeared in 12 of 12
browser-shaped responses from each origin.

The operator turned Web Analytics on for the zone, which settles the product
decision: the beacon stays. The policy was therefore narrowed around it rather
than the injection argued away. Both profiles now build the document policy in
one place, `server/static-policy.mjs`, and it names three remote sources, not an
origin: the beacon's unversioned path, the versioned path the edge actually
injects (`/beacon.min.js/v31edd6d…`, which a trailing slash covers as a prefix
because CSP matches a path exactly otherwise), and the `/cdn-cgi/rum` endpoint
the beacon posts to, read out of `beacon.min.js` itself. Authorising the CDN
origin instead would have allowed any script on it, which is the thing the
allowance exists to avoid.

Everything else is still refused: `server/static-policy.test.mjs` asserts the
policy against its literal string with and without inline hashes, asserts the
exact list of remote sources, and asserts that no wildcard, no `'unsafe-eval'`,
no `http://` and no bare third-party origin appears anywhere in it. Two copies
of a security header is how the Node and Worker hosts stop agreeing, so removing
the duplication was part of the change rather than a tidy-up.

Measured in a real browser on both origins after deploying the change:

```text
GET  https://static.cloudflareinsights.com/beacon.min.js  200
POST /cdn-cgi/rum                                         204
console messages                                          0
failed requests                                           0
cf:accept                                                 30/30, then 12/12 after a redeploy, on both origins
```

Routes that were tried first and do not work, recorded so the next agent does
not spend the same time: `Cache-Control: no-transform` on the document
suppressed the injection in only 6 of 12 responses; every zone setting is
readable to this token and `rum` is already `off`; the `http_config_settings`
phase refuses `web_analytics` as an unknown field and refuses `disable_apps` as
both a string (deprecated) and an object (wrong type); the RUM
`/rum/site_info` endpoints answer `Unable to authenticate request`, because the
token carries no Web Analytics scope; and the beacon is only skipped for
documents Cloudflare cannot parse as HTML, which is not a state this app could
ship.

## Production operations

The plan's production checklist has four items that are configuration and
operational decisions rather than code. Each is recorded here with what was
actually measured.

### Logging, verified live

`wrangler.jsonc` sets `observability.enabled`, so the Worker's request events go
to Workers Logs. A tail against the running production script while issuing
three requests returned this per request:

```text
scriptName        nodehub
scriptVersion.id  55ebc113-1139-4324-aaaf-a1d5e35bcfa3
scriptTags        cf:service=nodehub, cf:environment=production

GET  /api/health                          outcome ok  status 200  wallTime 1 ms  cpuTime 0 ms
GET  /api/licenses        (anonymous)     outcome ok  status 401
POST /api/auth/challenge  (foreign Origin) outcome ok status 403

logs []   exceptions []
```

The deployed version id is the one created at `2026-09-15T07:05:45Z`, which is
37 seconds after HEAD `0a63ef2` was committed, so the tailed script is the
reviewed artifact.

Two operational details worth keeping:

- The script is named `nodehub` in every environment; only the *variables*
differ. `npx wrangler tail nodehub --env production` rewrites the name to
`nodehub-production` and fails with "This Worker does not exist"; tail the script
name, not the environment.
- A healthy request path emits no application log line. `logs: []` above is the
correct result, not a logging gap: the application writes structured lines only
for security-relevant events (the audit
trail) and for storage failures, and those are the lines worth alerting on. The
platform supplies outcome, status, wall time, CPU time, colo, and the exception
list for everything else.

### Rate limiting, reviewed

Three per-caller counters exist in the application and are unchanged by this
migration:

```text
AUTH_RATE_LIMITED      15/minute per client id, at most 1024 tracked keys   server/wallet-session.mjs
ALIAS_RATE_LIMITED     15/minute per session                                server/license-alias.mjs
MESSAGING_RATE_LIMITED 15/minute per session                                server/license-messaging.mjs
```

Every one of them is an in-isolate `Map`, which has the same shape as the
problem the session store had before it moved to read-through: the effective
deployment-wide limit is 15 requests per minute *per live isolate*, and an
isolate that has just started has an empty map. That is a real weakening, not a
theoretical one, and it is recorded rather than papered over.

The decision for this migration is to keep them as the cheap per-isolate guard
and to add a Cloudflare rate limiting rule at the edge as the deployment-wide
control before the product is opened to accounts other than the operator's. The
edge rule belongs to the zone, not to this Worker's code, so it is deliberately
not implemented here: moving the counters into D1 would add a write to every
sign-in and every metered action, which is the kind of behavior change Phase 15
tells this migration not to make. The counters stay as they are until an edge
rule exists.

### Backups, defined

D1 Time Travel is enabled on the production database and answers with a live
bookmark:

```bash
npx wrangler d1 time-travel info nodehub-production
# bookmark 00000014-00000000-000050e7-e90754e4e601f2568062cdd7736b5379
npx wrangler d1 time-travel restore nodehub-production --bookmark=<bookmark>
```

For an offline copy, `npx wrangler d1 export nodehub-production --remote --output=<file>`
writes the schema and rows as SQL. Retention of the Time Travel window is a plan
setting, so confirm the window in the dashboard before treating it as the only
copy.

The database is not the whole backup. `NODEHUB_STORAGE_KEY` is a Worker Secret
and is not recoverable from D1, so a restored database read without the original
key yields rows whose provider tokens and challenge messages cannot be
decrypted. That is fail-closed by design — the affected sessions stop
authenticating rather than leaking — but it means the key must be escrowed
separately from the data, and a key restored from a different generation is an
outage rather than a recovery. `docs/operations/production-release.md` already states the
rule for the Node profile (keep key backups separate from encrypted data
backups); it applies here unchanged.

### Rollback

Three levels, cheapest first:

```text
1. Code    npx wrangler rollback --name nodehub        # previous Worker version
2. Profile npm start                                   # the Node profile, file-backed stores
3. Data    npx wrangler d1 time-travel restore ...     # bookmark restore, needs the matching key
```

Level 1 is what a bad deploy needs and it does not touch the database. Level 2
is the reason the Node profile was kept: it serves the same BFF from the
encrypted-file stores, so it is a genuine second implementation rather than a
copy of the same failure. Level 3 restores state, and it is the only one of the
three that can lose data — everything written after the bookmark is gone — so it
is the last resort, not the first.

### Level 2, measured

Level 2 was the one that had only ever been argued for. It was exercised on
2026-09-15 against the same harness the Cloudflare origins answer, and it passed
both phases: **30/30** on the live profile, then **12/12** after the process was
restarted. Sessions survived because the profile writes them to
`NODEHUB_SESSION_STORE_PATH` and encrypts them with
`NODEHUB_SESSION_STORE_KEY`, which is the property the Cloudflare profile gets
from D1.

The exercise is repeatable, and three details are what make it work:

- The production shape refuses a loopback origin
  (`PRODUCTION_HTTPS_REQUIRED` in `server/production-config.mjs`), so the
  origin has to be an https hostname that is not loopback. `nodehub.lvh.me`
  resolves to `127.0.0.1` in public DNS, so a local TLS terminator in front of
  the profile satisfies the gate without exposing anything off the machine.
- That terminator must **preserve the incoming `Host` header**. The BFF matches
  `req.headers.host` against the allowlist to choose the canonical origin, so a
  proxy that rewrites `Host` to its upstream address makes every request look
  like a foreign host.
- `NODE_TLS_REJECT_UNAUTHORIZED=0` is for the self-signed certificate only. It
  is a property of the local exercise, not of the profile.

```bash
# 1. a certificate for the loopback-resolving hostname
openssl req -x509 -newkey rsa:2048 -nodes -subj "/CN=nodehub.lvh.me" \
  -addext "subjectAltName=DNS:nodehub.lvh.me" \
  -keyout key.pem -out cert.pem -days 1

# 2. the profile, production shape, three distinct encrypted stores
export NODE_ENV=production BFF_MODE=live NODEHUB_DEPLOYMENT=single-process
export UNETWORK_ALLOWED_ORIGINS=https://nodehub.lvh.me:8443 PORT=8790
export NODEHUB_SESSION_STORE_PATH=/var/lib/nodehub/sessions.enc
export NODEHUB_EARNING_HISTORY_PATH=/var/lib/nodehub/earnings.enc
export NODEHUB_TENANT_STORE_PATH=/var/lib/nodehub/tenants.enc
export NODEHUB_SESSION_STORE_KEY=<64-hex>
export NODEHUB_EARNING_HISTORY_KEY=<64-hex>
export NODEHUB_TENANT_STORE_KEY=<64-hex>
node server/production.mjs

# 3. the same harness, twice, with the process restarted in between
NODE_TLS_REJECT_UNAUTHORIZED=0 ACCEPT_BASE_URL=https://nodehub.lvh.me:8443 \
  node scripts/cloudflare-acceptance.mjs
NODE_TLS_REJECT_UNAUTHORIZED=0 ACCEPT_RESUME=1 \
  ACCEPT_BASE_URL=https://nodehub.lvh.me:8443 \
  node scripts/cloudflare-acceptance.mjs
```

The gate was checked by trying to defeat it, not only by reading it. Three
boots were refused: the same shape with a loopback origin, the same shape with
no durable stores configured, and the `cloudflare-workers` shape on the Node
runtime — `PRODUCTION_HTTPS_REQUIRED`, `PRODUCTION_ENCRYPTED_STORAGE_REQUIRED`
and `PRODUCTION_D1_BINDING_REQUIRED`, in that order.

## Phase 18 production checklist

The plan's Phase 18 checklist has twelve items. Four of them are the
configuration and operational decisions that
[Production operations](#production-operations) above records in detail. The
whole checklist is kept here so its status reads item by item.

1. Production D1 created — **done.** `nodehub-production`,
   `a271f28f-f14a-4ad4-996a-5da42b46418f`.
2. D1 migrations applied — **done through 0006.** Read-only
   `npx wrangler d1 migrations list nodehub-production --remote --env
   production` and the equivalent staging command report no migrations to
   apply after the reviewed 0006 run. The deploy workflow does not apply
   migrations; a future schema change remains a separate reviewed release
   step.
3. Worker secrets configured — **done.** `NODEHUB_STORAGE_KEY` is present as a
   Worker Secret in both the staging and production environments (`npx wrangler
   secret list`); one entry per environment, and the values are not readable.
4. Staging and production separated — **done.** Separate D1 databases
   (`nodehub-staging`, `nodehub-production`), separate Worker Secret entries,
   separate Worker names (`nodehub-staging`, `nodehub`) and a separate
   `UNETWORK_ALLOWED_ORIGINS` per environment.
5. HSTS enabled and TLS valid — **done for the workers.dev origins.** Every
   response carries `strict-transport-security: max-age=31536000`, and
   workers.dev is HTTPS-only.
6. Logging verified — **done.** `observability.enabled: true` in
   `wrangler.jsonc`, and every response echoes a `requestId`, visible in the
   `/api/health` body.
7. Production authentication tested with a populated UNO account — **done.**
   The operator's own wallet `0x15f859bf25f3911d80b45415c7b58bbe2ff32a51`, the
   wallet that owns the 5,005-license index row, has `accounts` row
   `acct_0a61587`, created `2026-09-15T07:14:11.852Z` in `nodehub-production`,
   and its audit trail is `account_created` 1, `login_success` 1,
   `session_refreshed` 3, `fleet_scan_started` 1 and `fleet_scan_completed` 1,
   so a real sign-in and a real fleet scan against the populated account are
   both recorded.
8. Backups defined — **done for D1.** D1 Time Travel is available and reports
   a current bookmark
   `00000033-00000002-000050e7-23d5ad734ded05cd56689a62802a6395`, later than
   the one recorded under [Backups, defined](#backups-defined). Restore is
   `npx wrangler d1 time-travel restore nodehub-production
   --bookmark=<bookmark>`. The database is 2.18 MB, and over the last 24h it
   took 1,549 read queries, 652 write queries, 12,734 rows read and 1,978 rows
   written.
9. Rollback process documented — **exercised, 2026-09-15.** All three levels
   are written up under [Rollback](#rollback). Level 2 was the untested one,
   because no Node instance was running; it is measured now rather than
   assumed. The Node profile was booted in its real production shape — the
   `single-process` deployment, `NODE_ENV=production`, `BFF_MODE=live`, one
   non-loopback https origin and its three encrypted stores on disk — in front
   of the same acceptance harness the Cloudflare profile answers, and passed
   **30/30**, then **12/12** after the process was restarted, which is the Node
   profile's version of surviving a redeploy. Three negative boots were refused
   with the right error rather than starting anyway: a loopback origin
   (`PRODUCTION_HTTPS_REQUIRED`), a production shape with no durable stores
   (`PRODUCTION_ENCRYPTED_STORAGE_REQUIRED`), and the `cloudflare-workers`
   shape on the Node runtime (`PRODUCTION_D1_BINDING_REQUIRED`). The
   consequence recorded before the exercise still stands and is the reason
   level 2 is a fallback rather than a drop-in: a rollback does not carry D1
   state, because the Node profile persists to its own encrypted files.
10. Custom domain configured — **done, 2026-09-15.** Production is
    `https://manage.unetworknodes.io` and staging is
    `https://staging.unetworknodes.io`, each a `custom_domain` route in
    `wrangler.jsonc`, each with the matching `UNETWORK_ALLOWED_ORIGINS`. The
    earlier reading of this item ("the account owns no zones, `total_count: 0`")
    was true when it was taken; the `unetworknodes.io` zone now exists in this
    account and both hostnames serve the Worker over a valid certificate. See
    [Custom domains](#custom-domains) for the measurements, the zone settings,
    the apex redirect and the Web Analytics settlement.
11. Rate limiting reviewed — **partly closed on 2026-09-15: an edge rule now
    exists.** The zone that made edge rate limiting possible is the same zone
    the custom domains use, and it carries one `http_ratelimit` rule on
    `/api/auth/challenge` and `/api/auth/verify` (20 requests per 10 seconds per
    `ip.src` per colo, block for 10 seconds). What remains per-isolate is
    unchanged and still recorded under
    [Rate limiting, reviewed](#rate-limiting-reviewed):
    `server/license-alias.mjs` and `server/license-messaging.mjs` count 15 per
    window and throw a 429, `server/lease-action-preview.mjs` and
    `server/license-messaging.mjs` cap outstanding previews and throw a 429,
    `server/local-auth.mjs` caps challenges and sessions, and
    `server/provider-http.mjs` maps an upstream 429 through. The rule covers the
    unauthenticated surface only; every metered route is still bounded in the
    app, which is what keeps one operator's usage from spending another's.
12. Stripe production webhook configured — **not done, and not required yet.**
    The route is implemented and tested, but no Stripe endpoint is registered
    and `billing_events` holds 0 rows in production. The plan says not to enable
    paid checkout yet, so this stays outstanding until monetization.

## Next

1. Sign in on production with the real node-owning wallet — **done, 2026-09-15.**
   The operator's authenticated session renders the real account at its real
   size: fleet 5,005, bound 3,358, leased 3,685, seven-day rewards $64.63,
   earning licenses 0 / 376 / 969 for 24H / 7D / 30D, and all thirteen routes
   answer from that populated account. `npm run cf:accept` against the same
   deployment still passes 30/30, so the generated-wallet path is unaffected.
2. A browser pass over the signed-in dashboard — **done.** All thirteen routes
   were walked against the deployed origin in a signed-in browser. The three
   that report unavailable data (Tasks allocations, account message counts,
   account defaults) are the deliberately unverified upstream contracts, not
   transport failures, and each one says so on the page. The pass is what found
   the license-index restart defect above, which no API-level check could see.
3. Choose the production domain, attach it to the `nodehub` Worker and update
   `UNETWORK_ALLOWED_ORIGINS` in the same change — **done, 2026-09-15.**
   Production is `https://manage.unetworknodes.io` and staging is
   `https://staging.unetworknodes.io`; both pass 30/30 and then 12/12 after a
   redeploy, and both custom domains, the apex redirect, the zone settings and
   the Web Analytics settlement are recorded under
   [Custom domains](#custom-domains). This closes the last of the plan's twelve
   production-checklist items that was waiting on a domain.
4. Deferred `accounts` foreign keys — done. `migrations/0003_account_foreign_keys.sql`
   rebuilds `sessions`, `earning_history` and `audit_events` so each
   `account_id` is a real `REFERENCES accounts (id) ON DELETE CASCADE`, keeping
   every column, CHECK, primary key and index. `account_id` stays nullable: a
   failed sign-in has no account to name, and a session can exist before tenant
   binding. The write ordering makes it safe — the registry flushes the tenant
   directory first, and the three tables measured zero orphan rows in production
   before the rebuild. The rebuild is safe to run unattended because D1 applies
   one migration file inside one transaction: a file that fails part-way rolls
   back whole. That was measured, not assumed, by applying a two-file probe to a
   throwaway remote database where the second file dropped a table, renamed a
   scratch copy and then failed — afterwards the original table and its row were
   still there, the scratch table was gone, and the failed file was unrecorded.
   The file carries that evidence in its own header. A database that *does* hold
   orphan rows refuses the migration and stays on the old schema, which is the
   intended signal rather than a silent pass.
5. Audit trail: all eleven events Task 14 names are recorded, and every event
   that can name an account now does. `logout` was the last gap — it was filed
   with `accountId: null` on the reasoning that the sign-out view is anonymous
   by construction, but the broker already loads the session row back before it
   revokes it, so the tenant was in hand and was simply being dropped. The
   broker now returns it, the route destructures it out of the reply (the
   sign-out body stays anonymous, asserted field-for-field) and files it on the
   event. `login_failed` is the one deliberate exception: a rejected signature
   proves no identity, so there is no account to name, and the column is
   nullable for exactly that reason.
   The trail is optional on the Node profile (`NODEHUB_AUDIT_STORE_PATH` /
   `NODEHUB_AUDIT_STORE_KEY`), where it stays in memory when unconfigured; the
   D1 adapter is what makes it durable in the Worker. `session_refreshed` names
   the tenant a durable rotation extended and is filed only when the rotation
   landed; the fleet-scan pair names the tenant the scan ran for and carries the
   terminal status and elapsed time, never a payload, a license id or an
   upstream message.
6. **Fleet scan on a real fleet — resolved.** The store is durable (see below)
   and the scan finishes on one invocation at this fleet size on the current
   plan, because it discovers the provider's real page size instead of assuming
   25 rows; see
   [The fleet scan could not finish on one invocation, and now does](#the-fleet-scan-could-not-finish-on-one-invocation-and-now-does).
   Everything below is the durability half, which is done. `server/storage/d1-fleet-scan-store.mjs`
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

   **Fixed 2026-09-15** without a read. Deliberately, the fix is not on the
   read path: `challenge()` tells the store outright that the handle is gone,
   and only a store that computes its delta from records it has seen needs to
   hear it — `server/storage/contract.mjs` documents an optional, synchronous
   `revokeChallenge(handle)`, the file and in-memory stores implement it as the
   `Map.delete` they were already doing, and the D1 adapter queues
   `DELETE FROM auth_challenges WHERE id = ?` for a handle it never loaded.
   The revoke is recorded separately from a working-set removal, because a
   removal of a row this isolate never had is not in its delta; the set is
   bounded at the adapter's own working-set cap, where dropping the oldest is
   not a correctness loss (the row keeps its five-minute TTL and the browser
   revokes the handle again on its next replacement), and `flush()` clears an
   entry only once the batch carrying it lands, so a failed write cannot drop a
   revocation.

   Three properties were checked rather than assumed, and each has a test:
   a refusal can no longer mutate anything (the `AUTH_CAPACITY` guard measures
   the size the request would leave behind, so a browser replacing a challenge
   it already holds is still admitted, and it throws before any mutation);
   a handle the working set holds again — the persist-failure rollback — is
   withdrawn from both the removal and the revocation sets, so a live record
   cannot be deleted when memory pressure later evicts it; and the store is
   told before the local delete, so a store that refuses leaves the working set
   exactly as it found it. Ten tests cover the cross-isolate replacement, the
   absent-row no-op, a revoked-then-restored handle, exact-once retry after a
   failed flush, the bound, the refusing store, and the unchanged capacity
   refusal. `npm run verify` is green at 669 tests (606 BFF plus 63 CI) with
   lint, `tsc --noEmit`, the Vite build and the four audits.
8. The license search answers a permanent `503 LICENSE_DIRECTORY_INCOMPLETE` for
   an account that owns no licenses. Found on 2026-09-15 by walking the new
   production origin in a browser: the Licenses page search fired
   `/api/licenses/search?q=&page=1&pageSize=100`, the console recorded `503`,
   and `/api/licenses` and `/api/licenses/groups` both answered `200` with empty
   results for the same session. It reproduces deterministically against
   `manage.unetworknodes.io` for a throwaway wallet that owns nothing, and it
   does not affect the operator's populated account, which is why no earlier
   pass met it.

   The cause is a disagreement between the directory's two builds about an empty
   account. `walkDurable`'s `appendPage` refuses any zero-row page as
   `LICENSE_DIRECTORY_INCOMPLETE` — correct for a page in the middle of a
   walk, where zero rows means the prefix this invocation resumed from cannot
   be finished — and an empty fleet's *first* page is zero rows too. The
   in-process build carries no such rule: `candidateHonored` accepts an empty
   page that reports a total of `0` as honored, and its own walk ends there, so
   that path indexes the same account as an empty index instead of refusing it.
   `store.complete` refuses a zero-record slot as well (`if (entry.count === 0)
   throw invalid()`), so a fix has to decide both halves together: what an empty
   first page means, and whether a complete index of nothing is a state the
   store may hold. The migration's constraint would accept it — a complete row
   with `indexed_count = provider_total = 0` satisfies it.

   Left open rather than patched at the end of a domain change, because it
   relaxes a deliberate fail-closed check: the same guard is what stops a
   provider that transiently answers an empty first page from being laundered
   into a complete empty index for an account that owns thousands of licenses.

   **Fixed 2026-09-15** in `a883c72`, and the relaxations are narrow enough to
   state in one breath. `walkDurable` treats an empty first page as terminal
   only inside its first-probe branch, and only when the provider's own total
   agrees there is nothing to walk, so a zero-row page at any later offset still
   raises `LICENSE_DIRECTORY_INCOMPLETE`. The D1 store accepts a zero-record
   append, and completes a zero-count slot, only when that slot's own state says
   the provider total is zero — omitted, `null` and non-zero totals stay
   refused — which is what keeps a transient empty page from becoming a
   finished index of an account that owns thousands. `refreshBehind` can now
   promote a zero-record replacement for an account that emptied out, which is
   the one path the fix newly makes reachable.

   Measured live on `https://manage.unetworknodes.io` after the redeploy, with a
   throwaway wallet that owns nothing:

   ```text
   GET /api/licenses/search?q=&page=1&pageSize=100   200
     {"state":"complete","indexedCount":0,"providerTotal":0,...}
   repeat, warm                                     121ms, then 27ms and 27ms
   /api/licenses?page=1                             200, totalCount null
   /api/licenses/groups                             200, complete
   operator's index in license_index_state           complete 1, indexed_count
                                                     5005, provider_total 5005
   ```

   The same request was a permanent `503` before. `npm run verify` is green at
   `a883c72` (657 tests: 594 BFF plus 63 CI, then lint, `tsc --noEmit`, the Vite
   build and the four audits), and the pre-production OCR diff review of the
   four changed files reported 0 findings.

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

### The verify gate went red on a healthy tree, because upstream changed shape

Not a product defect, but it blocked the gate that guards one, so it is recorded
with the same standard. `server/bundle-audit.mjs` fetches the portal's entry
page and walks its assets to prove every `rpc()` and `functions.invoke()`
literal the bundle names is in the recorded route registry, and it gave each
fetch 20 seconds. The portal rebuilt from many small chunks into one 4.4 MB
entry bundle, and the same fetch then measured 3.5s to 41s from this
workstation, so the audit failed closed on a timeout rather than on a contract
difference: `assetsScanned: 0, complete: false, assetFetchFailures: 1` is the
entry bundle timing out, not a missing route.

The budget is 90 seconds now, sized for the response instead of the median case.
The 12 MB body ceiling and every other check are unchanged, and the run right
after the change returned what the audit had returned before the portal moved —
85 assets, 90 RPC literals, 26 function literals, no missing route — which is
the evidence that the failure was the budget and not the contract.

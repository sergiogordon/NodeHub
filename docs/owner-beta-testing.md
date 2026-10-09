# Owner-only manual beta testing control

This local candidate adds a default-paused control to the pending in-production
manual API. It is not deployed. The prior separate-broker approval does not
approve the redesigned production connections. The user approved implementing
pause/resume locally; the exact revised access package remains pending.

The beta Settings control starts one hour of manual drafting or pauses it.
Expiry is checked against the server clock on each request, with no cron, timer,
recurring automation or background scan. It never changes production scheduler
preferences, sessions, jobs, model/OCR settings, existing secrets or allowances.
After the initially reviewed installation, a toggle writes only one scoped beta
D1 control row and needs no production or beta Worker redeployment.

`nodehub-staging#OwnerBetaContext.setTesting` verifies the fixed canonical owner,
the current upstream identity, origin-bound beta session and native Terms.
Its SQL compare-and-swap fences the session timestamp, expiry, membership and
acceptance revision. Mutation IDs make exact retries idempotent without renewing
expiry. Conflicting concurrent commands return a conflict for refresh.
Missing control state means paused; missing schema, malformed state or a failed
read denies drafting. This is beta-only migration `0030_owner_beta_testing.sql`;
never apply it or scheduling migration0028 to the canonical production DB.

The beta BFF rejects paused create requests before the expensive private status
call and repeats the check before crossing the binding. The production manual
API independently reads primary beta state at admission, immediately before a
canonical claim, and before each token-count/model HTTP request. A request pins
the testing revision, so pause followed by resume does not revive its old
permission. A fresh check and external HTTP dispatch are not one atomic
cross-service transaction: work already admitted/dispatched may still finish.
Pausing cannot recall a provider request or reverse its charges.

Completion keeps all ownership/settings/knowledge/session fences. A submitted
final tone call may finish and save its safe grounded draft after pause. If pause
stops a later model phase, the native run records a terminal unavailable result.
Every existing reservation remains counted, including stopped/failed calls.
There is no refund/reset/replay spending. Stored drafts remain readable and
reviewable; settings and private knowledge remain intact. Pause applies to
manual drafting, not all beta browsing/read-only requests or the persistent
platform grants themselves. Access still uses the existing exact-IP gate.

The manual Settings page removes the unavailable beta scheduling control and
states that production scheduling continues. Existing Generate already prevents
overlap in a single tab. Status has mount/explicit refresh only, with no polling.
There is no distributed concurrency limiter: multiple tabs or distinct callers
can still have independent requests in flight while the test session is active.
For one owner, use one test tab and one draft at a time. Robust cross-isolate
admission/rate limiting requires a separately reviewed durable mechanism.

## Revised persistent access scope

The prior pending connections remain: production `BETA_PROOF_DB` to beta D1,
production `OWNER_MANUAL_BETA_CONTEXT` to beta's named context, and beta
`OWNER_BETA_API` to production's named manual API. Production's existing key
stays in place. Production proof-DB usage remains read-only in reviewed code;
a platform D1 binding technically grants more authority than read-only SQL.

The production API now has six methods: status, create, get, feedback, copied,
and setTesting. Its context binding calls snapshot and setTesting only.
The added method can update only owner-scoped testing metadata in beta D1.
This requires a revised beta bundle/UI and beta-only0030 migration, plus the
revised production wrapper. Canonical migration/cutover/legacy retirement,
beta cron/consumers, key entry/transfer, sends, settings/knowledge publishing
and production scheduling changes are outside the package.

Revocation disconnects beta's manual service and removes new grants/enable flag
while retaining the production private-run isolation guard. Never roll back to
an unguarded old version after a private reservation exists. Pausing is a normal
request admission control; it does not remove the bindings.

## Validation

Synthetic native tests cover default pause, unavailable schema, malformed/foreign
control commands, membership/session proof and final SQL logout fencing,
one-hour expiry, concurrent resume/pause and exact mutation replay, pause during
both model phases, pause/resume revision races, retained encrypted drafts,
settings and reservations, duplicate requests and independent concurrent
requests. Production-like encrypted database reads/writes finish while beta
model transport is held; success/failure and an actual30-second abort deadline
are intercepted locally. They demonstrate absence of a held inference database
transaction, not Cloudflare throughput or production latency guarantees.

Local workerd verifies the exact unchanged default production handler and
six-method named RPC boundary, default-paused enabled status through two local
D1 bindings and private snapshot RPC, zero inference/reservations, and logout
revocation. Beta proof/context/client tests exercise the real owner control
writer and early pause denial. Lint/build/full native+script checks and existing
security audits pass. Synthetic browser start/pause checks at375,768,1280,1440
have no horizontal overflow. No production load test, paid API, deployment,
remote migration or customer send was performed.

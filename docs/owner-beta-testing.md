# Owner-only manual beta testing control

This local candidate adds a default-paused control and scheduler RPC methods to
the existing production manual API. It is not deployed. The separate private
broker Worker is not used. Any Cloudflare bindings or production source release
remain separate actions; this local source change does not authorize them.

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
platform grants themselves. Beta is publicly reachable on its canonical host;
the application still enforces wallet sign-in, Origin/CSRF and owner/tenant
checks, and rejects noncanonical hosts and Worker subrequests.

The schedule view reports the stored preference separately from execution
availability. The Beta scheduler flag is enabled for owner schedule controls,
but does not itself opt the owner in. Beta `crons=[]` and queue consumers remain
empty. The existing production 15-minute cron is the only executor; its reviewed
source hook forwards at most one `OwnerBetaContext.tick` per invocation when the
production environment gate is satisfied. The Beta context separately checks
owner opt-in, current wallet session and Terms, exact source/manifest cutover
pins, persisted cutover revision, post-approval opt-in timestamp, and
idempotency. Missing or stale pins and opt-ins created before the matching
cutover approval remain unavailable; a fresh owner `setSchedule(enabled=true)`
is required after the final pins are approved. No schedule was enabled by this
package. The final source SHA/manifest differ from base `10fabdc8…`; the
matching D1 cutover record was not read or changed. The production source hook
is not yet deployable from the current artifact path: `owner-beta-artifact`
packages Beta only, while the generic production release artifact does not
package the `OwnerManualDraftApi` wrapper. A separately reviewed production
entrypoint package and release are required before schedule opt-in or execution.
Existing Generate prevents overlap in one tab. Status has mount/explicit refresh
only, with no polling. There is no distributed concurrency limiter: multiple
tabs can still start independent manual requests while the test session is
active. For one owner, use one test tab and one draft at a time.

## Revised persistent access scope

This package uses the established production owner APIs rather than a new
broker Worker. Beta binds `OWNER_BETA_API` to `nodehub#OwnerManualDraftApi`,
`OWNER_BETA_OCR` to `nodehub#OwnerBetaOCR`, and `OWNER_COMMUNITY_API` to
`nodehub#OwnerCommunityApi`. Production's existing `OWNER_MANUAL_BETA_CONTEXT`
and `OWNER_COMMUNITY_CONTEXT` bindings continue to target the beta Worker and
retain their current method contracts. The existing production storage key,
Google credential, D1 databases, production cron, and production queue remain
inside production. No new live secret, database binding, migration, or private
broker cron is part of this package; the source profile records the existing
production `BETA_PROOF_DB` binding so the separately packaged release can retain
it.

The manual API exposes the owner methods `status`, `setTesting`, `create`,
`get`, `feedback`, `copied`, `scheduleStatus`, and `setSchedule`, plus the two
scoped scheduler methods `assertSchedulerAuthority` and
`createScheduledNativeRun`. The scheduler path reuses the existing production
DB, beta proof DB, storage key and `OWNER_MANUAL_BETA_CONTEXT` binding; it does
not use the separate private broker Worker or add a secret. OCR exposes
`profile`, `authorize`, and `extract`; Community exposes `generate`. The
production Community API entrypoint must be re-exported by the existing
production wrapper. The Beta Worker has no cron or queue consumer. Its scheduler
flag is `1` for owner controls, while execution remains explicitly opted-in and
served only by the existing production cron bridge. Production's current
cron/queue configuration is unchanged; deploying the source hook is a separate
production Worker release.

See `docs/beta-config-delta-2026-10-12.md` for the current proposed live graph.
The staging hostname remains attached behind the existing WAF block and the
application's canonical-host guard; workers.dev and preview settings remain as
observed. No DNS, WAF or Access setting is changed. Automated delivery and
License Pass issuing remain off, with License Pass writes frozen. The Beta-to-
production service-binding graph requires separate explicit approval.

Revocation removes the three beta-to-production bindings and disables the Beta
owner-feature flags while retaining the existing production context bindings
and production run isolation. Scheduler opt-out remains an owner action; the
feature flag and production source hook are separately controlled release
settings. Pausing remains a normal request admission control; it does not remove
persistent service bindings.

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

Local workerd verifies the explicit manual RPC allowlist, including the two
scheduler methods, and safe deny envelopes; targeted scheduler tests cover the
production cron bridge's single tick per invocation, restricted-Worker no-tick
behavior, owner/session/Terms/cutover gates, stale revision/timestamp failures,
idempotency, and Beta's empty cron and consumer configuration. Release-config
tests pin the expected production D1/service/cron/queue topology; the current
generic production artifact still selects the HTTP-only Worker entrypoint, so
the correct `OwnerManualDraftApi` production package remains a release blocker.
No production load test, paid API, deployment, remote migration, or customer
send was performed.

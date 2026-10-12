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
platform grants themselves. Beta is publicly reachable on its canonical host;
the application still enforces wallet sign-in, Origin/CSRF and owner/tenant
checks, and rejects noncanonical hosts and Worker subrequests.

The schedule view reports the stored preference separately from execution
availability. With beta scheduling disabled, it reports no runnable next check
and the `OWNER_BETA_SCHEDULER_DISABLED` gate; an old enabled preference remains
visible so the owner can turn it off. Re-enabling is rejected. Beta cron and
queue consumers stay off, while production cron and its queue consumer remain
unchanged. Existing Generate prevents overlap in one tab. Status has
mount/explicit refresh only, with no polling. There is no distributed
concurrency limiter: multiple tabs can still start independent manual requests
while the test session is active. For one owner, use one test tab and one draft
at a time.

## Revised persistent access scope

This package uses the established production owner APIs rather than a new
broker Worker. Beta binds `OWNER_BETA_API` to `nodehub#OwnerManualDraftApi`,
`OWNER_BETA_OCR` to `nodehub#OwnerBetaOCR`, and `OWNER_COMMUNITY_API` to
`nodehub#OwnerCommunityApi`. Production's existing `OWNER_MANUAL_BETA_CONTEXT`
and `OWNER_COMMUNITY_CONTEXT` bindings continue to target the beta Worker and
retain their current method contracts. The existing production storage key,
Google credential, D1 databases, production cron, and production queue remain
inside production. No new secret, database binding, migration, or private
broker cron is part of this package.

The manual API has eight explicit methods: status, setTesting, create, get,
feedback, copied, scheduleStatus, and setSchedule. It delegates only snapshot,
testing, and schedule operations through the existing beta context. OCR exposes
profile, authorize, and extract; Community exposes generate. The production
Community API entrypoint must be re-exported by the existing production wrapper.
The beta Worker has no cron or queue consumer. Its scheduler flag is fixed at
`0`, so an old schedule cannot run and a new opt-in is refused. Production
scheduling and queue consumption continue unchanged.

See `docs/beta-config-delta-2026-10-12.md` for the current proposed live graph.
The staging hostname remains attached behind the existing WAF block and the
application's canonical-host guard; workers.dev and preview settings remain as
observed. No DNS, WAF or Access setting is changed. Automated delivery and
License Pass issuing remain off, with License Pass writes frozen. The Beta-to-
production service-binding graph requires separate explicit approval.

Revocation removes the three beta-to-production bindings and disables their
feature flags while retaining the existing production context bindings and
production run isolation. Pausing remains a normal request admission control;
it does not remove persistent service bindings.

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

Local workerd verifies the unchanged default production handler, the explicit
manual RPC allowlist, production Community API export, default-paused status
through two local D1 bindings, zero inference/reservations, and logout
revocation. Targeted scheduler and release-config tests cover disabled
execution, public canonical-host ingress, no beta cron/consumer, no migrations in the deploy
config, and retained production cron/queue settings. No production load test,
paid API, deployment, remote migration, or customer send was performed.

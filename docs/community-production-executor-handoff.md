# Scoped Community Manager production executor

This package completes the missing implementation after `ea88f8e` (finite owner
preparation). It adds a separately scoped production executor and finite owner
activation path. Deployment and real provider acceptance remain release-owner
work, with actual recipient/text approval required. No runtime flags were changed.

## Existing machinery reused

`createCommunityDelivery.process` already handles owned single-thread provider
reads, shared contact claims, atomic daily/cumulative reservations, final
owner/session/policy/contact/knowledge fences, outbox POST/readback and receipt
persistence. `handler.automation.process`, the Cloudflare Queue adapter and the
existing production cron already dispatch that processor. There was no production
acceptance gate or owner authority transition. `OwnerCommunityApi` is still
**generation-only**: no cross-service delivery RPC is needed. Production executes
against its own authenticated sessions, jobs and outbox in its own D1. Beta records
are never imported or used as production authority.

## Exact rollout gate (currently off)

`communityProductionExecutor(env)` requires **all** of:

| Setting | Required value |
| --- | --- |
| `NODE_ENV` | `production` |
| `NODEHUB_RELEASE_CHANNEL` | `production` |
| `NODEHUB_DEPLOYMENT` | `cloudflare-workers` |
| `BFF_MODE` | `live` |
| `UNETWORK_ALLOWED_ORIGINS` | exactly `https://manage.unetworknodes.io` |
| `NODEHUB_COMMUNITY_EXECUTOR_APPROVED` | `1`, owner-controlled rollout intent |
| `NODEHUB_COMMUNITY_DELIVERY` | `1` |
| `NODEHUB_COMMUNITY_BACKGROUND` | `1` |
| `NODEHUB_REVIEWED_MESSAGING` | `1`, existing verified single-thread transport |
| `NODEHUB_COMMUNITY_EXECUTOR_TENANT_ID` | one exact `acct_` + 32 lowercase hex tenant |
| `NODEHUB_COMMUNITY_REVIEW_TENANT_ID` | exactly that same tenant |
| `NODEHUB_COMMUNITY_EXECUTOR_ID` | stable `production-` + 1–64 lowercase alphanumeric/hyphen identity |
| `DB`, `AUTOMATION_QUEUE.send` | actual durable database and existing queue |

`COMMUNITY_SCOPED_EXECUTOR_IMPLEMENTED=true` accepts this reviewed implementation,
not a broad rollout. The old `COMMUNITY_DELIVERY_ACCEPTED` and
`COMMUNITY_BACKGROUND_ACCEPTED` remain false. No environment can open those broad
paths. All new rollout values remain absent from committed runtime configuration.
No new cron, queue or migration is added. Existing schema must be verified by the
release owner before selecting the curated production artifact.

Restricted hosts/channels always fail the scoped gate, including spoofed beta
channel flags with a production hostname. `assertBetaSafety` rejects either new
approval/delivery flag set to `1`; beta transport remains `betaReadOnlyFetch` and
Worker scheduled/queue entrypoints remain excluded. Production scheduling is
limited to the exact configured tenant. A durable activation binds one logical
executor identity per tenant. A different executor identity cannot dispatch it;
same-identity Worker replicas use the existing atomic job/outbox CAS. Pause or
owner re-preparation changes the activation revision, so old in-flight authority
cannot pass the final SQL fence. No identity takeover is automatic.

## Finite owner authority

The existing same-origin owner `/community/activation` HTTP route now additionally
accepts exactly `{action:"activate",revision,acknowledgement:"exact-reviewed-scope-v1"}`
when the scoped production gate is open. Beta and runtime-off routes reject it.

Preparation remains disabled and pins approved job revisions, body digests,
recipient/category, owner policy revision and executor identity. For scoped
production, preparation and activation both use `saveActivation`, a single SQL
CAS after encryption with durable current-session/account, owner policy and every
approved job revision/state fenced. A logout, changed policy or withdrawn review
that lands before this authority statement prevents activation. The activation
stores only a one-way binding of the original durable session handle. Handles and
provider tokens are not returned or placed in jobs.

The owner sees the saved recipient messages and checks an explicit acknowledgement
before **Activate exact scope** becomes enabled. Activation rechecks every saved
job through the existing full delivery check (consent, support, STOP/mute, history,
shared contact cooldown, knowledge, review age and clock). It cannot widen the
saved job/body/recipient/category whitelist, exceed 25 recipients/caps, extend its
24-hour maximum expiry, or activate a paused/expired scope. Repeat activation
fails CAS; it cannot renew an activation or refill a cap. Future start times are
scheduled, and cannot POST before start. Quiet hours/cadence still apply at dispatch.

GET distinguishes empty/prepared/scheduled/active/blocked/paused/expired and
unverified authority. `executorConnected` describes source/config wiring;
`liveDispatchEnabled` is true only for a matching active finite owner authority,
current bound session and unchanged enabled policy. It is not evidence that a
provider POST has occurred or that any recipient is still eligible. All provider
checks repeat before the sole POST. Outbox uncertainty retains the shared barrier
and permits readback after pause/expiry without another POST.

Disabled preparation outside the scoped executor retains its prior non-authority
storage semantics; revocation during that SQL save can leave only a disabled
record. Such a record cannot be activated by the new scoped path: it lacks the
required executor/approval bindings and must be re-prepared in production.

## Verified implementation acceptance

- Actual production-config BFF owner HTTP prepare → activate → Cloudflare runtime
  cron → queue adapter → existing durable outbox → verified receipt. Intercepted
  synthetic provider POST count is exactly one; restart/duplicate work stays one.
- Real-workerd D1 encrypted scoped authority and parallel delivery/lost response
  acceptance; receipt readback succeeds and duplicate work never repeats POST.
- Durable authority race tests: logout, review withdrawal and policy changes at
  the final SQL write leave authority disabled.
- Executor/session/recipient/body/category/revision binding, finite caps,
  acknowledgement, runtime/source-off, beta, tenant exclusion, support/consent,
  mute, pause, expiry, uncertain recovery, existing contact/knowledge/clock races.
- Strict client parsing and native Chrome synthetic owner UI: review → disabled
  prepare → exact acknowledgement → scheduled finite authority → pause. Required
  widths 375/768/1280/1440 fit; light/dark screenshots under
  `artifacts/community-executor`. Eligibility uses a fixed Wednesday fixture;
  this is not fabricated live Sunday eligibility or live acceptance.

## Remaining owner action: curated release and real acceptance

Release owner thread `01a12663-4b2a-7200-a689-2a9ffc6fa0d8` alone selects the
production package from production945. **Do not transplant the combined beta tree**
or beta D1/authority into production. Curate this delta and its Community Manager
control/storage/planner prerequisites, verify actual schema and artifact, and
review the exact scoped runtime settings. They remain off until that review.

Before any customer send, identify a naturally eligible owned record and show
Sergio its exact reviewed personalized text, scope, cap and window for approval.
Only then may the owner open the exact scoped runtime and activate that approved
production scope. Use the smallest cap; verify one outbox receipt/shared cooldown,
duplicate no-send, pause and expiry. Preserve Mon/Wed/Fri UTC quiet22–08, unanswered
seven-day one-followup and thirty-day second pause, consent/STOP/mute/support.
Sunday Oct11 naturally excludes outreach; Monday Oct12 08:00 UTC is the next global
window, with fresh eligibility required. There is no implementation dependency
left to invent: runtime release/acceptance and actual customer approval are still
pending. No live activation, campaign save, deployment, migration, customer send
or paid provider call was performed by this lane.

# Community owner review completion

Base: beta integration `02eb8d3bf8712ce68b9579482e8112b28ce8f6b9`.
This package changes only Community Manager modules, tests and copy. No BFF,
Worker, RPC, configuration, credentials, migration or scheduler changes.

## Delivered behavior

Owner settings add Neutral, Warm and Concise tone choices. Each selects vetted
wording for welcome, engaged check-in and the one useful follow-up. Settings and
body remain part of the existing encrypted policy/job identity. Changed tone,
controls, activity, support, knowledge or ownership invalidates approval/delivery.
The approved body is checked at QA approval as well as at the final delivery
boundary. No tailored AI generation or paid calls are introduced.

New settings reject follow-up delays below seven days and second nonresponse
pauses below thirty days. Old saved settings are read with those minimums without
writing or changing stored revisions. Eligibility independently enforces those
minimums. After two unanswered outbound messages, the thirty-day pause ends in
Waiting for reply, not renewed unsolicited check-ins. Longer owner pauses remain
honored. A reply is required before another engaged cadence.

Mute/resume uses a dedicated command that preserves support holds. It cannot
undo a sticky STOP, clear a support issue or change another tenant's contact.
The page explains that automatic inclusion of the owner's enrolled ULOs does
not override provider opt-outs or messaging permission.

Existing controlled delivery remains dormant. Exact approved jobs, recipients,
categories, daily/cumulative limits and expiry still require a finite campaign
activation; delivery/background source gates remain false. The existing queue
and durable outbox are reused. No second scheduler or executor is added.

## Beta review integration proposal — not applied

The deployed beta review gate is absent, so its page currently says Owner access
required. The release owner must resolve the current beta account ID from its
owner session/account directory and approve the exact access action before
setting `NODEHUB_COMMUNITY_REVIEW_TENANT_ID` to that one account and
`NODEHUB_COMMUNITY_DEFAULT_TENANT_ID` to the same account. Do not use the production
account ID by assumption, enable global review, or widen to other beta users.
These settings permit local owner planning/review, not customer delivery.

Preserve owner beta ingress restrictions, `NODEHUB_COMMUNITY_BACKGROUND=0`,
reviewed/live messaging disabled, paused manual testing and existing budgets.
The reviewed API already supports settings, owned audience discovery, preview,
QA review and recipient protections; no private RPC or additional provider grant
is needed for those local actions. All provider reads use existing contracts.

No live delivery is authorized by this package. A future send requires an
independently reviewed campaign and release-owner action-time approval of its
exact jobs/recipients/caps/expiry plus a separate code/release acceptance package.
Neither an owner QA approval nor a tone choice authorizes that activation.

## Validation scope

Local synthetic tests use real SQLite encryption/CAS and mocked provider
transports. They cover old policy timing, exact boundary timing, owner tone,
stale review/delivery, preserved support hold, STOP, cross-tenant contact,
replaced text, dormant processor and exact once-only delivery. Existing suites
cover race claims, lost provider responses, uncertain readback, contact/support
cooldowns, opt-outs, lease/session changes and budget reservation behavior.

Real beta review, live audience eligibility, browser widths and any deployment
remain the release owner's validation lane. No real-account mutation, customer
send, provider call, permission change or deployment was performed here.

## Dormant tailored generation contract

`broadcast-community-drafting.mjs` now adds a distinct, manual
`community_generation` operation for an already eligible owner preview. It loads
actual conversation activity and published tenant knowledge on the server. It
never fabricates an inbound support question or invokes the support reply
executor. Device status and rewards are explicitly unknown; this contract has
no device/reward data source. It supports welcome/engaged check-in/useful-followup
only when current Community eligibility permits them.

One encrypted, purpose-marked, namespaced reservation is inserted into the
existing **canonical support_runs ledger** by the dedicated claim-only adapter.
Existing reply counts include it, with ten daily and the existing tenant lifetime
ceiling; no separate allowance/table/counter is created. It has no customerDraft,
support approval, recovery or send authority. Its encryption domain differs from
reply payloads. Failed/uncertain attempts remain consumed, and another request key
cannot reserve the same job again. No reservation is refunded.

Apply the small normal-boundary patch at
`community-integration/exclude-reservations.patch` during central integration,
**before any generation activation**. It excludes the reservation namespace from
normal reply reads/hydration/recovery and prevents normal writes/UPSERTs into
these rows, while preserving aggregate counts. Canonical private owner-manual
run markers and fences remain separate and must not be widened. The standalone
patch isolation test is exercised in a separate disposable checkout; the shared
files have not been edited by this workstream.

Generation and independent tone/content review permit at most two guarded model
operations per reservation. Every substantive output span needs exact supplied
published-policy excerpts and known policy citation IDs; historical conversation statements cannot establish current device, reward or task status. fabricated facts, unknown device/reward
status, unsupported sources, credential requests, links/contact identifiers and
prompt-injection language fail closed. This initial conservative contract does
not accept unrestricted paraphrases. Fresh ownership/session, activity, support,
STOP/mute/contact, policy and published knowledge are rechecked before each
operation and before the result lands. The generated body hash and its input
identity are checked again by owner QA and the dormant delivery processor.

`COMMUNITY_GENERATION_ACCEPTED=false`. No BFF/RPC action, provider HTTP caller,
credential access or UI Generate action is bound. The active page remains honest
about its current vetted templates. The offline generation contract is tested
with synthetic providers only.

### Exact activation package required — proposal only

The release owner must approve a reviewed narrow private owner Community entrypoint
for explicit manual generation of exact eligible jobs. It must authenticate the
existing beta owner session and map it to the canonical owner, current accepted
terms/provider-data consent and existing installed credential. It may accept only
job/revision/request identity; it may not accept arbitrary tenant, prompt,
provider URL, credential, knowledge or activity.

Its trusted reservation fence must atomically bind the canonical tenant active
owner membership, current session/proof, settings/consent revision, published
canonical knowledge and current scoped manual-activity ticket. For beta-isolated
jobs, beta activity/knowledge must be revalidated through a scoped private proof
before each model dispatch; do not pretend asynchronous cross-database checks
are an atomic canonical transaction. The adapter refuses a missing SQL fence.
The actual fence and RPC/provider wiring remain an integrator-reviewed package,
not an environment-flag bypass. Reuse the installed production credential and
canonical ledger; do not copy secrets or create an independent beta budget.

Approve separately the exact model/project/owner scope, remaining ledger cap,
maximum two operations, input/output limits, diagnostic retention and the
manual test jobs before activating inference. A reviewed inference activation
still grants no customer delivery.

Delivery activation remains a separate reviewed campaign with exact approved job
IDs, recipient hashes, categories, daily/cumulative caps, start/expiry within
24 hours and an owner stop control. The existing source gates must remain false
until that campaign and runtime acceptance are separately approved and verified.

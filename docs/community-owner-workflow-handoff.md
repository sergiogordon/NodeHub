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

`COMMUNITY_GENERATION_ACCEPTED=true` in this prospective manual-generation acceptance source. Environment flags and private bindings remain absent in the current deployment and require exact approval; the UI stays unavailable until they are installed. Background and customer delivery source acceptance remain false. Named integration patches in `docs/community-integration` add the BFF route. A dedicated `owner-community-session-proof.mjs` pins current beta consent independently and leaves shared owner-manual/OCR proof untouched. No config binding, credential copy, grant, deployment, model call or customer send occurred.

### Exact inactive runtime package

Beta BFF `createCommunityBffClient` authenticates the current origin-bound owner session; its only command is `generate` with jobId/revision/idempotencyKey. Production `OwnerCommunityApi` exposes only `generate(credentials, body)`. Its private beta callback binding `OwnerCommunityContext` exposes only `claim`, `assertTicket`, `complete`, `fail`; none accepts a browser activity/prompt/knowledge packet. Beta alone decrypts its jobs and published knowledge and reads the actual owned conversation/provider opt-in. The production installed Luna key stays in the existing canonical settings store. Requests use the fixed Responses origin/model, no retries/tools/redirects, store=false, <=96KB request/32KB response/2200 output tokens per call, two calls maximum. No fabricated inbound support question or native support execution path is used.

Apply `owner-beta-migrations/beta/0032_owner_beta_community_tickets.sql` (beta only) for encrypted unique job tickets. Copy the dedicated private proof and canonical read-only modules; apply BFF and append-only worker export patches. Production uses only existing0001–0024 owner/settings/knowledge/support_runs tables; consent/testing/ticket queries use betaD1 only. No canonical migration0028 or cutover is required. Apply reservation namespace exclusions with the centrally restored owner-manual isolation fences. Export patches only add named private entrypoints; they do not configure service bindings. Normal native paths may never recover/write/send Community reservations. Keep all source flags and environment/config bindings inactive through combined review.

### Two-D1 protocol and linearization

1. Fresh canonical owner membership, installed-key consent/settings revision and canonical published knowledge are pinned. The distinct Community proof requires current beta Terms/audit and verified provider wallet identity. Beta manual testing must be unpaused within its existing one-hour window.
2. Beta server loads and rechecks the eligible job, actual activity, published policy references, STOP/mute/support/shared contact cooldown, and claims the job revision. Its unique encrypted receipt INSERT fences exact session/consent/testing revisions and the claimed job. This is the beta at-most-once generation ticket linearization. The canonical payload is narrowed to required reservation metadata; no beta encrypted payload or token is copied.
3. Canonical support_runs INSERT is the budget spend linearization and atomically fences active tenant owner/settings/canonical knowledge against the shared daily10/lifetime cap. Every reservation counts with existing support/manual runs. There is no separate allowance or ledger. Beta proof/ticket is checked immediately before and after; asynchronous D1 checks are deliberately not claimed atomic across both databases.
4. Revalidate both domains around each model call. Beta completion uses exact job revision plus policy/contact/knowledge/session/consent/testing SQL CAS; only a grounded independently reviewed body lands. Canonical state is checked again before returning. Owner QA remains mandatory and grants no send authority.

Lost claim/reservation/dispatch/completion replies, revoked auth, pauses and stale source changes consume any canonical reservation permanently. Unique per-job tickets prohibit retry with another key or after restart; missing/uncertain outcomes fail closed. If auth changes prevent suppression, an encrypted claimed receipt remains as the no-retry barrier. No refund, recovery executor or dual scheduler exists. Distributed revocation cannot recall an already dispatched model call; no new call/result is released after observed changes. This is a conservative accounting protocol, not a distributed transaction.

### Activation acceptance proposal — requires exact release-owner approval

Approve the exact consolidated commit/tree, canonical owner/project and existing credential authority, private entrypoint method allowlist above, beta proof/context binding destinations, published knowledge revisions and explicit eligible job IDs. Review remaining shared daily/lifetime capacity and the two-call fixed envelope; no counter reset. Confirm beta0032 and namespace/private isolation patches with final mock/workerd/browser checks. Then approve a separate narrow manual generation test window; keep planning/delivery source gates false. Environment flags alone cannot activate this package.

Customer delivery is a separate production campaign using the existing single-thread durable outbox only. `prepareActivation` requires exact approved job IDs, recipient hashes, categories, finite daily/cumulative caps<=25, start/expiry<=24h and owner activation revision. It is internal and not exposed by this generation RPC or browser route. Activation reads, fresh STOP/mute/support/contact/session/source checks, SQL reservation/contact leases and final pre-POST fences precede the sole provider POST; ambiguous dispatch does not retry. Existing provider opt-out remains binding regardless of enrolled audience. Release owner must approve exact recipients, bodies, time window/caps and stop control before any activation. Beta mutations remain0, owner-only and manually paused by default. Production scheduling is unchanged; no second executor is introduced.

Offline evidence: generation/eligibility/grounding/delivery adversarial suites plus two distinct SQLite databases and mocked Responses transport. Browser proof and any bounded real validation remain reserved to release owner. Draft PR publication remains blocked because approved local base02eb8d3 is not accessible on the connected GitHub remote; publish/confirm that base first rather than inventing another base.

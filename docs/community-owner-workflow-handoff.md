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

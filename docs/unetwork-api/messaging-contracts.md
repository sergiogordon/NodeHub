# Per-license messaging contract

Observed in the signed-in Unetwork portal on 2026-09-13 UTC. The portal
opens a conversation from a selected leased license and sends through the
provider function below. This document separates source evidence from the
NodeHub implementation; it does not claim that the provider has accepted
NodeHub as a production origin.

## Source evidence

Live Comet check on 2026-09-14 confirmed an eligible license without an
existing conversation returns an all-null composite from
`messaging_conversation_get_for_lease` (id, leaseId, unoUserId, uloUserId,
createdAt, updatedAt, unoBlockedAt, uloBlockedAt, unoLastReadAt,
uloLastReadAt). NodeHub now maps this exact shape to an absent conversation,
allowing the first-message composer. Partially populated identities remain
invalid. The portal displayed its new-conversation composer for this state.
No message was sent during this check. Local sending requires starting with
`npm run dev:bff:live:messaging`; the ordinary live command does not enable it.

The portal's per-license flow is:

1. Resolve a selected license's active lease.
2. Call `messaging_conversation_get_for_lease` with `{ p_lease_id }`.
3. Call `messaging_contact_eligibility_get` with
   `{ p_license_id, p_role: "uno" }`.
4. When a conversation ID exists, call `messaging_conversation_get` with
   `{ p_conversation_id, p_take }`.
5. Send a message with `POST /functions/v1/messaging_send_message` and the
   exact JSON body `{ leaseId, body }`.

The portal trims the body and caps it at 5,000 characters. The visible
eligibility states include `OK`, `MY_OPT_IN_REQUIRED`,
`THEIR_OPT_IN_REQUIRED`, `BLOCKED_BY_ME`, `BLOCKED_BY_THEM`,
`NO_ACTIVE_LEASE`, and `UNO_USER_NOT_FOUND`. The portal presents this as an
off-chain message; no wallet transaction or spending approval is involved.

## NodeHub implementation

NodeHub exposes the following same-origin routes in live loopback mode:

- `GET /api/licenses/messaging?licenseId=<id>&page=<inventory-page>` reads one
  selected license's conversation.
- `POST /api/licenses/messaging/send/preview` accepts exactly
  `{ licenseId, page, body }` and stores a short-lived, session-bound review.
- `POST /api/licenses/messaging/send/confirm` accepts exactly
  `{ confirmationId }` and consumes the review before the final checks.

Before any read or write, the server fetches fresh license membership and then
rereads exactly the selected license using `{ role: "uno", licenseId, skip: 0,
take: 1 }`. This matches the public portal client observed on 2026-09-15 and
avoids treating a changed inventory page as a missing license. The server requires
an explicit owner wallet equal to the authenticated wallet, requires an active
lease, and cross-checks the lease, conversation,
eligibility, and authenticated Unetwork subject. The public projection keeps
only the selected license, lease dates, eligibility state, timestamps, and
message bodies. Upstream lease IDs, participant IDs, and bearer tokens never
cross the BFF boundary.

The confirm path performs at most one provider request. It requires the
loopback-only `UNETWORK_LIVE_MESSAGING=1` flag, rechecks the target and
eligibility, sends the exact body observed in the portal, and performs one
fresh conversation readback. It returns `verified` only when the exact body
and authenticated sender subject are present. A timeout, malformed success,
or lost response is never retried; if readback cannot prove the result the
response is `unconfirmed` so the operator can inspect the conversation before
deciding what to do.

## Draft assist and scale boundary

NodeHub now exposes two read-only assist routes:

- `GET /api/licenses/messaging/assist/draft?licenseId=<id>&page=<inventory-page>`
  prepares one draft from the latest returned inbound ULO message, the active
  lease, messaging eligibility, and the small status projection already used
  by the license workspace.
- `GET /api/licenses/messaging/assist/batch?page=<inventory-page>&limit=<1-12>`
  prepares drafts for leased licenses on the current returned provider page.

The first engine is `nodehub-policy-v1`, a deterministic policy layer rather
than an external model. It recognizes uptime/status, maintenance, rewards,
lease, and general follow-up intents. Credential, payment, account-control,
lease-change, flagged-license, and unavailable-context cases produce an
explicit hold or unavailable result with no draft. Reward amounts and
provider timelines are never inferred. Reward drafts carry a non-guaranteed
variance statement (uptime, task availability, location, carrier, device
eligibility, successful completion, client demand, review, and network
adjustments) and never state a specific amount. The result includes bounded
evidence, limitations, confidence, and the reason a draft was or was not
produced.

### Escalation state

Account-specific problems that CCV does not own are reported with the explicit
`state: "escalation"` and `intent: "escalation"`, never as a reassuring normal
reply. The recognized official-support triggers and their reason codes are:

| Trigger | Reason code |
| --- | --- |
| Missing rewards | `ESCALATE_MISSING_REWARDS` |
| Incorrect or short rewards | `ESCALATE_INCORRECT_REWARDS` |
| Failed or pending withdrawal | `ESCALATE_FAILED_WITHDRAWAL` |
| Attestation/binding loop | `ESCALATE_ATTESTATION_BINDING` |
| Login or access failure | `ESCALATE_LOGIN_ACCESS` |
| Unexpected license behavior | `ESCALATE_UNEXPECTED_LICENSE_BEHAVIOR` |
| Reproducible app bug | `ESCALATE_APP_BUG` |

An escalation result always has `draft: null`; NodeHub does not compose an
outbound reply for it. It carries an `escalation` payload with
`recommended: true`, `destination: "support@unetwork.io"`, the same
`reasonCode`, `verifiedFacts` (label/value pairs projected from the same
bounded provider evidence the assist item already exposes), and
`requestedFacts` drawn from the fixed vocabulary `account_email`,
`license_id`, `device_or_app_version`, `country_or_carrier`, `issue_start`,
`steps_attempted`, and `screenshot_or_transaction_reference`. `verifiedFacts`
is what NodeHub actually read from the provider; `requestedFacts` is what only
the operator or ULO can supply. A field NodeHub cannot retrieve is never
invented.

The UI composes an editable escalation template from that payload. The
limitations state that no escalation has been sent and that sending it is a
human decision, so an operator must not claim an escalation was filed until
they send one. Credential and payment-request messages still hold before
escalation, and every existing guard, hold, and bound is unchanged.

Batch preparation deduplicates license IDs, caps work at 12 items, and runs at
most three target reads concurrently. Each target is revalidated server-side
against the authenticated wallet, current inventory page, active lease,
conversation, eligibility, and subject before context is used. The UI can
open a prepared target, apply its draft to the composer, let the operator edit
it, and then use the existing exact review and guarded send flow. Assist never
sends automatically.

This is a page-scoped abstraction, not an account-wide inbox or a claim that
thousands of ULO conversations can be scanned in one request. Durable draft
storage, a retry-safe job/outbox, account-wide conversation pagination,
provider-backed intent knowledge, model-provider isolation/evaluation, and
production idempotency still require separate accepted contracts before they
should be added.

## Server-side Support Brain context

PR #17 adds a tenant-scoped context boundary without changing the deterministic
assist or guarded send contracts above. In live loopback mode the following
same-origin routes are available:

- `GET /api/licenses/messaging/support-brain/draft?licenseId=<id>&page=<inventory-page>`
  persists a bounded thread summary, selects only evidence mapped to the
  classified intent, retrieves at most four approved replies from the same
  tenant, and returns a structured draft plus policy/evidence provenance.
- `GET /api/licenses/messaging/support-brain/context?threadId=<id>` reads the
  durable summary for the authenticated tenant.
- `POST /api/licenses/messaging/support-brain/feedback` accepts
  `{ draftId, decision, finalReply }` after the operator's existing send review.
  Approved unchanged/edited replies become retrieval examples; rejected drafts
  never do.

The default provider is deterministic and provider-agnostic. A future model
adapter receives only a redacted, bounded prompt object containing current
policy, prior summary, mapped live evidence, and approved examples. Tenant
identity, provider credentials, wallet secrets, and raw upstream identifiers
are not placed in that prompt. D1 migration `0008_support_brain.sql` stores
contexts, policies, examples, drafts, and provenance with `(tenant_id, id)`
keys; the Node profile uses the equivalent in-memory adapter for local work.

## Current acceptance boundary

Automated unit and HTTP tests cover request shape, ownership checks, subject
binding, origin checks, one-use confirmation, no-retry behavior, and a full
synthetic wallet-authenticated BFF flow. No real message was sent during this
implementation pass. A controlled live test still needs an exact target and
exact message supplied by the operator, followed by verification of the
provider response, eligibility errors, and post-send readback. External
hosting remains disabled until provider idempotency, production session
storage, origin policy, and operational audit requirements are accepted.

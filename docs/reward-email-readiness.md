# Reward support email readiness

Reward review prepares an operator-to-support email. It does not send ULO
community email or verify the account's email address.

## Current capability

`server/reward-review.mjs` authors the existing `support@unetwork.io` default
and reward evidence template. `server/reward-review-service.mjs` persists initial
and follow-up drafts in the tenant-scoped reward store. The operator can edit,
copy and download the draft in `src/components/reward-review-workspace.tsx`.
Copy/download does not mark it sent. Manual Mark sent preserves the existing
operator attestation and waiting-for-support behavior; it is not a delivery
receipt. Account email RPCs in `server/source-routes.mjs` remain a separate
inventory and confer no sender or recipient authority.

`server/reward-email.mjs` supplies an offline, permanently unavailable adapter.
Its readiness is included in authenticated `GET /api/reward-review`:

```json
{"mode":"manual_only","deliveryAvailable":false,"provider":null,"senderVerified":false,"receiptTrackingAvailable":false}
```

There is no email send API. The adapter rejects `send()` with
`REWARD_EMAIL_DELIVERY_UNAVAILABLE` (409), accepts no provider or configuration,
and does not inspect draft addresses, credentials or environment flags. It
cannot be activated by deployment configuration. The UI explains the manual
workflow even if a dashboard response is unavailable or an older server omits
the additive readiness field. No migration, scheduler, grants or secrets are
introduced.

## Minimal next implementation proposal

Keep the scope to one saved, reviewed reward support draft belonging to the
authenticated tenant, sent only by an explicit operator action. Retain the
copy/download/manual-send workflow. No ULO/customer outreach, bulk send,
scheduled mail, account creation or account-email verification is included.

The release owner must first resolve and obtain approval for these exact values:

| Required decision | Evidence/action required |
| --- | --- |
| Purpose and recipient | Confirm operator reward-support mail is the requested workflow; approve the destination and whether edits are permitted. The existing authored default alone does not authorize a real send. |
| Provider and account | Name the existing provider/account and authorized tenant mapping. Do not infer a provider from browser login or copy a credential from another environment. |
| Sender | Supply the approved From address/display name, verified domain or sender identity, Reply-To and tenant binding. Account-email verification is insufficient. |
| Provider authority | Identify the exact narrowly scoped credential or grant needed for sending from that identity and receiving status. Request action-time approval before provisioning or changing it; values stay in owner-managed secrets. No new grants are required for this change. |
| Limits | Approve tenant and shared-provider count/cost caps, accounting period and contact cooldown, with atomic reservations before dispatch. No unlimited or guessed defaults. |
| Bounded validation | Approve one exact test recipient, purpose, maximum count and environment through the release owner. Beta remains paused until that separate approval. |

After those decisions, build the actual provider adapter and a durable outbox in
a separately reviewed change. Resolve the saved draft from authenticated tenant
ownership, validate approved recipient/sender and current draft revision server
side, and reserve budget/contact state atomically. One idempotency key must bind
tenant, draft revision and approved envelope. A retry or simultaneous operator
request must not dispatch a second email. Timeout after dispatch creates an
unknown result that requires receipt reconciliation; it must not become a fresh
send opportunity.

Keep provider acceptance distinct from delivery. Only authenticated,
tenant-bound provider evidence may change provider status. Keep the existing
manual attestation separate; never retrofit manual `marked_sent` into proof of
provider delivery. Suppression/recipient restrictions apply before dispatch and
again at the final boundary. Resolve bounce/complaint handling and applicable
unsubscribe requirements for the approved message purpose before activation;
conversation enrollment and STOP policy cannot substitute for email policy.

## Required next-stage checks

- Tenant A cannot read, send, receipt-update or retry tenant B's draft/outbox.
- Edited envelope, changed draft, revoked sender, suppressed destination or
  exhausted shared allowance prevents dispatch before any provider call.
- Concurrent sends, queue replay and repeated webhook events are idempotent.
- Ambiguous timeout remains unknown and cannot automatically resend.
- Provider acceptance is never shown as delivered; manual attestation stays manual.
- No secret or customer evidence appears in the client bundle or logs.
- Local mocks cover success/failure/unknown/reconciliation; any real validation
  follows the exact release-owner-approved bound.

This change validates the offline boundary and authenticated readiness in both
beta and account profiles, and reruns the existing manual-draft/storage tests.
Release-owner browser QA and independent review must bind to its exact commit
before integration. No email capability is activated by merging it.

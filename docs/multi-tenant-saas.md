# Multi-tenant SaaS foundation

NodeHub is being prepared to serve many node owners without changing the core
workflow: a wallet signs a NodeHub-specific challenge, Unetwork authenticates
that wallet, and NodeHub keeps the upstream session on the server.

## Current account model

After the upstream `/user` response is validated, NodeHub provisions or reuses
one account record for the exact `(Unetwork subject, wallet address)` binding.
That record contains:

- an opaque `acct_...` account identifier;
- a separate `org_...` organization identifier for future team membership;
- an owner membership with the verified subject and normalized wallet;
- plan and subscription state without pricing assumptions;
- bounded monthly message-assist usage.

The opaque session handle carries the account and organization binding. Every
authenticated read revalidates the session against that directory before the
upstream adapter uses the wallet or subject. A client cannot supply an account,
organization, wallet, or provider user selector to change the scope.

The current pilot plan keeps the existing owner experience intact. Commercial
plans are represented as capability and quota contracts, not as a checkout
implementation. This avoids hard-coding pricing before the product, support,
retention, and payment decisions are approved.

## Entitlements and usage

The server currently defines `account.read` and `message.assist` capabilities.
Message-assist requests are checked against the tenant plan before upstream
reads begin, and returned work is recorded against the tenant's UTC calendar
month. The pilot plan is intentionally uncapped for the existing owner; trial,
operator, and pro plans have bounded quotas that can be changed as part of a
future commercial decision.

No message is sent by the entitlement layer. The existing exact review,
confirmation, provider write gate, and readback rules remain independent.

## Billing boundary

`server/billing-boundary.mjs` accepts a Stripe-compatible signed-event adapter,
normalizes only subscription-created/updated/deleted events, requires NodeHub
account and plan metadata, and applies each event through an idempotent event
ledger. Duplicate event IDs are acknowledged without applying the subscription
twice. Conflicting reuse of an event ID and reassignment of a known billing
customer to another tenant are rejected. Failed persistence rolls back the
record and event ledger together. The HTTP application does not register a
live billing webhook; the standalone boundary requires an injected verifier.

This boundary deliberately does not create checkout sessions, call Stripe,
collect payment details, or turn a plan into a paid entitlement. Those actions
require explicit decisions about provider, prices, taxes, refunds, failed
payments, data retention, and customer support.

## Deployment path

The current single-process host persists three encrypted files: upstream wallet
sessions, earning-license history, and the tenant directory. This is suitable
for an owner-operated pilot and a controlled early customer test when backups
and recovery are verified.

Before opening public signup, the file adapters have to be replaced by a shared
transactional store that supports:

1. account and organization membership transactions;
2. unique subject/wallet binding constraints;
3. encrypted or envelope-encrypted session/token storage;
4. atomic billing-event idempotency;
5. usage counters with a defined monthly period;
6. tenant-scoped audit records and deletion/retention workflows.

That store is the Cloudflare D1 profile: session, tenant-directory,
earning-history, audit, fleet-scan and license-index adapters are D1-backed, and
`assertProductionConfig` refuses a `cloudflare-workers` deployment without them
([migration record](cloudflare-migration.md)). The Node file profile is the
single-process rollback, not the multi-tenant target.

The frontend and the BFF stay same-origin: one Worker serves both from the same
hostname, so upstream tokens and tenant selectors never enter browser storage. A
host that serves the frontend alone is not a deployment of this product — the
leftover Vercel project was exactly that, and it is detached.

## Still intentionally gated

- public launch and account discovery (an admission allowlist is still needed:
  currently any successfully authenticated wallet is provisioned on the pilot plan);
- team invitations and non-owner membership;
- paid checkout and live billing webhooks;
- automated message sending;
- lease and license mutations;
- multi-replica deployment;
- customer-facing retention, export, deletion, and support policy.

The implementation and tests establish the boundaries needed to make those
decisions safely; they do not claim that those features are already live.

## Account experience and enforcement

Settings and Security show session-derived account, organization, subscription,
and usage facts even if upstream account reads are unavailable. Demo mode does
not invent a paid plan or allowance. Account-level lease edits are labeled as
unsavable previews before any editing begins.

Paid plans permit access only in `active` or `trialing` subscription states.
Session inspection and sign-out remain available when subscription access is
blocked. Live data, messaging, alias commands, and lease previews all enforce
account access; message assistance additionally enforces its usage allowance.

One assist preparation may run per tenant at a time in the single-process
adapter. Competing requests receive a retryable in-progress response before
upstream work begins. Successful processed contexts count toward usage,
including contexts that need no reply; failed requests do not commit usage.
Opening a queue draft reuses it rather than preparing it a second time. This
does not skip fresh lease/ownership checks before reviewing or sending a message.

Before live Stripe activation, implement trusted price-to-plan mapping,
checkout-created customer/account binding, authoritative subscription
reconciliation for out-of-order events, and real signature verification. The
current normalizer alone is not sufficient proof for charging customers.

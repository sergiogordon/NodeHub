# Account and subscription polish review

Date: 2026-09-14

## Changes delivered

- Account and plan facts are visible in Settings and Security independently of
  provider account reads. Unknown values remain unavailable, not zero or unlimited.
- Usage explains UTC calendar months and that each processed license context
  counts, including checks that do not produce a reply.
- Lease preferences expose their read-only boundary before editing. The optional
  preview is collapsed, with compact current values and no empty companion column.
- Reward-window controls no longer distract from Settings, Security, or Bridge.
- Opening a prepared queue draft reuses it instead of issuing a second assist
  request. An account refresh invalidates that reusable context.
- Message-review mode hides controls that could replace the reviewed text.
- Account storage failures roll back records and indexes. Publicly returned
  tenant objects are detached copies, not mutable authorization records.
- Paid subscription access fails closed outside active/trialing states and is
  shared by account, messaging, and command-preview adapters.
- Concurrent assist preparations for the same tenant are rejected before work
  starts. Failed work does not commit usage; other tenants have independent locks.
- Billing event reuse with a changed payload or tenant is rejected. A known billing
  customer cannot be reassigned to another tenant. Event history is not evicted
  to make room, which would weaken replay protection.
- Subscription deletion always normalizes to canceled. Oversized webhook bodies
  and invalid period timestamps produce controlled errors.
- Corrupt persisted roles, plans, ownership indexes, and duplicate records fail closed.
- A failed session-status request no longer masquerades as confirmed sign-out.
- Production storage path collision checks normalize path aliases; CI now includes
  the existing upstream bundle-contract audit.
- Local bridge fixtures now include their request count and chain list, removing
  contradictory unavailable states during demo QA.

## Verification boundary

The browser pass used the local, explicitly labeled synthetic demo. All 13
navigation destinations were opened. Settings was inspected at 375, 768, 1280,
and 1440 pixels, with light and dark theme checks. The keyboard preference
preview and the prepare → open → use → review messaging workflow were exercised.
Review mode was checked to contain no draft-replacement control. No message was sent.

Automated coverage includes account-plan unavailable/unlimited/exhausted states,
inactive subscriptions, tenant substitution, failed-persistence retries,
concurrent metering, billing conflicts, and session transport failures. The
repository verify command includes lint, typecheck/build, tests, security/client
audits, upstream bundle-contract audit, and two public read-only canaries.

This is not authenticated paid-customer, production-load, or live-billing
acceptance. Remote CI was not run by this local change.

## Remaining launch gates

- Admission policy: newly verified wallets still receive the uncapped pilot plan.
  Do not open public signup until admission and commercial plan assignment are defined.
- Live billing: HTTP webhook registration, signature verification, trusted price
  mapping, checkout-created ownership binding, and out-of-order event reconciliation.
- Shared transactional persistence for multiple replicas. The Node file store
  and per-tenant in-flight lock are explicitly single-process; the Cloudflare D1
  profile is the shared store ([migration record](../../architecture/cloudflare-migration.md)).
- Live subscription lifecycle testing, backup/recovery drills, operational alerts,
  and authenticated multi-customer browser acceptance.
- The main JavaScript chunk remains above Vite's 500 kB warning threshold; this
  pass does not claim an overall startup-performance improvement.

The existing UI tokens and component conventions were retained. This was an
incremental workflow/correctness pass, not a replacement visual design.

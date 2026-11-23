# Prepared License Pass bulk producer

The operator authorized implementation and production release on October 25,
2026 after one official three-license test in local Comet. Crown Capital Ops
(Grok Bot) reviewed main `923bade` read-only and agreed at 9:29 PM CT, requiring
per-license budgeting, original-term preservation, durable uncertainty, fresh
eligibility, exact readback, tenant rollout and fault tests. Grok made no edits
or provider calls. No claim of 1,000-license throughput follows from this test.

## Verified official contract

`POST /rest/v1/rpc/licenses_bulk_create_license_leases` on `api.unityedge.io`:

```json
{
  "license_ids": ["REDACTED-A", "REDACTED-B", "REDACTED-C"],
  "sharePercentage": 45,
  "minUptimePercentage": 55,
  "durationMonths": 12,
  "leaseDefaultSharePercentage": 45,
  "leaseDefaultMinUptimePercentage": 55,
  "leaseDefaultDurationMonths": 12,
  "marketplaceOn": false
}
```

An HTTP 200 is an array of `{license_id, success, lease_id, error}` results.
`lease_id` is a secret code, never a logging field. All three test codes matched
independent `get_lease_id_by_license` reads with `{licenseid: exactLicenseId}`.
All started at `2026-10-26T02:10:02.591506Z` and expire 12 months later. The
request measured 204 ms in native DevTools (86 ms preflight, not added to it).
These measurements concern the browser test, not the Worker or sustained load.

Although the UI heading says "Share % (ULO)", value 45 displays UNO 45% and ULO
55%. The bulk call also saves per-license future defaults. Pool creation consumes
the lease term immediately. This implementation uses each pass/group's saved
terms, never overwrites the original terms of stocked codes, and never changes
wallet defaults.

## Runtime and safety

`NODEHUB_LICENSE_PASS_BULK_TENANTS` is a comma-separated server-side allowlist.
Only the operator tenant is enabled in production. The existing issuing, live
mutation, freeze, scalable policy and authenticated owner gates still apply.
Other tenants retain the existing single-license producer. Switching the flag
off cannot remove a durable uncertainty fence or retry that license.

The shared background producer handles queue, cron fallback and signed refill
automation. A batch contains at most three same-term candidates and one RPC.
Every reserved license counts toward the existing four-license/minute reservation
budget and ready-plus-inflight capacity. Atomic batch begin also checks actual
egress timestamps against the four-license/minute dispatch budget, all operation,
owner, revision and pool fences, and allows one in-flight bulk request. Its
five-minute in-flight lease starts at egress, after preflight.

Current published historical windows are excluded in SQL. Fresh point reads must
also prove no lease window, lease code, holder, device,
activation, flag or transit condition before egress. Historical node identifiers
alone are not active-holder proof. Existing and historical windows are excluded;
there is no automatic reclamation or external-code import. The provider has no
verified cross-dispenser lock, so these checks do not establish external
exclusivity. Do not mirror this inventory into another issuer.

`0053` extends the existing per-license operation ledger with batch identity,
size, committed egress time, classified provider outcome and a record-bound HMAC
of a successful response code. Codes remain AES-GCM-encrypted with identity AAD
in the existing ready store. Responses, codes and provider error text never go
to logs. Error messages are reduced to fixed safe categories.

Only a unique successful response code matching the independent owned readback,
original egress window, full terms, duration and future expiry becomes ready.
An explicit per-item rejection plus a null readback is rejected/cooldown stock.
Missing, duplicate, malformed or transport-error responses remain uncertain.
They do not retry writes. Recovery can promote a known successful response only
when its HMAC, original window and current owned eligibility match. Unknown
outcomes require owner investigation and are excluded from automatic recovery
reads; do not clear fences merely because time
passed or a later read is null. Partial successes remain independently durable.

PR165's atomic ready-code assignment and abuse checks remain the customer path.
It does not scan 1,000 licenses or call the provider to create a customer code.
Background verification retains its existing bounded schedule and freshness
window. The configured ready target remains 25; inventory capacity is separate.

## Release and rollback

Apply only `0053_license_pass_bulk_operations.sql`, using an isolated Wrangler
migration directory or a scoped connected-D1 migration batch with its normal
new migration ledger record, after verifying 0052, the exact reviewed SQL hash,
current ledger/schema, recovery bookmark and existing records. Never repair or
rewrite historical ledger entries. Do not apply the normal
migration directory or billing migration 0047. The additive columns are nullable
for legacy rows and compatible with the prior Worker. The bulk path fails closed
on an absent or partial 0053 schema.

Run local verification and Workerd acceptance with ephemeral D1 and synthetic
provider data, then normal exact-commit CI/merge and the existing production
Workers Builds trigger. Verify the merged source SHA, active version/flag,
GET-only production smoke and aggregate operation/stock counts separately.
No real customer claim or extra bulk test is required for release. If stock is
already at target, record that live Worker bulk egress has not yet occurred.

Rollback disables the tenant flag in a reviewed source release that retains
the batch ledger and HMAC recovery checks. A Worker from before 0053 must remain
issuance-frozen: it cannot interpret the new batch uncertainty evidence safely.
Keep additive schema, encrypted stock and operation history. Investigate
uncertain operations; never delete them or reclaim leases as rollback cleanup.

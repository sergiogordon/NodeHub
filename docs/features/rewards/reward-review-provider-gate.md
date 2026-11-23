# Reward review provider verification gate

Status: **closed** as of 2026-09-23. Scheduled reward evaluation and reward
opt-in remain disabled until the provider semantics below are verified against
authoritative documentation and real account records.

## Current provider surface

The reward review reads `statistics.license-daily`, mapped in
[`server/route-registry.mjs`](../../../server/route-registry.mjs) to
`POST /rest/v1/rpc/statistics_license_daily` on `api.unityedge.io`. The captured
request is `{ licenseId, startDate, endDate }`. The captured response shape is
`{ date, uptime: number | null, sumMicros, allocationCount, buckets }`; the route remains
`enabled: false` in the provider registry.

The response validator in [`server/schemas.mjs`](../../../server/schemas.mjs) checks
field types and numeric bounds. [`server/license-history.mjs`](../../../server/license-history.mjs)
checks that each returned date is valid, unique, and within the requested range,
then maps `sumMicros` to `amountMicros`. Those checks do not establish:

- whether `sumMicros` is the license owner's share, the operator's share, or
  another total, especially for a leased license;
- whether `date` and the requested range use UTC calendar-day boundaries;
- whether pending allocations are included in `sumMicros`;
- whether values for a completed day can change later, and what provider state
  marks an amount settled or final.

The public allocation evidence recorded in
[`docs/features/rewards/daily-rewards-investigation.md`](daily-rewards-investigation.md) describes
`completedAt` and `availableAt` semantics for allocation rows. That evidence is
not a contract for `statistics_license_daily.sumMicros` and does not lift this
gate. Fixtures, schema tests, the local synthetic browser API, and the public
read-only canary likewise do not verify this account-specific RPC.

## Signed-in browser comparison on 2026-09-23

The account's official Unetwork portal and signed-in U-Dash were inspected
read-only at approximately 21:20 UTC. For the same owned license ending
`ac0b`, the official Network Incentives ledger showed two **License Owner
Incentive** entries of 0.0594 UP each under September 23. U-Dash displayed a
45% UNO / 55% ULO lease and 0.12 UP as its **Last Day**, explicitly labeled
September 22 UTC. The two ledger entries sum to 0.1188 UP, consistent with
U-Dash's rounded 0.12, but the displayed dates differ. The official license
Overview showed 0.11 UP for **Today** and 0.17 UP for **Last 7 Days** at a
21:21:09 UTC observation, and its Lease tab said **No active lease**. U-Dash's
Lease tab still showed the 45% / 55% active lease through 2028. These displays
do not settle which event date or lease state the daily RPC uses.

The official per-license uptime view explicitly labels its computation as UTC,
but the selected license's date rows and the Overview's **Today** value did
not establish how `statistics_license_daily` aligns reward allocations to a
day. The official Statistics page exposes rolling 24-hour, 7-day, and 30-day
amounts, not exact daily `sumMicros`. The portal's CSV export did not yield a
download in the signed-in browser session. No exposed screen showed a raw
`statistics_license_daily` row or its pending allocation treatment.

The existing NodeHub browser session had expired. Reauthentication reached a
Coinbase Wallet sign-message request, but the browser automation's URL policy
blocked access to the extension prompt and explicitly prohibited alternate
routes to it. The wallet owner later completed the normal sign-in, enabling a
read-only live history comparison.

At approximately 21:42 UTC, NodeHub's production `statistics_license_daily`
read for the license ending `ac0b` showed the UI error mapped to
`PROVIDER_SCHEMA_INVALID` in both the 30-day and one-day windows. A retry failed
the same way. The record is
therefore **Not evaluated**; its missing history must not be interpreted as
zero earnings. A second, online leased license ending `27ef` returned 30 daily
rows. Its September 22 row displayed 44.98% uptime and about 0.06 UP, and its
September 23 row displayed 47.69% uptime and about 0.06 UP. NodeHub and U-Dash
both showed a 45% UNO share for that license. The official Unetwork ledger
showed one 0.0594 UP **License Owner Incentive** to it under September 23;
U-Dash's 1D UNO display was also 0.0594 UP. This is a useful owner-share
cross-check for one day, but NodeHub's UI rounds the RPC amount to cents, so it
does not prove the exact `sumMicros` value.

U-Dash showed 0.014 UP pending for `27ef`, with an expected unlock on September
29. Neither the official ledger screen nor NodeHub's daily table identifies
which daily `sumMicros` rows include that pending amount. There is still no
confirmed adjacent-midnight sample or provider settlement rule. The sampled
cross-checks and the successful 30-row response do not lift this gate.

The seven-day U-Dash Activity breakdown gives a stronger, still indirect
pending check. Its September 21 row for `27ef` contains exactly one 0.0057 UP
owner incentive marked pending until September 29. NodeHub's independent daily
RPC row for September 21 also reports exactly one allocation, a Proof of Work
bucket, and a rounded $0.01 amount. September 22 has two U-Dash allocations,
one of them 0.0043 UP pending; NodeHub's same-day row reports two allocations
and a rounded $0.06 total. This pattern is **consistent with pending rewards
being included in `sumMicros`**, especially on the pending-only September 21
day. It is an inference from rounded UI amounts, not the exact RPC micro-unit
value or an authoritative settlement contract.

A temporary type-only production diagnostic identified the `ac0b` failure:
the daily RPC returned both numeric and null `uptime` values while the other
expected fields retained their types. The adapter now accepts null uptime,
preserves it as unknown, and keeps the reward and allocation values available.
It still rejects a missing uptime field. This resolves the response-shape
failure, but provides no evidence for owner attribution, UTC boundaries,
or settlement semantics.

PR #17 deployed the fix through staging acceptance and production smoke on
2026-09-23. The same signed-in `ac0b` history then loaded 26 daily rows in the
30-day view, including a September 23 reward displayed as $0.12 while uptime
remained unknown (`—`). This is live rendering evidence for the nullable shape,
not an exact owner-share or settlement proof.

The official portal showed the September 23 `27ef` incentive at 14:21 with no
timezone label; NodeHub's provider allocation table showed a license-owner
entry of approximately the same amount at 19:21 UTC. The five-hour difference
is consistent with Central daylight time presentation in the official portal,
but it does not verify midnight UTC boundary behavior.

### Exact provider confirmation requested

The remaining contract questions are ready to send to Unetwork Support or its
API owner. No inquiry has been sent:

> We are validating a read-only UNO reward review using
> `statistics_license_daily(licenseId, startDate, endDate)`. Please confirm:
>
> 1. Is each row's `sumMicros` the amount credited to the authenticated license
>    owner (UNO), after the applicable lease split, including for leased
>    licenses? Can it include an operator (ULO) share or any uncredited total?
> 2. Is `date` the UTC calendar date of allocation `completedAt`, `createdAt`,
>    or another event? Are `startDate` and `endDate` inclusive UTC dates?
> 3. Are allocations whose `availableAt` is in the future or whose
>    `isCompleted` is false included in `sumMicros`? Can a completed UTC day's
>    amount change, and what field or rule, if any, marks it final?
> 4. Do `uptime` and `sumMicros` always cover the same license and UTC date?
>    When a date row is omitted, does that mean unknown, zero, or something
>    else? We observed `uptime: null`; can `sumMicros`, `allocationCount`, or
>    `buckets` also be null?
>
> Our signed-in account has a leased example ending `27ef` with a 45% UNO
> share, a 0.0594 UP owner incentive on September 23, and a separate pending
> amount. A different leased example ending `ac0b` returned reward rows with
> `uptime: null`; please confirm what that means. We can provide complete IDs
> through a private support channel if needed.

## Current rollout state

Migration `0012_reward_review_automation.sql` was applied as a separate
reviewed step to both `nodehub-staging` and `nodehub-production` on
2026-09-23. Read-only D1 checks found the automation and review tables on both.
The staging and production work queues and their failed-work queues are live.
PR #15 deployed the gated feature through the main-branch Cloudflare workflow:
staging wallet-signed acceptance passed, followed by production deploy and
smoke. The nullable-uptime history fix deployed earlier as PR #17. Subsequent
triage coverage and recovery fixes deployed through PRs #18–#21. The latest
production Worker from PR #21 was at 100% on 2026-09-23, and staging acceptance
passed 46/46 checks, including a Queue triage run with complete source coverage
and the reward opt-in refusal. Reward review remains disabled in the signed-in
production Settings UI. Twice-daily message triage is enabled for the account;
its fresh production manual run completed with complete source coverage after
processing 61 unread conversations in 25 bounded pages. No outgoing message
was sent. The remaining reward-review gate is the provider contract above,
not deployment readiness.

## Evidence required to lift the gate

Record the provider source and sanitized comparison results for the same
authorized account and reporting dates:

1. **Owner attribution:** include at least one leased license with a known
   lease-share setting. Compare the daily RPC value with the owner-recipient
   allocation records and provider-confirmed share. Include an unleased control
   if available. Do not infer the owner amount from the current lease split.
2. **UTC boundaries:** compare adjacent requested dates with allocation records
   near midnight UTC, and confirm the RPC's `startDate`/`endDate` inclusivity and
   date-zone definition.
3. **Pending and later changes:** identify pending allocations using the
   provider's documented state and availability fields; determine whether they
   are included in `sumMicros`. Re-read the same daily records after the pending
   state changes and record whether and when the provider revises the amount.
   Treat a day as provisional unless the provider defines a settlement rule.
4. **Same-record meaning:** confirm that `uptime` and `sumMicros` on each row
   refer to the same license and UTC reporting day. A missing or sparse row must
   remain unknown until the provider confirms its zero-value meaning.

Keep the evidence free of access tokens and unrelated personal data. A provider
contract or support statement is needed for semantics that cannot be established
from a record comparison alone. Update the route description and its fixture
contract only after that evidence is reviewed.

## Release condition

Keep `REWARD_REVIEW_PROVIDER_SEMANTICS_VERIFIED` false in
[`server/reward-review.mjs`](../../../server/reward-review.mjs) while any item above is
unresolved. The service then refuses reward opt-in, scheduled evaluation,
catch-up evaluation, retries, and manual runs before it reads license history.
Message triage remains independently opt-in.

After verification, update and review the provider route contract, add evidence-
based tests, and only then change the semantics gate. Run the full verification
suite and staging acceptance, compare staging results with the reviewed provider
records, and perform production comparison before scheduled operation. Apply the
D1 migration as a separate reviewed step; the normal release still goes through
the main-branch Cloudflare workflow.

# Reward review provider verification gate

Status: **closed** as of 2026-09-23. Scheduled reward evaluation and reward
opt-in remain disabled until the provider semantics below are verified against
authoritative documentation and real account records.

## Current provider surface

The reward review reads `statistics.license-daily`, mapped in
[`server/route-registry.mjs`](../server/route-registry.mjs) to
`POST /rest/v1/rpc/statistics_license_daily` on `api.unityedge.io`. The captured
request is `{ licenseId, startDate, endDate }`. The captured response shape is
`{ date, uptime, sumMicros, allocationCount, buckets }`; the route remains
`enabled: false` in the provider registry.

The response validator in [`server/schemas.mjs`](../server/schemas.mjs) checks
field types and numeric bounds. [`server/license-history.mjs`](../server/license-history.mjs)
checks that each returned date is valid, unique, and within the requested range,
then maps `sumMicros` to `amountMicros`. Those checks do not establish:

- whether `sumMicros` is the license owner's share, the operator's share, or
  another total, especially for a leased license;
- whether `date` and the requested range use UTC calendar-day boundaries;
- whether pending allocations are included in `sumMicros`;
- whether values for a completed day can change later, and what provider state
  marks an amount settled or final.

The public allocation evidence recorded in
[`docs/daily-rewards-investigation.md`](daily-rewards-investigation.md) describes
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
routes to it. Sign-in was cancelled. A fresh NodeHub session, completed by the
wallet owner through the normal wallet UI, is needed to inspect the live daily
history row. This is a read-only authentication signature, not a transfer or
spending approval. Until then the browser comparison is useful corroboration,
not sufficient evidence to enable scheduled reward evaluation.

## Current rollout state

Read-only Wrangler checks on 2026-09-23 found `0012_reward_review_automation.sql`
pending in both `nodehub-staging` and `nodehub-production`. The latest listed
staging and production Worker deployments both reference baseline commit
`d20b092abed8fba229eed9a6b2448fcad1d86da3`; this feature branch is not deployed.
No remote migration or deployment was performed for this work. The current
[`deploy.yml`](../.github/workflows/deploy.yml) has no staging-only input: a
push to `main` deploys staging, runs wallet-signed acceptance, then deploys
production. A manual dispatch also runs both jobs. The feature has not been
sent through that release path while its provider gate is closed.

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
[`server/reward-review.mjs`](../server/reward-review.mjs) while any item above is
unresolved. The service then refuses reward opt-in, scheduled evaluation,
catch-up evaluation, retries, and manual runs before it reads license history.
Message triage remains independently opt-in.

After verification, update and review the provider route contract, add evidence-
based tests, and only then change the semantics gate. Run the full verification
suite and staging acceptance, compare staging results with the reviewed provider
records, and perform production comparison before scheduled operation. Apply the
D1 migration as a separate reviewed step; the normal release still goes through
the main-branch Cloudflare workflow.

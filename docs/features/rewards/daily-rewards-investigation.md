# Daily earning licenses and stacked pending rewards - investigation

Status: investigation only. No code changed. This document records what the
current NodeHub code and the provider contracts can actually do, what is
missing, and the smallest implementation that closes the gap.

Scope of the request:

1. Show earning-license counts per day (today and previous days), not only the
   rolling 24H/7D/30D windows NodeHub shows today.
2. Stack that day's still-pending rewards on top of the day's bar, in a
   contrasted color, with a "pending" hover.

## 1. What exists today (verified in this repo)

### 1.1 Today's count is a rolling 24-hour union, not a UTC calendar day

`/api/statistics/earning-licenses` performs a complete fleet scan of
`statistics.license-performance` and counts a license when the provider's
rolling window amount is positive:

- `server/earning-licenses.mjs:17-27` - `consume()` counts `ups24hMicros > 0` /
  `ups7dMicros > 0` / `ups30dMicros > 0` per license row.
- `server/earning-licenses.mjs:48` - the payload carries `last24h`,
  `last7Days`, `last30Days`, `coverage: "complete"`, and
  `basis: "positive-net-rewards"`.
- `server/route-registry.mjs:82` - the route's sources are `licenses.ids` plus
  `statistics.license-performance`.
- `server/route-registry.mjs:44` - that performance row has exactly
  `ups24hMicros`, `ups7dMicros`, `ups30dMicros`, `upsAllMicros`; there is no
  per-day column and no date column.

Consequence: the "24H" number for a scan run at 03:00 UTC covers 03:00 UTC
yesterday through 03:00 UTC today. It is not "licenses that earned on UTC day
X", so it cannot be relabelled as a calendar-day column without changing what
it means.

### 1.2 Per-UTC-day reward value already exists, with no license identity

`rewards.daily-statistics` is `/rest/v1/rpc/statistics_incentives_daily` with an
empty `{ scope: "all" }` body:

- `server/read-contracts.mjs:182` - request builder.
- `server/route-registry.mjs:40` - response shape
  `Array<{ date, bucket, sumMicros, allocationCount }>`.
- `server/schemas.mjs:145-154` - `assertDailyStatistics` enforces exactly
  `date`, `bucket`, `sumMicros`, `allocationCount`.

It is aggregated by `dailyTotals()` in `server/live-data.mjs:55-65` and surfaced
as `daily` for both `/api/dashboard/summary` (`server/live-data.mjs:337`) and
`/api/statistics` (`server/live-data.mjs:352`). The chart receives it from
`src/App.tsx:497` (`daily={summary.data?.daily ?? null}`).

Because the row has no `licenseId`, no per-day license count can be derived from
it. `src/lib/earning-license-series.ts:5` says the same in the type comment:
"Provider-reported reward allocations for the UTC day; not a distinct-license
count."

### 1.3 Historical earning-license counts are observations only, never derived

NodeHub stores what its own completed scans saw, keyed by UTC observation date:

- `server/earning-license-history.mjs:31` - only `coverage === "complete"` is
  recordable; `server/earning-license-history.mjs:158` documents "Keeps only
  complete, server-observed fleet scans."
- `server/storage/d1-earning-history-store.mjs:8-10` - the `record()`/`read()`
  contract; `server/storage/d1-earning-history-store.mjs:24` - "Observed history
  is not derivable. This store writes only what a completed server-side scan
  saw."
- `src/lib/earning-license-series.ts:91-125` -
  `buildObservedEarningLicenseHistory` pairs a snapshot's rolling 24H/7D/30D
  count with the provider's UTC-day reward row for the same date and leaves a
  missing day as a gap.
- `src/components/earning-license-chart.tsx:82` - `ObservedHistory` renders that
  pairing as the "Observed earning-license trend" sub-chart; its tooltip points
  are built at `:103` and its bar branch is at `:111`.
- The account chart in the request is **`src/components/earnings-trend.tsx`**
  (the `Trend` view), not `earning-license-chart.tsx`. `Trend` is the card the
  user screenshotted: it carries the bar/line/area switch, the period and
  cumulative controls, and the "View earnings data" table, and it is mounted
  from the Overview, Rewards, Nodes, Trends, Insights, and Network Incentives
  pages. `earning-license-chart.tsx` is a separate comparison card rendered by
  the earning-license workspace below that chart.

So historical days are limited to (a) days NodeHub happened to scan, and (b) the
rolling-window count as of that scan. The store cannot answer "how many distinct
licenses earned on 2026-09-10" for any day before scanning started.

## 2. Provider surface that closes the gap

Unity's `rewards_get_allocations` RPC returns one row per reward allocation, and
that row is the only source with both a license identity and a day:

- `server/route-registry.mjs:36` - row shape `{ id, userId, type, description?,
  nodeId, licenseId, licenseLeaseId, taskKey, taskMetadata?, completedAt?,
  createdAt, amountMicros, availableAt? }`.
- `server/schemas.mjs:101-116` - `assertRewardsAllocations` requires `id`,
  `userId`, `type`, `amountMicros`, `createdAt`, and validates `completedAt` /
  `availableAt` as real timestamps when present.
- `server/read-query.mjs:8-10` - the dashboard's paged reads for
  `rewards.allocations` and `rewards.withdrawals` are 20 rows per page, `page`
  only, offset capped at 100000.
- `server/read-contracts.mjs:57-60` - `pagedRequest` allows `take` 1..100.
- `server/route-registry.mjs:37` plus `server/read-contracts.mjs:62-66` - the
  same RPC with `isCompleted: false` is the source-observed pending filter,
  already wired as `rewards.pending-allocations`
  (`server/route-registry.mjs:122`).

Already-aggregated pending data exists per license, but without a day:

- `server/pending-rewards.mjs:88-131` - `aggregatePendingRewards` reads
  `isCompleted: false` pages of 20 (`server/pending-rewards.mjs:5`), verifies
  every row's `licenseId` against current membership
  (`server/pending-rewards.mjs:103`), then returns `pendingByLicense` and
  `pendingUnlocks` only.
- `server/pending-rewards.mjs:32-41` - only `amountMicros` and `availableAt` are
  read from each row; `createdAt` and `completedAt` are dropped.
- `server/pending-rewards.mjs:14` - `availableAt` is the only field NodeHub
  treats as unlock metadata, and an unparsable value yields
  `unlockState: "unknown"` rather than a guessed date.

The public U-Dash bundle gives the semantics NodeHub must match. Evidence was
collected read-only on 2026-09-16 from `https://www.udash.xyz` public JS (raw
capture under `/tmp/udash-public`), and U-Dash was also confirmed live in the
browser. The user's screenshot is NodeHub's own chart, a separate build, with the
live values below serving as reference points. Source chunks:

- `https://www.udash.xyz/_next/static/chunks/0lz9h_tn.2r2c.js` - Unity edge
  client and the RPC names, including `rewardsAllocations` and `allocationsAll`.
- `https://www.udash.xyz/_next/static/chunks/0ozoj2uf.7qm6.js` - the daily
  per-license and fleet aggregation, keyed by `completedAt`.
- `https://www.udash.xyz/_next/static/chunks/0_e_ro_5pmrt2.js` - the dashboard
  KPI mapping and the UTC-midnight daily batch copy.
- `https://www.udash.xyz/_next/static/chunks/0d.8dnmpciwtr.js` - the CSV export
  row model, including the pending column.

- `allocationsAll` pages `rewards_get_allocations` with `pageSize: 500` and a
  burst of 10 concurrent requests. The daily aggregation is computed
  client-side from allocation rows; there is no dedicated per-day endpoint.
- Daily per-license counting: for each allocation with `amountMicros > 0`, add
  `licenseId` to a `Set` keyed by `completedAt.slice(0, 10)`, then report the set
  size per day. The day an allocation belongs to is `completedAt`'s UTC date.
- Pending is `availableAt` truthy and in the future. Pending amounts are already
  counted in lifetime/summary totals and are excluded from withdrawable balance;
  the UI copy reads "Already counted in lifetime earnings, but not withdrawable
  yet." So pending is *known* from the allocation records themselves, and stays
  known whether or not the existing daily statistics happen to include it.
- U-Dash surfaces pending only as a KPI footer, per-license columns, and an
  unlock date. It does not stack pending on the daily bar, so the stacked view in
  this request is net-new UI.

Live reference values for the current account: 2026-09-15 earned 8.43 UP across
195 earning licenses; 2026-09-16 earned 1.64 UP across 43. The pending tooltip
attributes that amount to the Extended Telemetry delay, states it is already
counted in lifetime earnings, and shows the lock until the unlock date. The
2026-09-16 figure is a same-day snapshot taken while that UTC day was still open,
so both numbers will move; treat them as ordering and magnitude references, not
as fixed expected values.

## 3. Gap analysis

| Need | Available now | Missing |
| --- | --- | --- |
| Per-UTC-day earning-license count, today | Rolling 24H union from a complete scan (`server/earning-licenses.mjs:24`) | The UTC-day distinct count needs allocation rows, not the performance table |
| Per-UTC-day earning-license count, past days | Scan observations only (`server/storage/d1-earning-history-store.mjs:24`) | Days before the first recorded scan; the provider has no per-day license-count endpoint |
| Per-UTC-day reward value | `rewards.daily-statistics` (`server/schemas.mjs:145`) | Nothing, except `bucket` semantics are unverified |
| Pending amount per day | Nothing | `server/pending-rewards.mjs:32` drops `createdAt`/`completedAt`; today's output is per license only |
| Whether daily totals already include pending | Pending itself is known from allocation rows | Whether the daily statistics already fold it in, which decides the day's `basis` and the reconciliation rule (sections 3 and 5) |

Three consequences follow.

First, per-day license counts must come from paged `rewards_get_allocations`
rows, aggregated server-side by `completedAt` UTC date into a distinct
`licenseId` set. The current 20-row page size (`server/read-query.mjs:9`) is far
below U-Dash's 500, and a full-history scan at 20 rows per page may exceed the
existing 120 s budget (`server/earning-licenses.mjs:6`) for an account with tens
of thousands of allocations.

Second, the day's money should come from those same allocation records, not from
a second source that has to be reconciled per day: `totalMicros`,
`unlockedMicros`, and `pendingMicros` for one day must satisfy
`total = unlocked + pending` by construction. `unlockedMicros` is the sum of
allocations whose `availableAt` is absent or already past; `pendingMicros` is the
sum whose `availableAt` is still ahead. This is self-consistent whether or not
`statistics_incentives_daily` includes pending, and it is why pending does not
need to be nulled out over that open question.

Third, the existing `rewards.daily-statistics` series must still be reconciled
before it is joined with, or replaced by, the allocation-derived totals, because
the two can disagree for reasons other than pending. Split the two cases
explicitly: an *inclusive* total (allocations regardless of unlock state, which is
what a lifetime-style series shows) versus an *additive-exclusive* total
(unlocked only, with pending drawn on top as its own segment). Pick one and
render only that one; stacking pending onto an inclusive total double-counts it,
and rendering pending as a separate non-additive marker is the fallback when the
day's basis is unknown.

## 4. Recommended data contract

**Implemented contract (2026-09-16).** The shipped route is
`GET /api/rewards/daily-allocations` (registered in `APP_READ_ROUTES` with the
single source `rewards.allocations`). The single-response shape proposed below
is superseded: the Worker's per-request subrequest ceiling cannot serve a
lifetime scan that way, so the route answers bounded batches instead. The head
request carries no query; each later request carries `offset`, `anchor`, `asOf`,
and `pageSize`, and the batch payload is `{ source: "upstream" |
"synthetic-fixture", kind: "allocation-batch", daily: [{ date, totalMicros,
unlockedMicros, pendingMicros, licenseIds }], allocationIds, coverage: { state:
"building" | "complete", basis: "completedAt-utc-day", fetchedAt, offset,
nextOffset, anchor, pageSize, allocationCount } }` with exact integer micro
strings, where `offset`/`nextOffset` are allocation-row indexes and
`allocationCount` is cumulative through the batch (`offset +
allocationIds.length`). `src/lib/daily-allocations.ts` reads it in two layers:
`parseDailyAllocationBatch` validates one batch, `createDailyAllocationScan`
folds batches as they arrive — failing closed on a repeated, drifting, or
duplicated batch before the next request — and only then produces the account
report (`parseDailyAllocations`, `buildDailyAllocationSeries`). Amounts are
summed as integers and `licenseIds` are unioned per UTC day, so a license that
earns twice in one day counts once and pending is never double counted across
batches. A failed or incomplete walk falls back to
`rewards.daily-statistics`; see the tests in `server/daily-allocations.test.mjs`
and `server/daily-allocations-client.test.mjs`. The shapes below record the
earlier proposal and the reasoning that led to it.

Add a dedicated allocation daily aggregator rather than extending
`/api/statistics/earning-licenses`. That route is a complete rolling fleet scan
with a 120 s budget (`server/earning-licenses.mjs:6`), and per-day work has
different failure modes, a different page size, and a different cost profile.
Keeping them separate means a slow or incomplete allocation scan cannot take down
the fleet count, and the fleet scan's coverage gates stay untouched. Proposed
shape:

```jsonc
{
  "dailyEarningLicenses": [
    { "date": "2026-09-15", "licenseCount": 195, "totalMicros": "8430000", "unlockedMicros": "7600000", "pendingMicros": "830000", "pendingAllocationCount": 12, "basis": "inclusive" }
  ],
  "dailyEarningLicensesCoverage": {
    "basis": "completedAt-utc-day",
    "firstDate": "2026-08-01",
    "scannedAt": "2026-09-16T03:12:00.000Z",
    "complete": true,
    "requestedFrom": "2026-08-01",
    "requestedTo": "2026-09-16",
    "truncatedReason": null,
    "droppedRows": 0
  }
}
```

Rules that keep it honest, matching existing conventions:

- `licenseCount` counts distinct `licenseId` with `amountMicros > 0`, bucketed by
  `completedAt`'s UTC date.
- A day inside a proven complete requested interval may be reported as `0`. A day
  outside that interval, or inside an interval whose coverage is incomplete,
  stays absent or `null`; zero is never a stand-in for unknown.
- A missing or unparsable `completedAt` excludes the row from a count and
  increments `droppedRows`; it never falls back to `createdAt`, whose semantics
  are unverified.
- `totalMicros`, `unlockedMicros`, and `pendingMicros` come from the same
  allocation records and satisfy `total = unlocked + pending` by construction.
  `pendingMicros` is never nulled merely because the existing daily statistics may
  or may not include pending; `basis` states which total the day uses
  (`inclusive` or `exclusive`) so the chart knows whether stacking is additive.
- The existing `rewards.daily-statistics` values are reconciled against the
  allocation-derived totals before any join or replacement. Where the two disagree
  for a day, that day's `basis` stays unset and the chart draws the pending marker
  without stacking it.
- All amounts stay integer micros as strings, consistent with
  `server/pending-rewards.mjs:128`.

Implementation shape, smallest first:

1. `server/read-query.mjs` and `server/read-contracts.mjs` - add a bounded
   allocation-scan page size (500, matching the observed U-Dash page) behind the
   same explicit maximum pattern used for `MAX_PERFORMANCE_PAGE_SIZE`
   (`server/read-contracts.mjs:99`), leaving the public `page` API at 20.
2. A new `server/daily-allocations.mjs` - walk `rewards.allocations` with a
   bounded page walker, bucket by `completedAt` UTC day, and emit per-day
   `Set<licenseId>`, `totalMicros`, `unlockedMicros`, `pendingMicros`, and
   `droppedRows`. It stays a separate route and a separate scan from the fleet
   route; it must not be folded into `server/earning-licenses.mjs`.
3. Ownership and membership. `rewards_get_allocations` is account-scoped, and the
   existing pending path validates every `licenseId` against *current* fleet
   membership (`server/pending-rewards.mjs:103`, failing with
   `PENDING_REWARDS_ATTRIBUTION_UNAVAILABLE`). That check is right for a
   per-license ownership view and wrong for historical day totals: a license that
   earned on an earlier day and has since left the fleet would be dropped. Scope
   the daily aggregator by the account's own allocation rows and record the
   membership caveat in coverage, instead of filtering history by today's
   membership.
4. `src/lib/earning-license-series.ts` - add a `buildDailyEarningLicenseSeries`
   that joins the new array with `daily` by date and keeps gaps as gaps, the same
   way `buildObservedEarningLicenseHistory` does at `:91-125`.
5. `src/components/earning-license-chart.tsx` - add the stacked pending segment
   to the main daily chart's bar branch at `:175` only, using a design token for
   the pending color, plus a tooltip line reading "Pending" with the unlock date
   when `pendingUnlocks` supplies one. Leave the `ObservedHistory` sub-chart at
   `:82-125` alone: its published meaning is "the latest complete fleet scan
   observed on that UTC date" plus the provider's UTC-day record, and stacking
   allocation-derived pending there would change that contract. No new chart
   library.

## 5. Verification plan

Fast, targeted checks, all read-only:

1. Live provider comparison for one day. Page `rewards_get_allocations` and sum
   `amountMicros` for allocations whose `completedAt` is 2026-09-15, then compare
   with the `statistics_incentives_daily` row for 2026-09-15. Equality means
   pending is already inside the daily total and must not be stacked additively.
2. Distinct-license count for the same day against the live reference: 195
   licenses on 2026-09-15, 43 on the still-open 2026-09-16 snapshot. Read both as
   ordering and magnitude checks, not exact assertions: the open day keeps
   accruing, and a mismatch may equally come from scan timing, partial coverage,
   or a filter difference rather than a wrong day key. Only a mismatch that
   survives a settled day plus complete coverage points at the bucketing logic.
3. Page-size probe: confirm the provider honors `take: 500` on
   `rewards_get_allocations` before wiring the scan, the way
   `createLicensePageWalker` already probes for the performance table.
4. Fixture tests beside the existing suites: `server/earning-licenses.test.mjs`
   for day bucketing, positive-amount filtering, missing `completedAt`, duplicate
   `licenseId` inside one day, and incomplete coverage failing closed;
   `server/pending-rewards.test.mjs` for day attribution of pending and for
   `unlockState: "unknown"` staying unknown.
5. `npm run verify`, plus the frontend visual check at 375/768/1280/1440 once the
   chart change lands.

## 6. Verified vs unresolved

Verified in this repo:

- Today's earning-license count is a rolling 24H union over a complete
  performance scan; no UTC-day count exists.
- `rewards.daily-statistics` carries per-UTC-day reward value with no license
  identity.
- Historical counts are recorded observations only and are never backfilled.
- `rewards_get_allocations` rows carry `licenseId`, `completedAt`, `createdAt`,
  `amountMicros`, and `availableAt`; the pending filter is the same RPC with
  `isCompleted: false`.
- NodeHub's pending aggregation validates membership and currently discards the
  allocation day.

Verified from U-Dash:

- Daily per-license counting is client-side over `completedAt` UTC days with
  `amountMicros > 0`, paged at 500 rows.
- Pending is `availableAt` in the future, already included in lifetime totals,
  excluded from withdrawable balance.
- U-Dash does not stack pending on its daily bar.

Unresolved, each needs one live read:

- Whether `statistics_incentives_daily.sumMicros` includes pending allocations.
  This does not gate `pendingMicros` itself, which is known from the allocation
  records; it only decides how the two series reconcile and which `basis` a day
  may carry.
- The reconciliation rule for days where allocation-derived totals and
  `rewards.daily-statistics` disagree, beyond leaving `basis` unset.
- The meaning of the `bucket` field on daily-statistics rows; the captured
  fixture shows `"all"`
  (`server/fixtures/authenticated-reads.redacted.json:45-52`) and the registry
  notes that optional date and node filters exist.
- Whether the provider honors `take: 500` on `rewards_get_allocations`, and how
  many allocations a representative account has, which decides whether the
  historical scan needs caching.
- Whether a pre-scan historical day can be reconstructed at all. If the provider
  returns only a bounded allocation history, earlier days stay unavailable, not
  zero.

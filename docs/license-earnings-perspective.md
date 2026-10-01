# License earnings perspectives

## Source evidence and boundaries

Inspected main `6d1e42c` and the existing branches before editing. PR31 is a
separate unmerged draft and is outside this change. Both original PC checkouts
remain untouched; implementation is in an isolated local clone.
Before final validation, rebased without conflicts onto current main `efa38bc`,
which includes PR32 `45d6625` (subject-checked message-thread license binding)
and PR33 `efa38bc` (accent canvas shading). Both upstream behaviors are retained.

The existing History activity toggle converted only the activity rows. Its
totals, analytics, chart, and daily table continued showing the daily RPC.

`statistics_license_daily.sumMicros` and performance `upsAllMicros` do not have
a confirmed owner attribution contract. The unresolved attribution, date,
pending, and settlement questions in `reward-review-provider-gate.md` still
apply. They must not become the conversion input or lift the reward-review gate.

Read-only public source inspection on 2026-10-01 established:

- The official portal [bundle](https://manage.unetwork.io/assets/index-BGqiL0r9.js)
  passes `leaseSharePercentage`, default `leaseDefaultSharePercentage`, and lease
  `sharePercentage` as `unoShare`. Its split renderer labels that value UNO and
  `100 - value` ULO. The current inventory projection has the same direction.
- The same official SDK's `getAllocations` passes `licenseId`, `skip`, and `take`
  to `rewards_get_allocations`. This is a discovered read filter, not an invented
  endpoint. Every returned row must still match the selected license.
- The public U-Dash [license detail bundle](https://www.udash.xyz/_next/static/chunks/0q84pvnj-02b4.js)
  labels `type: "license_owner"` as License Owner Incentive and treats its
  `amountMicros` as UNO in its share export. `license_operator` is separate.
  This agrees with the owner incentive ledger observations already recorded in
  `reward-review-provider-gate.md`. This establishes the chosen allocation
  source, not the daily aggregate's meaning or a claim eligibility contract.
- `readSource` already checks allocation `userId` against the authenticated
  subject. The selected owner read also requires current owned-license binding.

UNO remains the default provider daily view. ULO uses a complete selected-license
walk of **owner allocations only**, grouped by `completedAt` in UTC. The UI must
explain that source difference. Lifetime/rolling metrics remain provider-reported
and are outside this selected history perspective.

The reader requests 20 records per page, follows every full page (including
operator/referral-only pages), verifies a short page has no further records at
its exact tail offset, and rereads the first page before publishing any total.
Duplicate IDs, selection changes, undated nonzero amounts, unstable heads,
provider page-size clamping, failed reads, or the 500-page/120-second budget
make the estimate unavailable. These checks cannot turn a live provider ledger
into an immutable historical snapshot or establish deleted-record retention.

ULO = UNO owner allocation micros * current ULO percentage / current UNO
percentage, rounded to the nearest micro (ties away from zero). A 45/55 split
maps 4,500,000 UNO micros to 5,500,000 ULO micros. It does not multiply by 0.55.
All ULO displays are estimates using the current recorded split across the
selected dates. Historical split changes and actual operator credits are unknown.

## Failure cases to verify before implementation

- Wrong split direction or percentage-only multiplication.
- Missing, negative, nonfinite, out-of-range, noncomplementary, or zero UNO split;
  valid fractional shares; zero ULO share; negative adjustments; huge micros;
  malformed or unsafe numeric amounts; rounding at positive and negative ties.
- Unauthorized, foreign, missing, or changed license ownership; a provider that
  ignores the license filter; foreign allocation subjects; operator/referral
  rows entering the owner sum; duplicated, oversized, incomplete, or drifting
  pages; malformed/missing completion dates; cursor limits; cancellation.
- Activity values disagreeing with totals, windows, analytics, chart axes/tooltips,
  or tables. Pending owner rewards accidentally appearing as estimated ULO unlocks.
- License or account changes retaining old data or perspective; period changes
  losing the selection; loading/failure/empty states showing old or fabricated
  amounts; null uptime disappearing when rewards are absent.
- Keyboard selection, pressed states, screen-reader labels, and overflow at
  375, 768, 1280, and 1440 pixels.

No payout, license edit, migration, credential change, deployment, main merge, or
PR31 change is part of this work. Provider semantics and reward-review approval
gates remain unchanged.

## Local validation on the gaming PC

- Node 23.0.0; tests use `NODE_OPTIONS="--experimental-strip-types --experimental-sqlite"`.
- `npm run lint`, `npm run build` (TypeScript + Vite), `audit:contracts`,
  `security:scan`, `audit:client`, `audit:bundle`, and `canary:public` pass.
  The canary reads only public country/config routes.
- The 10 earnings tests cover exact ratio math, fractional/invalid/zero splits,
  negative/huge amounts, owned and recipient attribution, short-tail checks,
  multiple pages including operator-only pages, head confirmation, invalid
  dates/envelopes/cursors, duplicates, page limits, failed pages, and cancellation.
- Current main's clean isolated baseline: BFF 1,094 tests, 1,083 pass, 11 fail.
  Toggle branch: BFF 1,104 tests, 1,093 pass, the same 11 fail. The added fixture
  route expectation was a regression, corrected before these final runs.
- `npm run test:ci`: both clean current main and toggle branch have 124 tests,
  96 pass and the same 28 fail. Windows failures include URL pathname handling,
  POSIX storage paths/permissions, CRLF workflow assertions, test subprocess
  behavior, and a D1 temporary directory lock. These are baseline-confirmed;
  `npm run verify` is therefore not fully green on this PC.
- Fresh **Google Chrome 154.0.8037.57**, headless Playwright, synthetic local
  fixture servers only. Existing browser sessions/profiles are untouched.
  `scripts/license-earnings-browser-check.mjs` passes at 375/768/1280/1440 pixels:
  keyboard toggle/pressed state, total/activity/analytics/window/table/chart
  consistency (bar/line/area), full owner pagination, table pagination, selected
  license and date changes, missing/zero owner splits, zero operator split,
  retained uptime gaps, unchanged lifetime values, no page overflow, incomplete
  reads/retry, empty states, and stale responses. Screenshots reviewed visually.

Repeat browser QA with local demo BFF + Vite running and Playwright available:
`node scripts/license-earnings-browser-check.mjs`. On this PC the existing
Playwright installation is supplied through `PLAYWRIGHT_MODULE`; no dependency
or lockfile change is needed. Local logs, baseline comparison, screenshots, and
browser report live under ignored `artifacts/earnings-perspective/`.

No authenticated live owner-reward read was performed. Allocation retention,
completion-date semantics, historical splits, and operator credits remain
provider limitations; estimates confer no claim eligibility or automatic approval.

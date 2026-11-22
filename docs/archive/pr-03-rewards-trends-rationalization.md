# PR #3 Agent Plan: Rewards + Trends Rationalization

## Objective

Rationalize **Rewards** and **Trends** so each page has one clear job, removes analytics already owned by Insights, and stops making operators navigate multiple versions of the same reward story.

PR #1 establishes Overview as the command center. PR #2 establishes Insights as the interpretation layer. PR #3 should make the remaining reward surfaces feel intentional:

- **Rewards:** money movement, balances, allocations, and withdrawal history
- **Trends:** historical exploration and drilldown across time and licenses

Guiding rule:

> Rewards explains what was earned and paid. Trends explains how performance evolved over time.

Do not recreate Insights on either page.

---

## Prerequisites and coordination

Implement after PR #1 and PR #2, or rebase onto their shared UI/resource primitives before final review.

Reuse their patterns for:

- KPI summaries
- section headers
- loading / stale / partial states
- freshness labels
- context chips
- chart keyboard behavior
- contextual drilldowns

If this work runs in parallel with PR #4 or PR #5, avoid changing shared shell/navigation primitives without coordination.

---

# Product boundaries

## Rewards owns financial/account reward records

Rewards should answer:

- What is available now?
- What is pending?
- What has been recorded historically?
- What allocations produced those totals?
- What withdrawals happened and what is their status?
- Which records are missing or not yet available?

Rewards should not be a broad fleet analytics page.

## Trends owns time-series exploration

Trends should answer:

- How have rewards changed over time?
- How has earning-license participation changed across real observations?
- How does a selected license behave historically?
- How do reward and uptime histories compare where both are actually available?

Trends should not be the home of complete-fleet rankings once Insights owns curated complete-scan findings and Nodes owns fleet operations.

---

# Current problems to solve

The current product spreads similar reward analytics across Overview, Rewards, Trends, Insights, Earning Licenses, Reward Analytics, Fleet Performance Scan, and per-license history.

Problems:

1. Operators see the same 24H/7D reward metrics repeatedly.
2. Rewards mixes balances, analytics, charts, and navigation shortcuts.
3. Trends is overloaded with summary metrics, reward analytics, earning-license scans, network analytics, fleet rankings, full scans, and license history.
4. Full-fleet analysis competes with historical exploration.
5. Advanced chart controls appear before the operator has a clear reason to use them.
6. Page-scoped and scan-scoped data can be visually adjacent without enough hierarchy.

PR #3 should reduce the number of concepts on each page.

---

# Scope A: Rebuild Rewards around the reward lifecycle

## 1. Top summary

Use a concise row with no more than four primary values:

- Available rewards
- Pending rewards
- Recorded/lifetime rewards
- Recent withdrawal state or amount only if it adds real decision value

Do not repeat Today / 7D here if those values are already better served by Overview, Insights, or Trends.

Missing remains unavailable, never zero.

## 2. Make pending vs available understandable

Operators should be able to distinguish:

- recorded rewards
- pending rewards
- available/redeemable rewards
- completed withdrawals

Use short plain-language supporting text. Avoid provider-contract vocabulary in primary labels.

Preserve the existing reward valuation note where legally/product-wise necessary, but make it visually secondary.

## 3. Make allocations and withdrawals the core records

Replace generic analytics-first ordering with a transaction/accounting-first flow.

Preferred structure:

1. Reward balances
2. Pending / allocation summary
3. Record switcher: Allocations | Withdrawals
4. Data table
5. Export action scoped to the active loaded dataset

Requirements:

- Preserve pagination truthfully.
- Export only what is actually loaded unless a complete export contract exists.
- Say when export is page-scoped.
- Keep statuses visually clear without relying on color alone.
- Make dates/times and UTC semantics explicit where needed.

## 4. Remove broad analytics from Rewards

Move or remove from Rewards:

- large Reward Performance Profile
- general earnings trend if it duplicates Trends
- generic Workspace Actions card
- complete-fleet or earning-license analysis

A tiny sparkline or contextual link to Trends is acceptable if it materially improves orientation, but the Rewards page should stay focused on reward records.

---

# Scope B: Rebuild Trends as the historical explorer

## 5. One primary historical chart

Trends should have the richest time-series control set in NodeHub, but still avoid unnecessary controls.

Preferred range controls:

- 7D
- 30D
- 90D
- All

1D may remain only if the source truly supports a useful intra-day experience. Do not label a single daily total as an hourly trend.

Choose one default visual form. Do not require the user to select Bar/Line/Area just because all three exist.

Allow Daily vs Cumulative only if it is still useful after PR #2.

## 6. Reward patterns become secondary analysis

Keep useful derived analytics such as:

- average per observed day
- average per earning day
- best day
- streaks
- observed range
- weekday profile

But collapse them into a secondary **Reward patterns** section rather than leading the page.

The large weekday table should be behind disclosure or a secondary tab if it remains.

## 7. Earning-license observations

Keep earning-license history only as what it actually is: NodeHub complete-scan observation history.

Requirements:

- Never backfill missing scan dates.
- Never imply it is provider-native daily history.
- Show observation freshness.
- Allow the operator to overlay it on rewards only when both series can be shown without implying identical time windows.
- If no observations exist, use a quiet empty state with a path to run/refresh full analysis elsewhere.

Do not put the expensive full scan workflow itself on Trends after PR #2 unless there is a strong implementation reason.

## 8. Per-license historical drilldown becomes first-class

The most valuable differentiator for Trends should be selecting a license and seeing its historical reward and uptime records.

Improve the selector:

- Search by alias or license ID if the current dropdown is unwieldy.
- Respect focused-license context from other pages.
- Preserve direct links.
- Show the selected license identity clearly.
- Keep unavailable periods visibly unavailable.

The drilldown should answer:

- What did this license earn over the selected period?
- What uptime was reported?
- What task/category records were observed when returned?

Do not infer missing days.

## 9. Remove fleet-ranking responsibilities from Trends

After PR #2 and PR #4:

- remove page-scoped Performance Highlights from Trends
- remove whole-fleet ranking tables from Trends
- move complete-fleet operational exploration to Nodes
- let Insights own curated findings from complete scans

Trends may link to those destinations contextually.

---

# Shared interaction requirements

## Context

Reward window context should remain consistent across Overview, Insights, Rewards, Trends, and per-license history when the semantics actually align.

Do not force a shared context value onto a component whose source uses a materially different period definition.

## Loading and refresh

- Keep last successful data visible during refresh.
- Do not blank transaction tables because an unrelated chart refreshes.
- Partial allocation failure must not hide withdrawals.
- Partial withdrawal failure must not hide balances.
- License-history failure must not hide account reward trends.

## Freshness

Distinguish:

- account reward summary freshness
- allocation/withdrawal page freshness
- daily history range
- earning-license scan observation freshness
- selected-license history freshness

Do not fake one timestamp for all of them.

---

# Accessibility

Verify:

- record tabs/switchers have correct semantics
- table headers remain associated with data
- pagination announces page changes without excessive live-region chatter
- chart interaction follows the PR #1 accessibility model
- license search/selection is fully keyboard operable
- cumulative/daily controls expose pressed/selected state correctly
- status is understandable without color
- 200% zoom and 375px widths remain usable

---

# Performance

- Do not run full-fleet scans automatically from Rewards or Trends.
- Do not duplicate daily reward reads between sibling components.
- Share already-loaded summary/history data where practical.
- Lazy-load heavy secondary analytics.
- Ensure removing fleet scan modules from Trends reduces rather than increases the route chunk.
- Avoid rendering very large raw histories until disclosed.

Measure before/after:

- route JS size
- first useful render
- request count
- refresh request count
- time to switch record tabs
- time to open selected-license history

---

# Edge states to test

At minimum:

1. zero balance, no history
2. available rewards with no pending rewards
3. pending rewards with no withdrawals
4. withdrawals but no allocation page
5. allocation page but withdrawals unavailable
6. partial summary
7. daily history missing values
8. prior historical records but zero current-period rewards
9. one earning-license observation
10. multiple observations with date gaps
11. selected license with full history
12. selected license with partial history
13. focused license no longer present
14. thousands of licenses in selector/search
15. long aliases and IDs
16. large reward values
17. pagination first/middle/last page
18. export disabled/enabled
19. slow refresh with prior data visible
20. refresh failure
21. mobile/tablet/desktop/wide desktop
22. light/dark/custom accent
23. keyboard-only
24. reduced motion

---

# Implementation order

## Phase 1: map overlap

Document every Rewards and Trends section, its source, and whether Overview or Insights already owns the same question.

## Phase 2: Rewards simplification

Rebuild Rewards around balances, allocations, withdrawals, and export.

## Phase 3: Trends simplification

Remove fleet-ranking/full-scan responsibilities and establish one historical exploration flow.

## Phase 4: License drilldown

Improve focused-license search/selection and historical detail.

## Phase 5: secondary pattern analytics

Reintroduce only the derived analytics that still add value.

## Phase 6: states, accessibility, performance

Test all partial and stale cases before visual polish.

---

# Likely files

Inspect first:

- `src/App.tsx`
- `src/components/trends-workspace.tsx`
- `src/components/earnings-trend.tsx`
- `src/components/reward-analytics.tsx`
- `src/components/earning-licenses.tsx`
- `src/components/license-history.tsx`
- `src/components/fleet-performance-scan.tsx`
- `src/components/performance-highlights.tsx`
- `src/lib/reward-analytics.ts`
- `src/lib/earning-license-series.ts`
- `src/lib/operator-context.ts`
- `src/index.css`

Do not edit every listed file automatically.

---

# Non-goals

PR #3 does not:

- redesign Nodes
- redesign Licenses or Dispenser
- redesign Messages
- change provider reward semantics
- invent new withdrawal capabilities
- enable financial writes
- add full-fleet auto scans
- rebuild the global shell

---

# Acceptance criteria

PR #3 is complete when:

- Rewards is clearly a reward-record/accounting surface.
- Trends is clearly a historical exploration surface.
- Insights no longer has obvious analytical duplication in either page.
- Full-fleet rankings/scanning no longer dominate Trends.
- Account rewards and per-license histories stay truthful under missing data.
- Refreshes preserve useful stale data instead of blanking the workspace.
- Charts are keyboard-usable without excessive tab stops.
- Mobile and 200% zoom are usable.
- `npm run verify` passes.
- Manual fixture/demo browser acceptance is completed in light and dark mode.

---

# Handoff to PR #4

PR #4 will make **Nodes** the fleet operations workspace. Any fleet-wide sorting, exception review, status filtering, complete-scan raw rows, and operational drilldown removed from Trends should land there rather than being deleted from the product.
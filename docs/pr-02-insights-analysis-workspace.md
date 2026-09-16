# PR #2 Agent Plan: Insights Analysis Workspace

## Objective

Turn the current **Insights** page into a focused analysis workspace that answers three questions quickly:

1. **What changed?**
2. **Where is the change coming from?**
3. **What should I inspect next?**

PR #1 establishes Overview as the operational command center. PR #2 should build on that product grammar and make Insights the place where an operator explains performance without turning the page into a wall of charts or provider-contract notes.

The guiding rule for this PR is:

> Present conclusions first, evidence second, data caveats last.

Insights should feel like a senior analyst prepared the page for the operator. It should not feel like a collection of every metric the API can return.

---

## Prerequisite

Implement PR #2 after PR #1 is merged or after its shared primitives are available on the working branch.

Reuse the patterns established by PR #1 for:

- KPI summaries
- Section headers
- Loading and refreshing states
- Data freshness
- Partial-data treatment
- Context chips
- Drilldown actions
- Chart accessibility
- Responsive spacing

Do not create a second visual grammar specifically for Insights.

---

# Product boundary

## Overview owns operational awareness

Overview answers:

- How is the account doing now?
- Are rewards being generated?
- Is anything broken or requiring attention?
- Where should I go next?

## Insights owns interpretation

Insights answers:

- How did rewards change versus the prior comparable period?
- Are more or fewer licenses contributing?
- Which licenses account for the largest share of current performance?
- Which licenses are unusual enough to inspect?
- Is current fleet health consistent with the reward picture?
- How fresh and complete is the evidence behind those findings?

## Trends remains the detailed explorer for now

Do not turn Insights into another copy of Trends.

For PR #2, the intended distinction is:

- **Insights:** curated findings and comparisons
- **Trends:** detailed chart exploration and per-license historical drilldown

Insights may link into Trends for deeper inspection.

A later PR can decide whether Trends remains a separate top-level destination or should be consolidated after both experiences have matured.

---

# Current problems to solve

The existing Insights page repeats much of Overview and Trends:

- Another KPI strip
- The same earnings trend component
- Reward performance profile
- Signal Coverage
- Attribution Boundary
- Fleet Performance Highlights based on the currently returned page
- Insight Actions navigation card
- Earning-license scan appended below the workspace

This creates several problems:

1. The page tells the operator what data exists more often than what the data means.
2. Several sections repeat metrics that are already visible elsewhere.
3. Page-scoped fleet rankings can look more authoritative than they really are.
4. Expensive full-fleet analysis exists, but it is not integrated into the primary Insights story.
5. Provider limitations and source semantics consume too much primary screen space.
6. The page does not clearly distinguish observation from explanation.
7. The operator has to assemble the conclusion manually from many widgets.

PR #2 should fix the information architecture first, then polish the presentation.

---

# Scope

## 1. Replace the current top section with an Analysis Summary

Create one concise summary row that tells the operator what is happening in the selected period.

Preferred primary metrics:

1. **Rewards in selected period**
2. **Change vs prior comparable period**
3. **Earning licenses** from the latest complete scan, when available
4. **Fleet health signal** from complete scan data when available, otherwise clearly labeled as a current returned snapshot

Possible fleet-health choices include:

- Average uptime
- Flagged licenses
- Licenses reporting zero uptime

Choose the metric that adds the most decision value without repeating another nearby section.

### Requirements

- Do not repeat values already displayed immediately below unless the second appearance adds new context.
- Missing values remain unavailable, never zero.
- Period comparisons must use comparable windows.
- The current and prior periods must use the same timezone and inclusion rules.
- If the source data is not complete enough to produce a trustworthy comparison, show the comparison as unavailable instead of estimating it.
- Show a concise freshness label for any value derived from a full-fleet scan.

---

# 2. Add trustworthy period-over-period comparison

Insights should answer "what changed" without making the operator calculate it mentally.

Support a small set of useful windows, preferably:

- 7D
- 30D
- 90D when enough returned daily history exists

The default should be **7D** unless product evidence strongly supports another choice.

For each selected window, compare the current period with the immediately preceding equal-length UTC period when the daily reward records support it.

Example:

- Current 7D: September 10 through September 16 UTC
- Prior 7D: September 3 through September 9 UTC

### Comparison output

Show:

- Current rewards
- Prior-period rewards
- Absolute difference
- Percentage difference when the denominator is non-zero and the calculation is meaningful

### Rules

- Do not compare partial current periods to complete prior periods without clearly accounting for the mismatch.
- Do not treat missing days as zero.
- Do not calculate a percentage change from a prior period of zero.
- If either period contains unknown reward values that prevent a trustworthy total, show the comparison as unavailable.
- Keep the math in a tested helper rather than embedding calculation logic directly in the component.

---

# 3. Rebuild the primary earnings visualization

Insights should have one primary chart, not several competing reward visualizations.

Use the shared chart work from PR #1, but allow a richer analysis mode than Overview.

### Preferred behavior

- Period selector: 7D / 30D / 90D / All when supported
- One chosen chart form by default
- No Bar / Line / Area chooser unless user testing proves it materially helps
- Daily rewards as the primary series
- Optional earning-license overlay only when real observed scan history exists
- Current-period and prior-period context available without clutter

### The chart must not imply data that does not exist

The existing earning-license history is NodeHub observation history from complete scans. It is not a provider-native historical daily series.

Therefore:

- Do not interpolate missing scan days.
- Do not backfill observations.
- Do not join rolling 24H earning-license counts to UTC daily reward records as if they are identical time windows.
- Make the distinction available in secondary disclosure without putting a paragraph of contract language beside the chart.

### Accessibility

Use the improved chart interaction model from PR #1.

Do not reintroduce dozens of sequential keyboard tab stops.

Keep an accessible way to inspect exact data values, such as a chart-level keyboard interaction or expandable data table.

---

# 4. Add a curated "What changed" section

This is the main product improvement in PR #2.

Create a compact findings section that translates loaded data into a small number of useful observations.

The page should normally show **zero to five** findings, ordered by relevance.

Do not fill space just to have findings.

## Allowed finding types

### A. Reward movement

Examples:

- "7-day rewards are 18% lower than the previous 7 days."
- "$42.31 less was recorded than in the prior period."

Only show when both periods are comparable and complete enough for the calculation.

### B. Earning-license participation

Examples:

- "412 licenses reported positive rewards in the latest 24H scan."
- "The latest complete scan found 57 fewer 7D earning licenses than the previous observed scan."

Only compare scan observations when two real comparable observations exist.

Do not invent historical scan values.

### C. Reward concentration

When a complete fleet scan exists, calculate how much of total 7D rewards comes from the top 5 or top 10 licenses.

Example:

- "The top 10 licenses account for 24% of scanned 7D rewards."

This can help identify whether performance is broad or concentrated.

Requirements:

- Use the complete scan only.
- Exclude invalid/missing rows according to existing correctness rules.
- State the scanned period and freshness nearby.

### D. Low-uptime / low-reward overlap

When a complete scan exists, identify useful overlap such as:

- Licenses with unusually low uptime and low 7D rewards
- Licenses with strong uptime but zero or unusually low 7D rewards

This is especially useful because strong uptime plus poor rewards may be worth investigation.

Use descriptive language only.

Allowed:

- "18 licenses have 90%+ reported uptime but no positive 7D rewards in this scan."

Not allowed:

- "Low uptime caused rewards to fall."

### E. Flagged or exception concentration

Examples:

- "12 flagged licenses were returned in the complete scan."
- "8 of the flagged licenses are also in the bottom quartile for 7D rewards."

Only derive claims from complete scan data when the wording implies fleet-wide coverage.

---

# 5. Establish a strict evidence and causality policy

Insights must never sound more certain than the underlying data.

Create a small tested insight-generation layer rather than writing ad hoc conditional sentences throughout the React component.

A finding should carry enough metadata to explain:

- Finding type
- Human-readable statement
- Scope
- Observation timestamp or period
- Evidence source category
- Optional destination for drilldown

Example internal shape:

```ts
{
  id: "high-uptime-zero-rewards",
  severity: "review",
  title: "18 high-uptime licenses recorded no positive 7D rewards",
  detail: "Based on the complete fleet scan from ...",
  href: "#/nodes?...",
  evidence: "complete-fleet-scan"
}
```

The exact type can differ, but keep insight derivation separate from presentation.

## Do not claim causality from correlation

Never write statements such as:

- "Rewards fell because uptime dropped"
- "More licenses caused rewards to increase"
- "This task caused the decline"

unless the data contract actually establishes that relationship.

Prefer:

- "Rewards fell while the latest scan also shows..."
- "These signals moved in the same direction."
- "This group is overrepresented among low earners in the current scan."

---

# 6. Make complete fleet analysis a first-class Insights capability

The existing complete fleet scan is one of the most valuable analytical capabilities in NodeHub, but it currently lives as a large secondary tool in Trends.

PR #2 should make the latest **complete ownership-checked scan** part of the Insights data model.

### Preferred behavior

- Do not automatically run a full fleet scan on page load.
- Reuse a recent complete scan when the backend/client can safely provide it.
- Show scan freshness clearly.
- Give the operator one clear **Refresh full analysis** or **Analyze all licenses** action.
- While a scan is running, keep the prior successful analysis visible when possible.
- Show progress/status without blocking unrelated reward analysis.
- If the new scan fails or returns partial coverage, keep the previous complete result visibly labeled as older rather than replacing it with incomplete data.

### Architectural preference

Avoid maintaining separate independent scan state in both Insights and Trends.

If practical within this PR, create a shared hook/resource layer for the complete fleet scan so both workspaces can consume the same successful result and freshness semantics.

Do not add global state machinery just for this feature if a smaller resource abstraction is sufficient.

### Performance

The current scan may take up to roughly two minutes for large fleets.

Therefore:

- It must remain on demand.
- It must be cancellable where the current request system supports cancellation.
- One operator action should not start duplicate scans.
- Page navigation should not silently restart a completed scan.

---

# 7. Replace page-scoped rankings with complete-scan rankings

The existing Insights page can show "Fleet performance highlights" from the currently returned performance page.

That is too easy to interpret as a fleet-wide ranking.

For Insights:

- Do not show "Top fleet" or "Lowest fleet" rankings from a single paged response.
- If no complete scan exists, show a clean prompt to run full analysis.
- Once a complete scan exists, show concise complete-scan highlights.

Recommended groups:

### Top contributors

Top 5 licenses by 7D rewards.

### Needs investigation

Prefer a useful exception list over simply "lowest uptime."

Good candidates:

- High uptime + zero/low rewards
- Flagged licenses
- Zero uptime
- Large performance outliers

Keep the list short.

Each row should drill directly to the license or filtered Nodes view when possible.

Do not repeat the entire complete-scan table on Insights. Detailed scanning, searching, sorting, and per-license history can remain in Trends/Nodes.

---

# 8. Collapse Signal Coverage and Attribution Boundary into Data Quality

The current page gives primary card space to Signal Coverage and Attribution Boundary.

The correctness is good. The placement is not.

Replace those cards with a compact **Data quality** disclosure.

The collapsed state should communicate only what the operator needs to know at a glance, for example:

- Reward history: current
- Fleet scan: complete, observed 18 minutes ago
- Missing sources: none

When expanded, it may explain:

- Which datasets are loaded
- Which are paged/current-page only
- Which findings require a complete scan
- Which data is unavailable
- Why missing values are not treated as zero
- The distinction between NodeHub scan observations and provider-native historical series

Do not expose raw endpoint names or internal implementation wording unless needed for debugging.

---

# 9. Remove generic navigation from Insights

Remove the current **Insight actions** card.

Do not end the page with another navigation directory.

Instead, attach contextual drilldowns to the analysis that creates the need for them.

Examples:

- Reward comparison -> "Open detailed trends"
- High-uptime zero-reward finding -> "Inspect licenses"
- Flagged group -> "Review flagged licenses"
- Complete scan summary -> "Open whole-fleet explorer"

The sidebar remains the general navigation system.

---

# 10. Rework Reward Performance Profile

The current Reward Performance Profile has useful calculations but is too large and table-heavy for the main Insights story.

Keep the useful analytics, but reorganize them around questions rather than metrics.

### Keep or reuse

- Average per observed day
- Average per earning day
- Best day
- Earning streak
- Observed range
- Activity coverage when it adds value

### Reduce or move behind disclosure

- Lowest day if it provides little decision value
- Large weekday table in the primary flow
- Dense allocation coverage details

A compact secondary section or expandable **Reward patterns** panel is preferred.

Do not delete tested analytics helpers merely because their current presentation is being reduced.

---

# 11. Loading, stale-data, and partial-data behavior

Use PR #1's resource-state improvements.

Insights has multiple independent evidence layers, so partial failure should not blank the whole page.

## Expected behavior

### Summary rewards loaded, fleet data loading

Show reward comparison and chart immediately.

Keep fleet-specific findings in a quiet loading state.

### Current page statistics loaded, complete scan absent

Show only analysis that is safe from the current data.

Prompt for full analysis where needed.

### Prior complete scan exists, refresh running

Keep the prior scan-derived findings visible and label them with their observation time.

### New scan fails

Keep the last complete scan if available.

Show the refresh failure separately.

### Daily rewards unavailable

Do not hide fleet scan analysis that is still valid.

### Fleet scan unavailable

Do not hide reward analysis that is still valid.

No single secondary source should unnecessarily take down the full workspace.

---

# 12. Data freshness

Every analytical conclusion needs honest freshness semantics.

Distinguish at least:

- Daily reward record period
- Current statistics snapshot
- Complete fleet scan timestamp
- Earning-license observation timestamp

Do not use one global "Updated" time to imply every analytical layer was observed at that exact moment.

Prefer a quiet per-section timestamp where the source age matters.

Examples:

- "Rewards through Sep 16 UTC"
- "Fleet scan observed 18 min ago"
- "Earning-license observation Sep 16, 15:02 UTC"

Avoid excessive timestamp noise. Only show freshness where it changes how the operator should interpret the result.

---

# 13. Responsive design

Insights should remain easy to scan at all supported widths.

### Desktop

Prefer a strong primary analysis column with a narrower contextual column only when both remain useful.

Do not recreate the current right rail just because space exists.

### Tablet

Stack analysis sections in decision order.

### Mobile

- Summary metrics become a clean vertical or 2-column arrangement.
- Findings stay readable without horizontal scrolling.
- Charts remain usable without tiny labels.
- Complete-scan refresh/status remains visible without dominating the screen.
- Data Quality disclosure works with touch and keyboard.

Avoid dense four-card mini dashboards inside cards.

---

# 14. Accessibility requirements

Verify:

- Logical heading order
- Findings are meaningful without color
- Percentage change has accessible text, not only an arrow/color
- Charts follow the improved PR #1 focus pattern
- Expandable Data Quality uses semantic `details/summary` or an equally accessible pattern
- Scan status uses `role="status"` without repeated noisy announcements
- Scan failure uses an appropriate alert treatment
- Drilldown links state their destination clearly
- Keyboard users can reach every action in a predictable order
- 200% zoom remains usable
- Reduced motion remains respected
- Custom accent colors preserve contrast
- Mobile touch targets remain large enough

---

# 15. Performance requirements

PR #2 must not make Insights expensive by default.

Requirements:

- No automatic whole-fleet scan on initial load.
- No duplicate full scans caused by rendering multiple components.
- Keep heavy analysis code inside the lazy Insights chunk where possible.
- Memoize derived fleet calculations that sort or scan thousands of rows.
- Avoid sorting the full fleet repeatedly during every render.
- Do not load per-license history until the user asks to inspect a license.
- Preserve request cancellation and timeouts.
- Keep the last good result where safe instead of re-fetching on every navigation.

Measure where practical:

- Initial Insights requests before/after
- Time to first useful reward analysis
- Time to stable layout
- Main-thread work when processing a fleet with thousands of rows
- Full-scan request count per operator action
- Bundle impact of the new insight-generation layer

---

# 16. Edge states to explicitly test

Insights must look intentional for:

1. No reward history
2. One day of reward history
3. Fewer than 14 usable days, so 7D prior comparison is unavailable
4. Current 7D available, prior 7D incomplete
5. Prior comparable period = $0
6. Current period = $0
7. Negative/zero percentage edge cases
8. Missing daily reward values
9. Sparse daily records
10. No earning-license scan has ever been run
11. One complete earning-license observation
12. Multiple real scan observations
13. No complete fleet scan
14. Complete fleet scan available
15. Complete scan older than the current session
16. Refreshing a complete scan
17. Complete scan refresh fails
18. Partial scan returned
19. Thousands of licenses
20. No flagged licenses
21. Many flagged licenses
22. No high-uptime zero-reward exceptions
23. Many high-uptime zero-reward exceptions
24. Rewards concentrated in a handful of licenses
25. Rewards evenly distributed
26. Missing uptime on many rows
27. All uptime values missing
28. All reward values zero
29. Very large reward values
30. Light mode
31. Dark mode
32. Custom accent color
33. 375px mobile
34. 768px tablet
35. 1280px desktop
36. 1440px desktop
37. Very wide desktop
38. Keyboard-only navigation
39. 200% zoom
40. Reduced motion

---

# 17. Implementation order

Follow this order unless repository evidence requires a safer sequence.

## Phase 1: Baseline and map the evidence

Before editing:

- Run Insights in fixture/demo mode.
- Capture current screenshots at mobile/tablet/desktop in light and dark.
- Record current account reads.
- Map every current visible value to its source and scope.
- Identify which values come from current paged statistics versus complete scans.
- Confirm the exact semantics of earning-license observation history.
- Document what can safely support prior-period comparison.

## Phase 2: Build tested analysis helpers

Before redesigning the UI, add pure helpers for:

- Comparable reward-period calculation
- Period deltas
- Fleet reward concentration
- High-uptime / low-reward exception detection
- Complete-scan ranking
- Finding generation

Test edge cases heavily.

Do not embed the business logic directly in JSX.

## Phase 3: Rebuild Insights information architecture

Remove or relocate:

- Signal Coverage primary card
- Attribution Boundary primary card
- Page-scoped fleet rankings
- Generic Insight Actions
- Repeated summary content
- Oversized Reward Performance Profile sections that do not support the main story

Create the new flow:

1. Analysis Summary
2. What Changed
3. Primary earnings visualization
4. Whole-fleet findings / complete analysis state
5. Reward patterns
6. Data Quality disclosure

## Phase 4: Integrate complete fleet scan

Create the reusable scan resource/state if needed.

Ensure prior successful scan handling, refresh state, failure state, and freshness are correct before building rankings on top of it.

## Phase 5: Build complete-scan findings

Add:

- Top contributors
- Reward concentration
- High-uptime / low-reward exceptions
- Flagged/zero-uptime exceptions

Keep the number of visible findings small.

## Phase 6: Chart and comparison polish

Integrate period controls and prior-period context.

Do not add extra chart configuration simply because the shared chart supports it.

## Phase 7: Data Quality disclosure

Move necessary limitations and source scope into the compact secondary experience.

## Phase 8: Responsive and accessibility pass

Test all important breakpoints and keyboard behavior.

## Phase 9: Regression and performance acceptance

Run automated verification and manual browser acceptance.

---

# 18. Files likely involved

Inspect these first. This list is not permission to edit all of them.

- `src/components/insights-workspace.tsx`
- `src/components/earnings-trend.tsx`
- `src/components/reward-analytics.tsx`
- `src/components/performance-highlights.tsx`
- `src/components/fleet-performance-scan.tsx`
- `src/components/earning-licenses.tsx`
- `src/components/trends-workspace.tsx`
- `src/components/metric-strip.tsx`
- `src/components/dashboard-shell.tsx`
- `src/App.tsx`
- `src/index.css`
- `src/lib/earning-license-series.ts`
- `src/lib/fleet-analytics.ts`
- `src/lib/reward-analytics.ts`
- `src/lib/resource-state.ts`
- `src/lib/operator-context.ts`
- `src/lib/bff-client.ts`
- relevant tests in `scripts/`, `server/`, and any component/helper tests already used by the project

Prefer adding small analytical helper modules rather than growing `insights-workspace.tsx` into a large calculation file.

---

# 19. Testing requirements

At minimum, add automated tests for:

### Period comparisons

- Current/prior period boundaries
- Missing days
- Missing reward amounts
- Prior zero
- Current zero
- Percentage calculations
- Partial windows

### Fleet analytics

- Reward concentration
- Ties
- Missing rewards
- Missing uptime
- High-uptime zero-reward detection
- Flagged overlap
- Large fleets

### Insight generation

- No findings when evidence is weak
- Correct ordering
- Correct scope labels
- No whole-fleet statement from paged data
- No causal wording from correlation

### Scan resource behavior

If shared scan state changes:

- One operator action -> one scan
- Prior successful result survives refresh
- Failed refresh does not replace last good scan
- Partial refresh is not presented as complete
- Identity change clears account-scoped data

Run the repository's full verification command before the PR is considered ready.

---

# 20. Non-goals for PR #2

Do not expand scope into unrelated areas.

PR #2 should not:

- Redesign the sidebar
- Redesign Messages
- Redesign Licenses
- Redesign Nodes in full
- Add new upstream write operations
- Add external analytics services
- Add AI-generated narrative summaries
- Add predictions or forecasts
- Add invented task attribution
- Add device/OS segmentation that the verified contract does not provide
- Add automatic fleet scanning on page load
- Replace the existing account security model
- Rebuild every chart in the product
- Remove Trends from navigation yet

If a shared component must change to support Insights, keep the change conservative and regression-test the pages that already use it.

---

# 21. Acceptance criteria

PR #2 is ready only when all of the following are true.

## Product clarity

- A user can explain the main performance change within about five seconds of opening Insights.
- The page clearly separates current performance, prior-period change, and full-fleet findings.
- Primary screen space is spent on conclusions and evidence, not source-contract explanation.
- Overview and Insights no longer feel like two versions of the same dashboard.
- Insights and Trends have distinguishable jobs.

## Correctness

- Missing values are never treated as zero.
- Prior-period comparisons use equal comparable windows.
- Whole-fleet findings use complete scan data only.
- Page-scoped statistics never appear as fleet-wide rankings.
- Scan observations are never interpolated or backfilled.
- Correlation is never presented as causation.
- Failed/partial scans never replace a known complete scan as if they succeeded.

## Interaction

- Complete analysis is on demand.
- One click starts no more than one full scan.
- Prior analysis remains readable during refresh when available.
- Findings drill into a useful destination.
- Generic navigation cards are gone.
- Data quality details are available without dominating the page.

## Accessibility

- Keyboard order is reasonable.
- Chart navigation does not create a long tab trap.
- Findings work without color.
- Change indicators have text equivalents.
- Focus is visible.
- Mobile and 200% zoom remain usable.
- Reduced motion is respected.

## Performance

- Initial Insights load does not trigger a full fleet scan.
- No new duplicated account reads are introduced.
- Large complete scans do not repeatedly sort/recalculate on every render.
- Per-license history remains lazy/on demand.
- Lazy workspace boundaries remain intact.

## Visual quality

- Light and dark modes feel intentional.
- Empty, partial, loading, stale, and error states look designed.
- The page has fewer primary containers than before.
- Labels are concise.
- No decorative UI has been added without a clear job.

---

# 22. Suggested PR description

Use a description close to this structure:

## What changed

- Rebuilt Insights around period comparison and evidence-backed findings
- Added trusted current-vs-prior reward analysis
- Added complete-scan fleet findings and freshness semantics
- Replaced page-scoped rankings with complete-scan results
- Consolidated provider/source caveats under Data Quality
- Reduced duplicate analytics and generic navigation
- Improved loading, stale-data, partial-data, and scan-refresh behavior
- Reused the shared visual/accessibility grammar from PR #1

## Why

Insights previously repeated Overview/Trends and spent too much space describing available data. The new workspace is intended to tell the operator what changed, where to investigate, and how strong the evidence is.

## Verification

Include:

- `npm run verify`
- Before/after screenshots at key breakpoints
- Light/dark screenshots
- Keyboard test notes
- Slow/failed scan test notes
- Request-count comparison
- Full-scan behavior with populated and empty fixture states

---

# 23. Follow-on roadmap after PR #2

Do not lose the remaining product-quality work after Overview and Insights are complete.

## PR #3: Trends + Rewards rationalization

Goal: eliminate the remaining overlap between deep trend exploration, reward history, and the new Insights experience.

Include:

- Decide whether Trends stays top-level or becomes an advanced analysis mode
- Remove repeated KPI strips
- Keep detailed period controls and per-license history where they add unique value
- Simplify Reward Performance Profile presentation
- Clarify reward balances vs generated rewards vs pending vs withdrawals
- Improve payout/allocation history filtering and empty states
- Keep export actions contextual

## PR #4: Nodes + fleet operations

Goal: make fleet management faster for large operators.

Include:

- Stronger search/filter/sort hierarchy
- Saved/URL-preserved filters where useful
- Clear health/status facets
- Better exception-first views
- Faster license drilldown
- Bulk-read workflows only where verified
- Better large-fleet performance and virtualized rendering if needed

## PR #5: Licenses + distribution workflows

Goal: make inventory and lease/distribution work feel like a focused operations product.

Include:

- Reduce dense table friction
- Improve inventory state language
- Make alias/status/group context easier to scan
- Clarify safe read-only vs confirmed action boundaries
- Improve selection/detail transitions
- Review Dispenser overlap and unnecessary clicks

## PR #6: Messages + support workflow

Goal: make messaging feel immediate and dependable.

Include:

- Fast account-wide target lookup
- Clear conversation loading states
- Better unread/resolved states
- Draft/review/send affordances
- Message failure/retry behavior
- Remove any remaining page-bound search assumptions
- Mobile conversation usability

## PR #7: Global shell and final product pass

Goal: make the entire product feel like one system.

Include:

- Navigation hierarchy review
- Decide whether low-frequency pages belong in grouped navigation
- Final empty/loading/error grammar pass
- Final typography and spacing consistency
- Command/search affordance if it removes navigation friction
- Global accessibility pass
- Global performance pass
- Mobile/tablet pass
- Remove dead CSS/components after all page redesigns land
- Final browser acceptance across every authenticated page

---

# Final instruction to the agent

Do not approach PR #2 as a visual redesign exercise.

Start by making the analytical claims correct, scoped, and useful. Then simplify the interface until the operator can understand the main performance story quickly.

Before calling the PR complete, use the page extensively with real or realistic fixture states. Remove anything that does not help answer:

1. What changed?
2. Where is it coming from?
3. What should I inspect next?

If a section cannot justify itself against one of those questions, remove it, relocate it, or hide it behind secondary disclosure.
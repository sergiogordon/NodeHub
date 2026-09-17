# PR #1 Agent Plan: Overview Command Center

## Objective

Turn the current **Overview** page into a calm, decisive operator command center that answers two questions within seconds:

1. **How is my fleet doing right now?**
2. **What needs my attention?**

This PR is not a visual reskin. It is an information-architecture, interaction, loading-state, and shared-UI cleanup that should make the product feel significantly more intentional while preserving the existing verified provider boundaries.

The guiding rule for this PR is:

> Remove more than you add. Prefer one strong answer over several overlapping widgets.

The Overview page should stop feeling like a collection of technically accurate dashboard modules and start feeling like the home screen of an operator product.

---

## Product intent

### Overview owns operational awareness

Overview should answer:

- Is the account healthy?
- Are rewards being generated?
- How many licenses are actually active/bound?
- Is anything broken, missing, flagged, or worth investigating?
- Where should I go next if something needs action?

Overview should **not** be the place for deep analysis, provider-contract explanation, detailed payout history, full fleet ranking, configuration, or dense cross-page navigation.

### Insights owns explanation

Do not turn Overview into the analytics page. The future Insights redesign will answer:

- What changed?
- Why did it change?
- Which licenses or behaviors explain the change?
- What is unusual compared with the previous period?

PR #1 should establish the shared visual and interaction grammar that Insights can reuse later.

---

## Current problems to solve

The existing Overview contains several overlapping layers of information:

- Fleet signal ticker
- Account summary metric strip
- Needs Attention
- Earnings trend
- Your Network panel
- Recent payouts
- Operator shortcuts
- Earning-license scan below the page
- Persistent Workspace Context controls above the page

Several of these communicate the same underlying facts in different forms. The result is more scanning, more vertical space, and more explanation than the operator needs.

The page also exposes too much implementation language such as current-page limitations, provider reads, scan semantics, and account-scoped data boundaries in primary UI positions. Those statements are important for correctness, but most belong in secondary disclosure rather than competing with the operator's actual work.

---

# Scope

## 1. Rebuild the Overview hierarchy

Replace the current sequence with the following hierarchy.

### A. Primary KPI row

Create one concise, high-confidence summary row near the top of the page.

Target four primary metrics:

1. **Fleet / Total Licenses**
2. **Active or Bound Licenses**
3. **24H Rewards**
4. **7D Rewards**

A fifth metric is acceptable only if it materially improves the command-center job. The preferred candidate is a derived **Needs Attention** count, but only if the count can be computed from data already available without overstating whole-fleet coverage.

Requirements:

- Do not show the same number again in another hero-level component.
- Keep labels short.
- Keep data provenance out of the primary label unless ambiguity would otherwise be harmful.
- Preserve `—` or unavailable behavior for missing data. Never silently convert missing values to zero.
- Values must remain readable at narrow widths and with large fleet counts.
- Preserve tabular numerals and good number formatting.

### B. Needs Attention becomes the hero operational section

The existing `AttentionCenter` concept is the strongest operator-oriented part of Overview. Keep and improve it.

It should surface actionable conditions such as:

- Partial or failed account reads
- Flagged licenses returned by the provider
- Zero-uptime licenses from the data currently available
- Pending rewards
- Bridge assets in transit when meaningful

Improve the presentation so the operator can distinguish severity and next action instantly.

Requirements:

- Highest severity items first.
- One clear action per item.
- Keep wording user-facing. Avoid phrases that sound like internal debugging telemetry unless needed for accuracy.
- Preserve the existing safeguards that distinguish returned-page data from whole-fleet conclusions.
- Move detailed provenance/caveat language into compact secondary text or disclosure where possible.
- The clear/healthy state should be concise and reassuring, not a large empty panel.
- The loading state should not look like an error or dominate the page.

Do not invent health conclusions from incomplete data.

### C. One compact performance section

Below Needs Attention, show one compact performance area consisting of:

- A simplified earnings trend
- A small fleet/network health summary beside it on larger screens

The Overview chart should be intentionally opinionated.

Default behavior:

- Prefer a 7-day view for Overview.
- Do not expose Bar/Line/Area switching on this page.
- Do not expose Daily/Cumulative switching on this page.
- Do not expose raw-data pagination on this page.
- Do not show advanced dual-axis behavior unless it is already available without adding interaction cost and remains visually quiet.

The richer chart controls belong in Trends/Insights.

### D. Minimal drilldown links

Keep only contextual drilldowns that naturally follow from the information being shown.

Examples:

- View fleet performance
- Review rewards
- Review flagged licenses
- Open bridge activity when there is actually bridge activity

Do not keep a large generic "Operator shortcuts" card on Overview.

---

## 2. Remove or relocate redundant Overview elements

Unless implementation evidence reveals a strong reason to retain them, remove the following from Overview:

### Remove the signal ticker

The current ticker duplicates metrics displayed immediately below it.

Delete it rather than restyle it.

### Remove Recent Payouts from Overview

Payout history belongs in Rewards.

Overview may expose a small pending/available reward signal if operationally useful, but it should not carry a table of historical payouts.

### Remove the Operator Shortcuts card

Navigation already exists in the sidebar and contextual links can live next to the relevant information.

A command center should not need another generic navigation directory at the bottom.

### Remove the standalone Earning Licenses scan from Overview

The current full-account scan can be expensive and conceptually heavy. It should not appear as a large section below the command-center content.

Do not delete the underlying capability.

For PR #1:

- Keep the data plumbing intact where possible.
- Do not automatically trigger additional expensive scanning solely for Overview.
- If prior scan data is already available and useful, it may be shown quietly as secondary context.
- The full scan workflow should live in Trends/Insights or another dedicated analytical surface in a later PR.

### Reduce the "Your Network" panel

Do not repeat Bound, Active, Leased, Total, and similar counts across both the KPI row and a second card.

If a network-health side card remains, use it for complementary information rather than repeated metrics.

Possible complementary content:

- Flagged count
- Lowest returned uptime / health exception count
- Assets in transit
- Data freshness

Only show values the current contract safely supports.

---

# 3. Simplify Workspace Context on Overview

The existing `OperatorContextBar` is useful infrastructure but too visually prominent when the operator has no meaningful cross-page filter active.

For this PR, change the Overview experience so default context does not occupy a large permanent block.

Preferred behavior:

- If the workspace is in its default state, keep the context controls visually minimal or collapsed.
- If a non-default reward window, focused license, or status filter is active, show compact context chips/pills with clear ways to remove them.
- Preserve URL/context synchronization and cross-page behavior.
- Do not break the operator context API or deep-link semantics.

The operator should notice context when it matters, not be asked to think about it on every page load.

This shared refinement may affect other pages if implemented in the shared component. Keep those changes conservative. PR #1 is still an Overview-focused PR.

---

# 4. Improve loading, stale-data, partial-data, and error behavior

The current resource wrapper can replace a page with a single loading line. That is functional but does not feel like a finished product.

Improve this area carefully.

## First load

- Use page-shaped skeletons or stable placeholders for the primary Overview sections.
- Avoid large layout jumps when account reads resolve.
- Skeletons must respect reduced-motion preferences.
- Do not create fake values.

## Refresh / revalidation

When valid data is already on screen:

- Prefer keeping the last successful data visible while a refresh occurs.
- Show a subtle refreshing state rather than clearing the whole surface.
- Do not misrepresent stale data as freshly read.

If this requires a shared resource-state change, keep it narrowly designed and test it carefully because it can affect other workspaces.

## Partial failures

- Keep unaffected sections usable.
- Show the failure nearest the section it affects where practical.
- Do not turn one missing source into a page-level failure if the rest of the Overview data is trustworthy.
- Preserve the rule that unavailable is not zero.

## Error copy

Prefer copy such as:

- "Rewards history is temporarily unavailable."
- "Fleet performance could not be refreshed. Showing the last successful snapshot."

Avoid surfacing raw provider/source naming unless it helps the operator resolve the problem.

---

# 5. Make data freshness meaningful

Audit the current `Updated ...` behavior in the shell.

The timestamp should communicate the age of the displayed account data, not merely the time a session check or refresh request happened.

For PR #1:

- Identify which successful reads can safely establish an Overview freshness timestamp.
- Update the UI only after relevant account data has successfully refreshed.
- If different sections can have materially different freshness, do not fake one universal timestamp. Prefer section-level freshness or a truthful common timestamp.
- If a value comes from a cached full scan, show that scan timestamp separately.

Avoid introducing false precision.

---

# 6. Simplify the Overview chart experience

The shared `Trend` component currently supports:

- 1D / 7D / 30D / 90D / All
- Bar / Line / Area
- Daily / Cumulative
- Earning-license overlay
- KPIs
- Raw data
- Keyboard-accessible per-point tooltips

That is appropriate for a deep analytical workspace, not for Overview.

Do not necessarily fork the entire component. Prefer adding a clean presentation mode / prop set if that keeps behavior maintainable.

### Overview chart mode should:

- Default to 7D
- Use one chart form chosen by product judgment
- Hide chart-type switching
- Hide cumulative switching
- Hide the raw data table toggle
- Keep tooltip access for mouse and keyboard
- Keep a clear chart title and concise description
- Preserve missing-value semantics
- Avoid dozens of sequential keyboard tab stops if a better accessible interaction pattern can provide equivalent information

### Accessibility requirement

Audit chart keyboard behavior.

Do not remove useful screen-reader information merely to reduce tab stops. Consider a chart-level focus model, roving focus, accessible summary/table disclosure, or another pattern that lets keyboard users inspect the chart without tabbing through every plotted day before reaching the next control.

Any accessibility redesign must be tested with keyboard-only navigation and semantic inspection.

---

# 7. Shared UI grammar established by this PR

PR #1 should leave behind reusable patterns for later pages.

Create or refine shared primitives only where they reduce duplication.

Target a consistent grammar for:

### KPI summaries

- Label
- Primary value
- Optional secondary comparison/context
- Optional status/trend indicator only when meaningful

### Section headers

- Title
- One sentence of supporting context at most
- Optional contextual action

### Operational status

- Healthy
- Needs review
- Warning / unavailable
- Loading / refreshing

### Freshness

- Updated timestamp
- Cached / snapshot semantics
- Scan freshness

### Drilldowns

- One contextual action rather than generic action grids

Do not build a large new component library for its own sake.

---

# 8. Visual direction

Keep the existing NodeHub shell, neutral surfaces, account-scoped accent system, Geist typography, responsive sidebar, and dark/light themes.

This is not the PR for a new brand language.

Polish through:

- Better hierarchy
- Less density
- Fewer containers
- More intentional spacing
- Better alignment
- Cleaner labels
- Less explanatory copy
- Stronger state treatment
- Consistent controls

Avoid decorative gradients, glass effects, excessive shadows, arbitrary color, oversized icons, or "AI dashboard" aesthetics.

The product should feel quiet, precise, and expensive.

---

# 9. Performance requirements

PR #1 must not make Overview more expensive to load.

Requirements:

- Do not add a new full-fleet scan to initial Overview load.
- Do not add sequential requests that can be parallelized.
- Preserve lazy loading of secondary workspaces.
- Avoid loading heavy analytical components that are no longer visible on Overview.
- Inspect the production bundle after removing Overview modules. If code can leave the initial path, ensure lazy boundaries still work.
- Keep refresh behavior bounded and cancellable where current infrastructure supports cancellation.

Measure before/after where practical:

- Initial JS for Overview
- Number of account reads on first Overview load
- Number of account reads on Refresh
- Time to stable first useful content in fixture/demo mode
- Layout shifts during loading

Do not optimize by weakening correctness checks or provider ownership validation.

---

# 10. Accessibility requirements

Do a deliberate accessibility pass while implementing, not after.

Verify:

- Logical heading hierarchy
- Keyboard order
- Focus remains visible
- Page-change focus management remains intact
- Context-chip remove controls have useful accessible names
- Attention items are understandable without color
- Loading uses appropriate `role="status"` / live-region behavior without excessive announcements
- Errors use `role="alert"` only where immediate announcement is appropriate
- Chart interaction does not create an unreasonable tab sequence
- Links and buttons remain distinguishable
- Light and dark contrast remains acceptable under custom accent colors
- 200% browser zoom remains usable
- Reduced-motion preference is respected

Do not regress the existing skip-link and mobile-dialog behavior.

---

# 11. Edge states to explicitly design and test

Do not test only the populated happy path.

Overview must look intentional for:

1. New account with no reward history
2. Account with zero rewards today but valid historical rewards
3. No payouts
4. No attention items
5. One attention item
6. Many attention items
7. Partial rewards read
8. Partial fleet/statistics read
9. Summary available while statistics still loading
10. Fleet statistics unavailable
11. Large reward values
12. Thousands of licenses
13. Missing uptime values
14. Zero uptime values
15. Bridge transit count = 0
16. Bridge transit count > 0
17. Demo fixture mode
18. Slow network
19. Refresh while valid data is already displayed
20. Refresh failure while prior data exists
21. Mobile width around 375px
22. Tablet width around 768px
23. 1280px
24. 1440px
25. Very wide desktop
26. Light mode
27. Dark mode
28. Custom accent color
29. Keyboard-only use
30. Reduced motion

---

# 12. Implementation order

Follow this order unless repository evidence requires a safer dependency sequence.

## Phase 1: Baseline and inventory

Before editing:

- Run the current app in fixture/demo mode.
- Capture screenshots of Overview at mobile, tablet, desktop, light, and dark.
- Record current Overview request count and major loading transitions.
- Map each visible element to its data source and page destination.
- Identify duplicated values and duplicated calls.

Do not make assumptions from component names alone.

## Phase 2: Information architecture removal

First remove/restructure:

- Signal ticker
- Recent payouts
- Operator shortcuts
- Standalone earning-license scan on Overview
- Repeated network metrics

Get the page hierarchy correct before polishing CSS.

## Phase 3: Primary KPI + Attention Center

Build the new command-center top section.

Ensure all partial and loading states are handled before proceeding.

## Phase 4: Compact trend + network health

Introduce the simplified Overview chart mode and complementary health summary.

## Phase 5: Context simplification

Make default workspace context less prominent while preserving cross-page behavior.

## Phase 6: Loading/freshness refinement

Improve first-load, refresh, partial failure, stale-data, and freshness behavior.

## Phase 7: Responsive/accessibility polish

Only after the hierarchy and states are correct, tune spacing, breakpoints, keyboard behavior, and visual details.

## Phase 8: Full regression and acceptance

Run automated verification plus manual browser acceptance.

---

# 13. Files likely involved

Inspect these first. This list is not permission to edit all of them.

- `src/components/overview-dashboard.tsx`
- `src/components/attention-center.tsx`
- `src/components/metric-strip.tsx`
- `src/components/earnings-trend.tsx`
- `src/components/operator-context-bar.tsx`
- `src/components/dashboard-shell.tsx`
- `src/App.tsx`
- `src/index.css`
- `src/lib/operator-context.ts`
- `src/lib/resource-state.ts`
- `src/lib/navigation.ts`
- relevant tests under `scripts/` and `server/`

Check current implementation before changing shared behavior because several of these components are reused by Rewards, Trends, Nodes, Insights, and Network Incentives.

---

# 14. Non-goals for PR #1

Do not expand scope into unrelated work just because the code is nearby.

Do **not** redesign:

- Insights as a whole
- Nodes
- Rewards
- Trends
- Licenses
- Messages
- Dispenser
- Tasks
- Settings
- Security
- Bridge
- Sidebar information architecture
- Authentication
- Billing
- Provider contracts
- Mutation permissions

Do not add:

- New backend write operations
- New provider endpoints
- Synthetic analytics
- AI-generated insights
- New persistent tracking solely for this redesign
- New design frameworks
- New charting dependencies unless there is a very strong measured reason

Shared-component changes are acceptable only when required for Overview and must avoid degrading other pages.

---

# 15. Acceptance criteria

PR #1 is done only when all of the following are true.

## Product

- Overview can be understood in roughly five seconds by an operator familiar with NodeHub.
- The page clearly answers current fleet state and what needs attention.
- No hero-level metric is repeated without a distinct reason.
- Overview is materially shorter than before.
- Generic shortcut/navigation cards are gone.
- Detailed payout history is gone from Overview.
- Full earning-license scan UI is gone from Overview.
- Data caveats remain truthful but no longer dominate the experience.

## Interaction

- Default workspace context does not consume unnecessary vertical space.
- Active non-default context remains obvious and removable.
- Every attention item has a clear next step.
- Refresh does not unnecessarily blank already-valid content.
- Partial failures preserve usable sections.

## Chart

- Overview has a simplified chart mode.
- Advanced chart controls are removed from the Overview presentation.
- Missing values remain missing.
- Keyboard interaction is improved or at minimum no worse than current behavior.

## Responsive

- No page-level horizontal overflow at 375px, 768px, 1280px, 1440px, and wide desktop.
- KPI layout remains readable at every breakpoint.
- Attention actions do not overflow or become ambiguous on mobile.
- Chart labels and tooltips remain usable on small screens.

## Accessibility

- Keyboard-only flow is coherent.
- Focus indicators remain visible.
- Screen-reader state semantics are sensible.
- Reduced motion works.
- Custom accents do not break contrast for core controls.

## Performance

- Initial Overview does not make more provider/account reads than before without documented justification.
- No full-fleet scan is automatically added to initial Overview load.
- Removed heavy modules do not remain unnecessarily on the initial path when they can stay lazy.

## Regression

- Existing deep links continue working.
- Operator context remains synchronized across pages.
- Demo mode works.
- Light/dark themes work.
- Account partial/error states remain fail-safe.
- No provider write capability changes.

---

# 16. Verification required before opening the PR

Run the repository's full verification path:

```bash
npm run verify
```

Also perform browser acceptance in fixture/demo mode and, when available/safe, the existing read-only live acceptance path.

Document in the PR description:

- Before/after screenshots
- Which Overview modules were removed
- Which shared components changed
- Request-count/performance observations
- Accessibility checks performed
- Edge states manually tested
- Any behavior intentionally deferred

If a shared behavior changed, explicitly list every other page that uses that shared component and confirm it was smoke-tested.

---

# 17. PR description structure

Use a PR title similar to:

> Redesign Overview as the operator command center

Suggested PR body:

## What changed
- ...

## Why
- ...

## Removed
- ...

## Shared-system changes
- ...

## Loading and error behavior
- ...

## Accessibility
- ...

## Performance
- ...

## Screenshots
- Desktop light
- Desktop dark
- Mobile light
- Partial/error state

## Verification
- `npm run verify`
- Browser widths tested
- Keyboard-only pass
- Demo fixture pass

## Deferred to follow-on PRs
- ...

---

# Follow-on roadmap

These recommendations are accepted as the intended direction after PR #1. Do not lose them simply because they are outside this first diff.

## PR #2: Insights becomes an actual analysis workspace

Goal:

> Answer: What changed, why did it change, and where should I investigate?

Planned changes:

- Remove duplicated Overview-style KPI/dashboard content.
- Organize around Earnings, Fleet Health, and Exceptions/Opportunities.
- Use a single page-level time control.
- Make period-over-period change prominent.
- Combine reward trend with earning-license participation where meaningful.
- Add uptime/reward relationship analysis using only verified data.
- Replace page-scoped pseudo-rankings with complete-scan-backed analysis.
- Use latest successful full-fleet scan with visible freshness.
- Add a clear Refresh Scan flow rather than silently scanning.
- Move Signal Coverage and Attribution Boundary into a compact "About this data" / data-quality disclosure.
- Keep analytical caveats correct without making them the page's main content.
- Remove generic Insight Actions if contextual drilldowns can replace them.

## PR #3: Shared loading, stale-data, and resource-state polish

If PR #1 cannot safely complete the full resource-state improvement without growing too large, finish it here.

Planned changes:

- Last-successful-data retention during revalidation across workspaces.
- Section-level partial failures.
- Shared skeleton patterns.
- Truthful freshness semantics.
- Better refresh feedback.
- Consistent empty states.
- Remove page flashes caused by unnecessary resource resets.

## PR #4: Chart and analytics interaction cleanup

Planned changes:

- Separate "summary chart" and "analysis chart" modes cleanly.
- Reduce control density.
- Improve chart keyboard interaction and screen-reader fallback.
- Standardize legends, tooltips, range selection, and raw-data disclosure.
- Review whether Bar/Line/Area switching adds enough value to keep.
- Review whether Daily/Cumulative should be page-level analysis modes rather than chart-level controls.

## PR #5: Nodes and Trends workflow refinement

Planned changes:

- Make fleet search, filtering, complete-scan behavior, and per-license drilldown feel like one coherent workflow.
- Reduce distinction between "current returned page" and "whole fleet" in the UX by making coverage state obvious before actions are offered.
- Improve large-fleet loading and scan-progress affordances.
- Preserve strict ownership and completeness guarantees.

## PR #6+: Page-by-page product-quality pass

Proceed through:

1. Licenses
2. Messages
3. Tasks
4. Dispenser
5. Rewards
6. Network Incentives
7. Bridge
8. Security
9. Settings

For each page, repeat the same standard:

- Define the page's one job.
- Remove duplicate information.
- Reduce unnecessary clicks.
- Audit empty/loading/error/stale states.
- Audit accessibility.
- Audit responsive behavior.
- Audit performance.
- Audit copy and terminology.
- Add delight only where it improves clarity or confidence.
- Stop when remaining changes are preference rather than meaningful improvement.

---

# Agent operating principles

1. **Inspect before editing.** Do not implement this file mechanically if repository behavior has changed since it was written.
2. **Preserve correctness boundaries.** Never simplify the UI by implying data is more complete than it is.
3. **Do not invent missing values.** Unavailable stays unavailable.
4. **Prefer deletion.** If two components answer the same question, keep the stronger one.
5. **Keep actions contextual.** Navigation should appear where the reason to navigate is visible.
6. **Do not make Overview analytical.** Save deep controls and explanations for Insights/Trends.
7. **Do not make the initial load more expensive.** A prettier home page that waits longer is a regression.
8. **Design every state.** Empty, partial, loading, stale, failed, and huge-data states are product states, not edge-case cleanup.
9. **Treat accessibility as interaction design.** Do not bolt it on afterward.
10. **Keep iterating inside the PR until further changes are mostly subjective.** The standard is not "matches the spec." The standard is that the resulting Overview feels obvious, calm, and complete.

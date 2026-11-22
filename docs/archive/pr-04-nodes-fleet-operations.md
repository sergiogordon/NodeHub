# PR #4 Agent Plan: Nodes Fleet Operations

## Objective

Turn **Nodes** into the primary fleet operations workspace for answering:

1. Which licenses need review?
2. Which licenses are performing well or poorly?
3. How do I find a specific license quickly?
4. What should I inspect next at the license level?

PR #4 should absorb the operational fleet responsibilities that PR #2 removes from Insights and PR #3 removes from Trends.

Guiding rule:

> Nodes is for operating the fleet, not explaining the whole business.

---

## Prerequisites and coordination

Prefer implementation after PR #1 through PR #3 are merged. If work begins earlier, preserve their intended boundaries:

- Overview = current status and attention
- Insights = interpretation and curated findings
- Rewards = balances / allocations / withdrawals
- Trends = historical exploration
- Nodes = fleet operations

Coordinate any shared changes to operator context, resource state, KPI primitives, or charts.

---

# Current problems to solve

The current Nodes surface has useful search/filter/sort behavior, but it still behaves largely like a returned performance table with controls layered on top.

Problems to address:

- default data can be page-scoped while the page visually feels fleet-wide
- search behavior and loaded-page behavior are conceptually different
- filtering/sorting needs clearer coverage semantics
- exception review is not prominent enough
- complete-scan results should become the authoritative whole-fleet mode
- opening a license should feel like a direct operational drilldown, not a separate unrelated experience
- operator context should help rather than create extra chrome

---

# Product model

Nodes should support two clearly distinct coverage modes.

## Current snapshot mode

Fast, provider-returned current performance data.

Use for:

- quick status
- recent reward / uptime reads
- immediate search results
- paged provider records when complete data is not available

Never imply this is the whole fleet unless coverage proves it.

## Complete fleet mode

A successful ownership-checked complete scan.

Use for:

- whole-fleet counts
- authoritative sorting/ranking
- exception review
- fleet-wide filters
- complete-scan exports
- curated operational groups

Show scan freshness clearly.

---

# Scope

## 1. Build a fleet operations header

Use a concise summary row focused on action, not generic metrics.

Recommended values when supported:

- Licenses in current/complete scope
- Earning licenses
- Flagged licenses
- Zero / very low uptime licenses
- 7D rewards only if it provides necessary orientation

Do not repeat Overview’s top-level summary just to fill space.

If complete scan data is not present, labels must make current coverage clear.

## 2. Make exceptions the fastest path

Add an operational exception/filter strip near the top.

Useful one-click views:

- Needs review
- Flagged
- 0% uptime
- High uptime + zero/low rewards, when complete scan data supports it
- Earning
- Bound
- Leased
- Unassigned / available where meaningful

Do not create filters from inferred states the source does not support.

Each filter should expose a count only when its scope is trustworthy.

## 3. Establish one strong fleet table

The table is the core of Nodes.

Recommended columns:

- License / alias
- Status
- Uptime
- Reward window
- Pending rewards when available
- Lease/bound state only if not already encoded clearly in status
- Last relevant activity/check-in when trustworthy
- Action / inspect

Avoid showing every available field at once.

Use progressive disclosure for secondary metadata such as node ID, device name, split, lease dates, attestation, or source detail.

## 4. Improve search

Search should feel instant and predictable.

Requirements:

- Search alias, license ID, and node/device identifiers when indexed.
- Debounce only if needed. Do not delay local complete-scan filtering unnecessarily.
- When complete scan data is present, search locally across it.
- When only current provider page data is present, use the existing account-wide directory search for explicit queries.
- Make coverage/build progress visible without blocking unrelated rows.
- Escape clears search.
- Enter may open only when the result is truly unique.
- Preserve focused license/context in the URL where appropriate.

## 5. Make sorting trustworthy

Whole-fleet labels such as “highest rewards” or “lowest uptime” require complete coverage.

If coverage is page-scoped:

- label sort as applying to loaded/current results
- do not call the first result “top fleet”

If complete scan data exists:

- allow true whole-fleet sorting
- expose scan time
- keep prior complete scan visible while refreshing

Recommended sorts:

- Highest 7D rewards
- Lowest uptime
- Highest uptime
- Highest 24H rewards
- Alias / ID

Avoid adding sorts that do not change operator decisions.

## 6. Integrate complete scan as a mode, not a giant card

The existing full-scan capability should feel native to Nodes.

Preferred UX:

- “Analyze full fleet” / “Refresh full fleet” action in the page header or coverage control
- clear status while scanning
- prior complete result remains visible while refresh runs
- failed/partial refresh does not replace prior complete data
- coverage pill: `Current page`, `Search index`, or `Full fleet · observed …`

Do not auto-run expensive complete scans on page load.

## 7. Make license drilldown seamless

Clicking a row should open the license’s operational detail without losing fleet context.

Preferred behavior:

- side panel, in-place detail region, or focused detail route that preserves filters/search/window in URL context
- clear Back to fleet behavior
- show license identity first
- current status, uptime, reward windows, pending rewards
- concise lease/device/attestation metadata
- historical reward + uptime drilldown link or embedded compact view
- messaging shortcut only when eligible
- management actions only where existing verified contracts permit them

Do not bury core health under long metadata lists.

## 8. Create useful multi-select only if an action exists

Do not add bulk selection just because a table can support it.

If selection remains or is introduced, it must have a real read-only or verified action such as:

- export selected
- compare selected
- prepare distribution selection through an existing safe handoff

Do not imply bulk provider writes.

## 9. Export semantics

Provide export when scope is clear.

- Current page export: label it as such.
- Search-result export: export only loaded/indexed results unless full result export is implemented.
- Full fleet export: allowed only after complete scan coverage.

Include coverage/fetched time in file naming or metadata when practical.

---

# Loading, stale, partial, error behavior

Nodes must remain useful under mixed source states.

Examples:

- directory search builds while current rows remain visible
- complete scan refreshes while prior complete scan remains usable
- performance overlay fails while static license identity remains available elsewhere
- pending rewards fail without hiding uptime/rewards
- one page fails without turning the fleet into “0 licenses”

Never present an outage as an empty fleet.

---

# Accessibility

Verify:

- search/filter/sort controls have concise labels
- filter chips expose pressed state
- rows are operable without requiring mouse-only hover targets
- table or grid semantics remain valid
- selected/focused rows are announced appropriately
- detail opening moves focus intentionally and return restores it
- status is not color-only
- horizontal overflow stays contained on smaller screens
- 200% zoom is usable
- mobile filters can be reached and dismissed without focus traps

---

# Performance

- Prefer local filtering/sorting once complete data exists.
- Avoid repeated account-wide directory builds.
- Do not render thousands of expensive row subtrees if virtualization/windowing is justified.
- If virtualization is introduced, preserve keyboard/screen-reader usability and test it carefully.
- Memoize row rendering where useful.
- Do not load per-license history for every row.
- Fetch detail/history only on selection.
- Avoid duplicate full scans from Insights and Nodes by sharing successful scan state/resource where PR #2 provides it.

Measure:

- search latency
- filter/sort latency on large fixture fleet
- time to first useful rows
- full-scan refresh behavior
- selected-license open time

---

# Edge states to test

1. 0 licenses
2. 1 license
3. thousands of licenses
4. no complete scan yet
5. fresh complete scan
6. stale complete scan
7. complete scan refreshing
8. complete scan fails with previous result available
9. complete scan partial with previous result available
10. page-scoped current performance only
11. search index building
12. search no matches
13. one unique match
14. many matches
15. flagged licenses
16. 0% uptime
17. missing uptime
18. high uptime + zero rewards
19. pending rewards unavailable
20. long aliases / no aliases
21. focused license removed or no longer found
22. filter + search + sort combination
23. export with current-page scope
24. export with full-fleet scope
25. mobile/tablet/desktop/wide
26. light/dark/custom accent
27. keyboard-only
28. reduced motion

---

# Implementation order

## Phase 1: coverage model

Make current-page/search/full-scan scope explicit in data and UI.

## Phase 2: exception-first filters

Establish the operator’s fastest paths before changing table cosmetics.

## Phase 3: table simplification

Reduce columns and strengthen row hierarchy.

## Phase 4: search/sort performance

Make account-wide lookup and complete-scan local operations predictable.

## Phase 5: license drilldown

Preserve context and focus through detail inspection.

## Phase 6: complete-scan integration

Move scan workflow from “analytics card” to native fleet mode.

## Phase 7: responsive/accessibility/performance pass

Test large-fleet behavior before polishing final spacing.

---

# Likely files

Inspect first:

- `src/App.tsx`
- `src/components/fleet-performance-scan.tsx`
- `src/components/performance-highlights.tsx`
- `src/components/license-history.tsx`
- `src/components/license-detail.tsx`
- `src/components/data-table.tsx`
- `src/components/operator-context-bar.tsx`
- `src/lib/license-directory-search.ts`
- `src/lib/operator-context.ts`
- `src/lib/bff-client.ts`
- `src/index.css`

---

# Non-goals

PR #4 does not:

- redesign Rewards or Trends
- redesign the Licenses catalog
- enable unverified bulk mutations
- automatically scan the full fleet on page load
- invent health scoring without evidence
- infer offline/failed state from missing data
- redesign the global shell

---

# Acceptance criteria

PR #4 is complete when:

- Nodes is unmistakably the fleet operations surface.
- Operators can find a license quickly.
- Whole-fleet claims require complete coverage.
- Exception filters provide faster paths to problem licenses.
- Complete-scan freshness and refresh semantics are clear.
- Opening/closing license detail preserves operator context.
- Large fleets remain responsive.
- Empty/error states never masquerade as zero fleet.
- Keyboard/mobile/200% zoom acceptance passes.
- `npm run verify` passes.

---

# Handoff to PR #5

PR #5 owns the **Licenses catalog and distribution workflow**. Nodes should link to inventory/distribution when the operator needs ownership, grouping, aliases, lease metadata, or preparing licenses for distribution. Do not duplicate the full inventory-management experience here.
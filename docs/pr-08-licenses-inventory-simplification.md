# PR #8 Agent Plan: Licenses Inventory Simplification

## Objective

Turn the **Licenses** page into a fast, calm inventory workspace where an operator can:

1. Find any license immediately.
2. Understand its current operational state in seconds.
3. Focus one license without confusing that with bulk selection.
4. Select multiple licenses only when a bulk workflow is intended.
5. Take the next valid action without reading implementation caveats or guessing why controls are disabled.

This PR is primarily an information-architecture and interaction cleanup. Do not add major new provider capabilities. Remove confusing surface area first.

The guiding rule:

> Make the common path obvious, and move specialist controls out of the way until they are needed.

---

## Prerequisites

Assume the implemented Overview and Insights work is the current product standard.

Reuse their grammar for:

- KPI summaries
- section headers
- loading and refresh states
- data freshness
- compact disclosures
- contextual drilldowns
- responsive spacing
- accessibility states

Do not create a separate visual language for Licenses.

---

# Product job

The Licenses page should answer:

- What licenses do I own?
- Which are available, leased, flagged, or otherwise worth attention?
- Which license am I looking at right now?
- Which licenses have I intentionally selected for a bulk workflow?
- What valid action can I take next?

The page should **not** feel like an API inspection console or a settings dump.

---

# Current problems to solve

The current Licenses page exposes too many controls simultaneously:

- Four summary metrics
- Eight visible status chips
- Search
- Sort dropdown
- Reward-window selector
- UNO / ULO reward view
- Group summary and group action
- Seven advanced filters
- Permanent bulk-action bar
- Wide eight-column table
- Quick Inspector
- Separate Groups panel
- Multiple action dialogs
- Data-freshness explanation
- Horizontal-scroll explanation
- Disabled or future-facing controls

The page is capable, but the operator must understand too much of the implementation before the workflow feels simple.

---

# Scope

## 1. Remove dead, unavailable, or misleading controls

Before redesigning layout, delete or relocate UI that does not currently help the operator complete a valid action.

### Remove unsupported reward-window pseudo-tabs

The current table displays 14D and 90D as unavailable notes between real controls.

Remove those pseudo-tabs entirely.

Visible reward windows on Licenses should be:

- 1D
- 7D
- 30D
- All

Do not teach the operator about windows that the provider does not return.

### Remove the permanent “Create leases unavailable” note

Do not keep a disabled/future capability in the primary action bar.

If a user reaches a workflow where a provider limitation matters, explain it there.

### Remove Lease Evaluation from the primary inventory UI until it is real

The current Evaluate affordance can only produce an unavailable result because the provider route/privacy contract has not been accepted.

For this PR:

- Remove the per-row Evaluate icon.
- Remove Evaluate from the selection/action bar.
- Remove Evaluation as a primary Quick Inspector action.
- Keep the internal evaluation types/plumbing only if needed by other code or tests.
- Do not delete future-capability code blindly if it is referenced elsewhere.

A future PR can reintroduce the affordance when it produces a meaningful result.

### Move Groups out of the primary inventory workflow

Current row-level membership is not returned and add/remove/create actions are unavailable.

For this PR:

- Remove the permanent Groups panel from the main Licenses page.
- Remove the always-visible group summary from the filter/control rail.
- Preserve provider group data and any reusable code.
- If group browsing still has value, move it behind a small secondary disclosure or overflow action.
- Do not imply assignments can be changed.

---

# 2. Rebuild the top summary

Use one concise four-metric summary.

Preferred metrics:

1. **Total licenses**
2. **Available for License Pass**
3. **Leased**
4. **Needs review**

### Needs review

Only include conditions the current data can support safely.

Preferred inputs:

- Flagged licenses
- Another explicitly defined exception only if it is already verified and account-wide

Do not combine unrelated states into a vague health score.

### Requirements

- Do not repeat Unassigned as a top-level metric if Available already communicates the primary workflow.
- Missing values remain unavailable rather than zero.
- Keep labels short.
- Match Overview/Insights MetricStrip spacing and typography.
- Do not put freshness prose inside every metric. Use one quiet freshness treatment later.

---

# 3. Replace the current multi-row control rail with one command bar

The default inventory controls should fit into one clear primary row plus compact filter chips.

## Primary controls

Keep visible:

- Search
- Filters button
- Refresh inventory
- Export

Search is the dominant control.

Search should cover the full loaded inventory and match:

- Alias
- License ID
- Node/device identifier where already supported
- Flag reason only if current behavior already supports it and doing so remains useful

## Fast filters

Keep only these visible by default:

- All
- Available
- Leased
- Flagged

Counts should remain account-wide when the complete snapshot is ready.

## Advanced filters

Move the rest behind Filters:

- Reporting
- Unassigned
- Bound
- In transit
- Pending rewards
- Unlock scheduled
- Newly leased
- Online
- Attested
- Mask IDs preference if it must stay here

Applied filters should reappear as removable chips near the command bar.

The operator should always be able to see **why the result set is narrowed** without reopening the filter panel.

## Sort

Remove the standalone Sort select from the primary command bar.

Preferred behavior:

- Sort meaningful columns from their table headers.
- Default sort should remain stable and predictable, preferably alias/name unless product evidence supports another choice.
- Indicate active sort and direction accessibly.

If table-header sorting would create unacceptable complexity in this PR, use a compact overflow control instead. Do not keep a large equal-weight Sort field beside Search.

---

# 4. Reposition reward controls

Reward window and reward-share view are useful, but they currently compete with inventory filters.

Move them closer to the Rewards column/table context.

### Reward window

Visible options:

- 1D
- 7D
- 30D
- All

### Reward view

- UNO
- ULO estimate, only when distribution data exists

ULO must continue to be clearly marked as estimated from the returned split.

Do not allow the reward control to read like it changes all page data when it only changes the displayed reward column.

---

# 5. Separate focused license from bulk selection

This is a core interaction change.

## Focused license

A focused license is the one the operator is inspecting.

Set focus by:

- Clicking the license identity or row
- Keyboard activation on the row/identity

Focus should:

- Highlight the row
- Populate the Quick Inspector on wide layouts
- Preserve focused license context where the existing operator-context system safely supports it

## Selected licenses

Checkboxes mean only:

> Include this license in a bulk workflow.

Checkbox selection must no longer determine which license appears in the inspector.

Multiple selected rows should not disable unrelated single-license actions because single-license actions no longer live in the bulk bar.

### Bulk toolbar behavior

The bulk toolbar should not be permanently visible.

Show it only when `selectedIds.size > 0`.

Keep only actions that make sense across multiple selected licenses.

For this PR:

- **Prepare in License Pass** as primary
- **Export selected** if technically straightforward and consistent with CSV semantics
- **Clear selection**

Do not put alias, lease management, messaging, or other one-license actions in the bulk toolbar.

### Select all

The header checkbox should mean select all rows matching the current local filters, consistent with current behavior.

Make that scope clear in the accessible label.

---

# 6. Simplify the inventory table

The current table separates several concepts that can be combined for faster scanning.

Target desktop columns:

1. Select
2. **License**
3. **Lease / assignment**
4. **Health**
5. **Rewards**
6. **Lease end**
7. Open

Exact labels may vary, but do not exceed this density without strong evidence.

## License

Show:

- Alias or “Unnamed license”
- Masked/full ID according to preference
- Flagged indicator near identity when applicable

Avoid making “Earning” a lifecycle stage when the Rewards column already communicates reward activity.

## Lease / assignment

Combine:

- Leased / unleased
- Assigned / unassigned / not reported

Use one compact primary/secondary pattern.

## Health

Combine:

- 7D uptime
- Last successful validation/check-in in relative form
- Flag indication if not already shown beside identity

Avoid a separate “Reporting” status when the health column already says whether the device has recent returned activity.

## Rewards

Show the selected reward window and UNO/ULO view.

Use one primary value and one small context label.

## Lease end

Keep the date, but make urgency visible only when useful.

Examples:

- Ends in 3 days
- Ends Sep 30

Do not add another color system unless expiration proximity truly requires attention.

---

# 7. Improve table navigation and affordances

### Sticky header

Keep column labels visible while scrolling long inventories.

### Sticky identity column on desktop horizontal overflow

If horizontal scrolling still exists on intermediate widths, keep the License identity column anchored.

### Remove the scroll-instruction paragraph

The product should not need a paragraph explaining how to move across the table.

Use layout, edge shadows/fades, sticky columns, and responsive behavior instead.

### Row hover/focus

Make it visually obvious that a row can be focused/opened without making the entire row behave like a conflicting giant button.

Checkbox clicks must not also focus/open unexpectedly.

### Empty states

Differentiate:

- No licenses in account
- No matches for search
- No matches for filters
- Snapshot unavailable
- Snapshot building

Each state should offer the correct next action, not generic prose.

---

# 8. Rework Quick Inspector behavior

Keep Quick Inspector as a fast desktop affordance, but do not reserve a large empty panel when nothing is focused.

## Wide desktop

When no license is focused:

- Let the inventory use the available width.
- Do not show a large empty inspector card.

When a row is focused:

- Reveal a sticky side inspector.
- Keep the table width usable.
- Make the transition subtle and reduced-motion safe.

## Inspector content

Keep only decision-making facts:

- License identity/state
- 7D uptime
- Selected reward window value or a consistent 7D reward value
- Pending rewards if already loaded
- Lease end
- UNO / ULO split when returned
- Last validation

Primary action:

- **Open license workspace**

Secondary actions only when valid:

- Set alias
- Review lease
- Message ULO when actively leased

Remove duplicate cross-links that do not add value. Rewards/Trends drilldowns can live in the full license workspace.

## Tablet/mobile

Do not force a two-pane layout.

Preferred behavior:

- Tapping identity opens the full license workspace.
- Checkboxes remain available for bulk selection.

---

# 9. Collapse implementation caveats into Data quality / freshness

Remove the current combination of:

- table-meta freshness sentence
- separate freshness panel
- horizontal-scroll instructions
- long advanced-filter explanation
- repeated live/snapshot warnings

Replace with one quiet freshness row such as:

> Inventory snapshot 2h ago · Live performance 4m ago

Add a compact **Data quality** disclosure that can explain:

- Static cached inventory vs live overlay
- Snapshot age
- Which fields may be stale
- ULO reward estimate semantics
- Missing values are not zero
- Pending/unlock coverage when applicable

Do not expose internal endpoint/source names in primary UI.

---

# 10. Loading and refresh states

Use the product behavior established by Overview/Insights.

### Initial snapshot build

- Show page-shaped stable loading treatment.
- Keep search/control layout stable where possible.
- Show index progress only when meaningful.

### Rebuild with prior snapshot

- Keep previous complete inventory visible.
- Show a subtle rebuilding state.
- Do not disable browsing/searching the old snapshot unless correctness requires it.

### Live overlay loading

- Keep snapshot values visible.
- Clearly but quietly indicate live performance is refreshing.

### Live overlay unavailable

- Keep inventory usable.
- Do not make every row look broken.
- Explain the degraded state once, not in every row.

---

# 11. Accessibility requirements

Verify intentionally:

- Search has a persistent accessible label.
- Filter drawer/panel is keyboard usable.
- Applied filter chips have descriptive remove labels.
- Sortable table headers expose `aria-sort`.
- Focused row and selected rows are distinct semantically and visually.
- Checkbox selection does not unexpectedly move focus/open detail.
- Quick Inspector is reachable in a logical tab order.
- No disabled future controls remain in the primary path.
- Sticky/frozen columns do not break screen-reader table semantics.
- Table retains meaningful `aria-rowcount` / `aria-colcount` behavior.
- 200% zoom remains usable.
- Mobile rows do not require horizontal scrolling for core facts.
- Reduced motion is respected.
- Custom accent colors retain contrast.

---

# 12. Edge states to test

Test at minimum:

1. 0 licenses
2. 1 license
3. 20 licenses
4. 5,000 licenses before the virtualization PR lands
5. Snapshot building with no prior data
6. Snapshot rebuilding with prior complete data
7. Snapshot partial metadata
8. Snapshot refresh failure with prior data
9. Live performance loading
10. Live performance unavailable
11. No distribution splits returned
12. ULO estimate available
13. No pending rewards data
14. Pending rewards available
15. Search with no matches
16. Filter with no matches
17. Several active filters
18. Long alias
19. No alias
20. Long identifiers
21. IDs masked
22. Flagged license
23. Leased + assigned
24. Leased + unassigned
25. Unleased + unassigned
26. In-transit license
27. Missing uptime
28. Missing lease end
29. One focused row, no selected rows
30. Multiple selected rows, different focused row
31. License Pass handoff selection restored
32. 375px mobile
33. 768px tablet
34. 1280px desktop
35. 1440px desktop
36. wide desktop
37. light mode
38. dark mode
39. keyboard-only
40. reduced motion

---

# 13. Implementation order

## Phase 1: Baseline

Before editing:

- Run fixture/demo mode.
- Capture current Licenses screenshots at mobile/tablet/desktop/light/dark.
- Record visible controls and their exact jobs.
- Record time to first usable inventory and first live overlay.
- Record current DOM row count for a large fixture.

## Phase 2: Remove dead/future UI

Remove:

- 14D/90D pseudo-tabs
- permanent Create leases unavailable note
- Evaluate affordances that cannot produce a useful result
- permanent Groups panel/rail placement
- scroll instruction paragraph

Do this before adding new structure.

## Phase 3: Summary + command bar

Implement the new top metrics, search, fast filters, advanced filter treatment, and reward controls.

## Phase 4: Focus vs selection

Separate focused license state from checkbox selection and conditionally render the bulk toolbar.

## Phase 5: Table redesign

Reduce columns, implement sortable headers where safe, sticky header/identity behavior, and better empty states.

## Phase 6: Quick Inspector

Make it conditional, sticky on wide desktop, and focused on valid actions only.

## Phase 7: Freshness/data-quality cleanup

Collapse caveat copy and align loading/refresh/error states with Overview/Insights.

## Phase 8: Responsive/accessibility acceptance

Complete keyboard, mobile, zoom, reduced-motion, and theme checks.

---

# 14. Files likely involved

Inspect first:

- `src/components/license-inventory.tsx`
- `src/components/license-inspector.tsx`
- `src/components/metric-strip.tsx`
- `src/components/ui/*`
- `src/index.css`
- `src/lib/operator-context.ts`
- `src/lib/license-display.ts`
- `src/lib/license-pass.ts`
- `src/App.tsx`
- tests covering inventory/filter/selection behavior

Do not edit shared primitives unnecessarily.

---

# 15. Non-goals

Do not include in PR #8:

- Full inventory virtualization/windowing
- Fleet-scan resource unification
- Pending-reward lazy-load architecture
- Full License Detail redesign
- License Pass redesign
- New provider mutation support
- New group mutation support
- New lease-creation flow
- New Lease Evaluation provider calls

Those belong in subsequent PRs.

---

# 16. Acceptance criteria

PR #8 is complete when:

- The default page has materially fewer visible controls.
- Unsupported/future-facing controls no longer clutter the primary path.
- Search is visually dominant.
- Only All / Available / Leased / Flagged are visible as default fast filters.
- Advanced filters remain available without dominating the page.
- Focused license and checkbox selection are distinct states.
- Bulk actions appear only when licenses are selected.
- The table carries fewer, more meaningful columns.
- Quick Inspector appears only when useful.
- Mobile does not depend on the desktop table experience for basic license inspection.
- Freshness and provider caveats are consolidated.
- No verified data boundary is weakened.
- Existing License Pass handoff continues to work.
- Automated tests and repository verification pass.

---

## Handoff to PR #9

PR #8 makes Licenses easier to understand.

PR #9 should then make it **fast at fleet scale** by addressing virtualization, resource reuse, deferred secondary reads, and large-account performance.
# PR #9 Agent Plan: Licenses Performance + Scale

## Objective

Make the Licenses page feel instant and stable for large fleets without weakening any provider, ownership, completeness, or freshness guarantees.

PR #8 simplifies the interaction model. PR #9 should make that cleaner experience hold up for thousands of licenses.

The guiding rule:

> Large-account correctness is not complete until the page remains responsive while preserving the same account-wide semantics.

---

## Product targets

For an already-built inventory snapshot, the operator should be able to:

- Open Licenses without waiting for an unnecessary full-fleet scan.
- Search and filter thousands of licenses without visible input lag.
- Scroll a large result set without rendering thousands of DOM rows.
- Move between Licenses, Insights, Trends, and Nodes without rerunning equivalent expensive scans.
- See useful inventory immediately while secondary data loads later.

---

# Scope

## 1. Unify the complete fleet-performance resource

The app currently has a shared complete-fleet analysis resource used by analysis surfaces, while Licenses starts its own `getFleetPerformanceScan` resource path.

Refactor so Licenses consumes the same account-scoped complete scan state as Insights/Trends/Nodes when practical.

### Requirements

- One successful complete scan should be reusable across relevant routes.
- Route navigation must not silently restart a scan.
- One operator action must not trigger duplicate scans.
- Keep last successful complete scan visible while refreshing.
- Partial or failed scans must never replace a complete result as if complete.
- Preserve session/account scoping.
- Clear account-scoped scan state on sign-out/session change according to existing security rules.

### Licenses behavior

Do not require a fresh full scan before the inventory becomes usable.

Preferred sequence:

1. Render complete cached license inventory.
2. Join any existing complete fleet scan immediately.
3. If the scan is absent/stale, revalidate quietly or expose an explicit refresh according to product judgment.
4. Keep snapshot values until live overlay lands.

---

## 2. Avoid expensive work on first useful paint

Audit every read started when the Licenses route opens.

Separate data into:

### Primary

Needed for inventory usefulness:

- Complete cached license snapshot

### Secondary

Helpful but not required before browsing/searching:

- Fleet performance overlay
- Pending rewards
- Pending unlock timing
- Other metadata not visible in the default inventory row

Do not block search or browsing on secondary data.

---

## 3. Defer pending rewards / unlock reads

The current Licenses route can load pending-license reward data immediately.

Change the architecture so pending/unlock data is fetched only when it is likely to be useful.

Acceptable triggers include:

- Operator activates a Pending Rewards filter.
- Operator activates an Unlock Scheduled filter.
- Operator focuses/opens a license where the pending value is displayed.
- Browser idle/preload after the primary inventory becomes usable, if bounded and justified.

### Requirements

- Do not create inconsistent per-row behavior where some values silently remain blank forever.
- The UI must distinguish “not loaded yet” from “provider did not return it.”
- Multiple focus/filter actions should deduplicate the same account-scoped read.
- Cache/freshness semantics must remain explicit.

---

## 4. Virtualize/window the inventory

The inventory currently maps every matching license into the DOM.

For fleets with thousands of licenses, implement a tested windowing strategy.

### Requirements

- Search/filter/sort remain account-wide across the full in-memory dataset.
- Checkbox selection remains stable for rows outside the rendered window.
- Focused license remains stable if its row scrolls out of view.
- `aria-rowcount` reflects the full filtered result set.
- Row position semantics remain useful to assistive technology.
- Scrolling remains smooth.
- Variable-height rows should be avoided if they make virtualization unreliable.
- Sticky header and identity behavior from PR #8 must continue to work.
- Returning from detail should restore the prior scroll region when possible.

### Do not

- Paginate locally just to hide the performance issue unless UX evidence strongly favors pagination.
- Change account-wide filtering into current-window filtering.
- Drop rows from CSV export because they are outside the rendered window.

---

## 5. Make search/filter computation scale safely

The current implementation already uses `useDeferredValue`, which is useful.

Audit and improve:

- normalized search tokens
- repeated array creation
- reward sorting conversions
- status predicates
- pending lookups
- derived chip counts
- visible-row computation

### Requirements

- Keep derived maps/sets memoized with stable dependencies.
- Avoid O(n) recomputation for unrelated UI state where feasible.
- Do not overengineer a client-side indexing system unless profiling proves it is needed.
- Prefer simple deterministic helpers that can be tested outside React.

### Benchmark

Use representative fixture sizes:

- 100
- 1,000
- 5,000+

Measure:

- search keystroke responsiveness
- filter toggle response
- sort response
- selection response
- initial DOM node count
- scroll smoothness

---

## 6. Preserve inventory state across route transitions

A user who leaves Licenses for License Pass or a license detail should return to the same working context.

Preserve at least:

- Search query
- Fast filter
- Advanced filters
- Sort
- Reward window
- UNO/ULO view
- Focused license where appropriate
- Selected license IDs
- Scroll position/window anchor

### Boundaries

- Do not persist the license catalog itself to insecure browser storage.
- State may be kept in scoped app memory, URL-safe context, or another existing safe mechanism.
- Account/session changes must clear previous session state.
- Avoid bloating URLs with every transient UI detail if app-memory restoration is sufficient.

---

## 7. Improve refresh semantics

Differentiate:

- **Refresh inventory**: rebuild static/cached account catalog.
- **Refresh live performance**: update account-wide performance overlay.
- **Refresh pending data**: update secondary allocation metadata.

Do not make one generic refresh silently launch every expensive account-wide read.

The global shell refresh should remain consistent with the product-wide refresh contract established in prior PRs.

If a Licenses-specific refresh control exists, its scope must be explicit.

---

## 8. Loading and stale-state behavior

### Inventory snapshot available, performance stale

Render inventory immediately.

Mark performance overlay as stale/refreshing once, not in every row.

### Performance refresh fails

Keep prior valid performance data if present.

### Pending data not requested

Do not label it as provider-unavailable.

### Pending request fails

Keep inventory and performance fully usable.

### Inventory rebuild in progress

Keep prior complete snapshot visible.

---

# 9. Accessibility with virtualization

Virtualization must not reduce the page to a mouse-only surface.

Verify:

- Keyboard users can move through rendered rows predictably.
- Tab order does not become unstable when rows mount/unmount.
- Focused controls are not unmounted unexpectedly while they have focus.
- Screen readers receive full result counts.
- Selection state remains announced.
- Scroll-to-focused-row behavior does not create surprise page jumps.
- Virtualized table still communicates column labels and row relationships.

If the current ARIA table approach becomes incompatible with the virtualization implementation, choose a simpler semantically correct list/grid pattern rather than preserving incorrect ARIA.

---

# 10. Edge states

Test:

1. 0 licenses
2. 100 licenses
3. 1,000 licenses
4. 5,000+ licenses
5. Search returning first row
6. Search returning last row
7. Search returning thousands of rows
8. Rapid typing
9. Rapid filter changes
10. Repeated sort changes
11. Selected row outside render window
12. Focused row outside render window
13. Select-all filtered result across thousands of licenses
14. Export filtered rows with virtualized UI
15. Existing complete fleet scan
16. No fleet scan
17. Fleet scan refreshing
18. Fleet scan failed with old result
19. Pending data not loaded
20. Pending data loading
21. Pending data failed
22. Inventory snapshot refreshing
23. Navigate Licenses -> License Pass -> Licenses
24. Navigate Licenses -> detail -> Licenses
25. Sign out while scan pending
26. Switch account/wallet
27. Mobile/tablet/desktop
28. keyboard-only
29. reduced motion

---

# 11. Implementation order

## Phase 1: Instrumentation and benchmark

Measure current route load and large-fixture performance before changes.

Record:

- requests on route entry
- requests on global refresh
- duplicate fleet scan behavior
- DOM row count
- search/filter latency

## Phase 2: Shared fleet resource

Move Licenses to the shared complete fleet scan resource.

Verify no duplicate scans across route navigation.

## Phase 3: Secondary-read deferral

Make pending/unlock data lazy/deduplicated.

## Phase 4: Virtualization

Implement and test the windowed inventory.

## Phase 5: Derived computation tuning

Profile and optimize local filter/sort/search helpers only where measured.

## Phase 6: View-state restoration

Preserve working context across detail and License Pass transitions.

## Phase 7: Performance/accessibility acceptance

Run fixture benchmarks and manual keyboard checks.

---

# 12. Files likely involved

- `src/App.tsx`
- `src/components/license-inventory.tsx`
- `src/components/license-detail.tsx`
- `src/lib/fleet-scan-resource.ts`
- `src/lib/license-directory-search.ts`
- `src/lib/resource-state.ts`
- `src/lib/operator-context.ts`
- `src/lib/bff-client.ts`
- any new focused inventory-state helper/hook
- performance/acceptance tests

---

# 13. Non-goals

Do not include:

- Major License Detail visual redesign
- License Pass redesign
- New provider mutations
- New fleet analytics calculations
- New global state framework unless absolutely necessary
- Server-side search replacement for the already-loaded complete snapshot without strong evidence

---

# 14. Acceptance criteria

PR #9 is complete when:

- Opening Licenses does not require an unnecessary duplicate complete fleet scan.
- Existing complete scan data is reused across routes.
- Pending/unlock reads are secondary rather than blocking inventory usefulness.
- A 5,000-license fixture does not render 5,000 table rows at once.
- Search/filter/sort remain account-wide and responsive.
- Bulk selection works across virtualized rows.
- CSV export still uses the full filtered set.
- Route round-trips restore the operator’s working context.
- Session/account changes do not leak state.
- Refresh scopes are clear.
- Accessibility remains intact under virtualization.
- Repository verification passes.

---

## Handoff to PR #10

PR #9 makes Licenses fast.

PR #10 should then rebuild the **single-license detail workspace** so opening one license feels as intentional as the inventory.
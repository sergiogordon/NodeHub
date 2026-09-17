# PR #11 Agent Plan: Licenses Quality + Continuity Pass

## Objective

Finish the Licenses experience by removing the remaining rough edges across inventory, single-license detail, and the handoff to License Pass.

PR #8 simplifies inventory interaction. PR #9 makes it scale. PR #10 rebuilds the single-license workspace. PR #11 should use the finished flow end to end and keep iterating until meaningful friction is hard to find.

The guiding rule:

> The operator should never lose context, wonder what changed, or hit a state that looks accidental.

---

## Product walkthroughs this PR must cover

At minimum, repeatedly test these real workflows:

1. Open Licenses and find a license by alias.
2. Filter to Available, select several, hand them to License Pass, return.
3. Filter to Leased, focus one license, open detail, message ULO, return.
4. Filter to Flagged, inspect a problem license, move previous/next through filtered results, return.
5. Change reward window and UNO/ULO view, leave the page, return.
6. Rebuild inventory while browsing old data.
7. Lose live performance while inventory remains available.
8. Use the entire workflow on mobile and keyboard only.

---

# Scope

## 1. Preserve the full working context

After PR #9, verify state restoration is complete and consistent.

Returning to Licenses should preserve where safe:

- Search query
- Fast filter
- Advanced filters
- Applied-filter chips
- Sort
- Reward window
- UNO/ULO reward view
- Focused license
- Selected license IDs
- Inventory scroll/window anchor
- Mask IDs preference according to existing account-scoped behavior

### Route round-trips

Test:

- Licenses -> License Detail -> Licenses
- Licenses -> License Pass -> Licenses
- Licenses -> Messages/Rewards/Trends drilldown -> Licenses where applicable

### Account/session boundaries

State must reset when:

- User signs out
- Session expires
- Wallet/account identity changes
- Demo/live identity changes

No previous account’s focused/selected IDs may appear in the new account.

---

## 2. Make License Pass handoff feel intentional

Do not redesign License Pass itself in this PR, but polish the boundary between the two pages.

### From Licenses

When operator selects rows and chooses **Prepare in License Pass**:

- Selection transfers exactly once.
- Invalid/ineligible rows are not silently included.
- The user lands in License Pass with a clear prepared-selection state.

### Returning to Licenses

- The previous inventory context is restored.
- Selection reflects the current handoff state according to product intent.
- Removed License Pass items should not unexpectedly reappear as selected.
- Clear/changed handoff selection should be reflected consistently.

### If eligibility changed

If a previously selected license becomes leased/in-transit/otherwise ineligible:

- Do not fail silently.
- Explain that the license no longer qualifies for the current pass preparation.
- Keep unrelated selected licenses intact.

---

# 3. Audit terminology end to end

Use the same wording everywhere.

Audit at minimum:

- Available
- Available for License Pass
- Assigned / Unassigned
- Bound / Unbound
- Leased / Unleased
- Reporting
- Online / Offline
- Flagged
- Pending rewards
- Unlock scheduled
- Inventory snapshot
- Live performance
- UNO rewards
- ULO estimate

Do not use two labels for the same concept without a clear distinction.

If “Bound” and “Assigned” mean the same returned state in the product, choose the user-facing term and reserve raw provider terminology for Data quality/technical detail.

---

# 4. Audit action hierarchy and disabled states

Walk every action from inventory and detail.

For each action, decide:

- Is it valid now?
- Does it belong on this surface?
- Is it primary/secondary/overflow?
- Should it be hidden instead of disabled?
- If disabled, can the user understand why without hover-only text?

### Target

No primary screen should contain disabled future features whose only job is to advertise unfinished capability.

Expected unavailable actions should generally be hidden or shown in the relevant deep workflow with clear inline context.

---

# 5. Audit loading, refresh, stale, and failure states

Verify combinations, not only isolated errors.

### Inventory

- Initial build
- Rebuild with prior data
- Rebuild failure with prior data
- Partial auxiliary metadata

### Performance

- Fresh
- Refreshing
- Stale prior data
- Failed with prior data
- No data

### Pending rewards

- Not requested
- Loading
- Loaded
- Empty/zero
- Failed

### Detail

- History loading/failure
- Management loading/failure
- Messaging loading/failure
- Alias mutation success/failure

### Rule

A secondary failure should never take down a primary workflow that still has valid data.

---

# 6. Audit empty states

Every empty state must answer:

1. What happened?
2. Is this expected?
3. What can I do next?

Differentiate:

- No licenses in account
- No search matches
- No filter matches
- No flagged licenses
- No available licenses
- No leased licenses
- No pending rewards
- No history
- No messages
- No groups returned
- Provider read unavailable

Do not reuse generic “No records returned” language everywhere.

---

# 7. Responsive product pass

Use actual workflows, not screenshot-only checks.

## 375px mobile

Verify:

- Search and filters
- Applied chips
- compact license rows/cards
- selection
- bulk toolbar
- full detail
- tabs
- management dialog
- message tab
- License Pass handoff

No page-level horizontal overflow for core workflows.

## 768px tablet

Verify inspector/detail transition and filter layout.

## 1280 / 1440 / wide desktop

Verify:

- table density
- sticky inspector
- sticky columns/header
- useful whitespace
- no giant dead areas

---

# 8. Accessibility product pass

Perform manual keyboard-only workflows.

Verify:

- Search -> filters -> rows -> inspector order
- Focus vs checkbox selection remains clear
- Virtualized row focus remains stable
- Bulk toolbar announcement/appearance is understandable
- Dialog focus handling
- Detail tabs
- Previous/Next license controls
- Alias editing
- Messaging
- Errors and refresh announcements
- no hover-only required explanations

Also verify:

- 200% zoom
- reduced motion
- light/dark themes
- custom accent contrast
- long aliases/IDs at zoom

---

# 9. Performance regression pass

Compare to PR #9 benchmarks.

Ensure later UI work did not regress:

- initial useful paint
- search input latency
- filter latency
- sort latency
- row/window count
- route round-trip time
- duplicate requests
- scan reuse

Add regression tests/benchmarks where practical.

---

# 10. Interaction polish

Add small improvements only where they remove uncertainty.

Good candidates:

- Clear visible row-focus state
- “Copied” feedback on identifier copy
- concise selected-count feedback
- subtle stale/refresh indicator
- scroll restoration
- sticky bulk toolbar when selection is active and long table is scrolled
- keyboard focus restoration after closing detail/dialog

Avoid decorative animation or novelty.

---

# 11. Remove remaining unnecessary copy

Search the Licenses surface for explanatory paragraphs that describe implementation rather than operator intent.

Move technical details into Data quality or remove them if redundant.

The main page should not need to explain:

- why a provider route is unverified
- why a cached snapshot exists
- how a horizontal scroller works
- how windowing works
- internal source naming

Keep correctness disclosures where they affect interpretation.

---

# 12. Security and privacy regression

Because Licenses handles identifiers, messaging, lease actions, and cross-route state, verify:

- No full account catalog is persisted into unsafe browser storage.
- Mask preference does not alter underlying authorization.
- Copy controls require explicit action.
- Session change clears in-memory account state.
- License Pass handoff cannot target another account.
- Detail routes/context cannot substitute another account’s license ID.
- Existing provider mutation confirmation/readback protections remain unchanged.

---

# 13. Automated acceptance targets

Add or update tests for:

- focus vs selection separation
- bulk toolbar visibility
- selected IDs across virtualized rows
- view-state restoration
- account switch reset
- License Pass handoff round-trip
- ineligible handoff rows
- detail tab keyboard behavior
- previous/next filtered navigation
- data-quality state labels
- stale-data behavior
- empty-state distinctions

Do not rely only on snapshot tests.

---

# 14. Manual acceptance matrix

Run at minimum:

### Data sizes

- 0
- 1
- 20
- 1,000
- 5,000+

### Themes

- Light
- Dark
- Custom accent

### Widths

- 375
- 768
- 1280
- 1440
- wide desktop

### Input

- Mouse
- Keyboard only
- Touch/mobile

### Network/state

- Normal
- Slow
- Secondary read fails
- Snapshot refresh fails
- Performance refresh fails
- pending read fails

---

# 15. Implementation order

## Phase 1: End-to-end walkthrough inventory

Log every remaining friction point after PR #8-#10.

Classify each as:

- Remove
- Simplify
- Fix
- Defer

## Phase 2: Continuity/state fixes

Fix route round-trips, handoff, scroll, focus, and account reset.

## Phase 3: Terminology/action cleanup

Normalize labels and remove dead/disabled affordances.

## Phase 4: State matrix cleanup

Fix loading/error/empty/stale combinations.

## Phase 5: Responsive/accessibility

Work through the manual matrix.

## Phase 6: Performance/security regression

Confirm no regressions from final UX changes.

## Phase 7: Final product walkthrough

Keep iterating until no meaningful P0/P1 Licenses issues remain and remaining lower-priority items are documented intentionally.

---

# 16. Non-goals

Do not turn this into a new feature PR.

Do not add:

- New provider mutations
- New group management
- New lease creation
- New Lease Evaluation calls
- Full License Pass redesign
- New analytics
- Global shell redesign unrelated to Licenses

---

# 17. Acceptance criteria

PR #11 is complete when:

- Inventory -> detail -> inventory preserves context.
- Inventory -> License Pass -> inventory preserves context.
- Account/session changes clear prior context safely.
- Terminology is consistent.
- Invalid/future actions no longer clutter the product.
- Empty/error/loading/stale states are intentional and distinct.
- Mobile/tablet/desktop workflows are all usable.
- Keyboard-only workflows are complete.
- Performance benchmarks do not regress.
- Security/privacy boundaries remain intact.
- Remaining technical caveats are secondary rather than primary UI.
- The Licenses experience feels finished enough that meaningful improvements are difficult to identify.
- Repository verification passes.

---

## Next recommended PR

After PR #11, the natural next surface is **License Pass** itself. At that point, Licenses should hand off a polished, stable selection into a distribution workflow that can receive its own product-quality pass.
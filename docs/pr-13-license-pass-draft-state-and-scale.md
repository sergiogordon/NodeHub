# PR #13 Agent Plan: License Pass Draft State, Search, and Scale

## Objective

Make License Pass remain fast and predictable for very large accounts while preserving the exact selection and draft context as the operator moves between Licenses and License Pass.

PR #12 simplifies the workflow. PR #13 should make that workflow durable at scale.

The guiding rule:

> Large accounts should feel like small accounts.

Do not change provider eligibility rules in this PR unless a correctness bug is found.

---

# Current risks

License Pass can operate over the full cached inventory and can also fall back to directory search while the complete inventory is unavailable.

That is the right model, but the current implementation still has risks:

- Large result sets may render too many rows.
- Selection state is tracked across multiple sources: handoff, current rows, known rows, directory rows, and complete inventory.
- Prepared draft freshness is derived from several moving pieces.
- Handoff order, local selection changes, and return-to-Licenses behavior can drift if not tested together.
- Direct-open and handoff-open flows use the same component but have different trust requirements.

This PR should make those paths explicit and tested.

---

# Scope

## 1. Introduce one account-scoped License Pass session model

Create a small shared state model for License Pass workflow state.

It should hold only what the client needs for continuity, for example:

- account/session identity
- selected license IDs
- pass label
- selected delivery format
- prepared-draft metadata
- optional source route / handoff provenance

Do not persist raw license rows or provider responses in browser storage.

Do not allow selection state from one authenticated session to appear in another.

Use session/account scoping consistent with the existing Licenses handoff protections.

---

## 2. Preserve the round trip with Licenses

Expected behavior:

1. Operator filters Licenses.
2. Selects licenses.
3. Opens License Pass.
4. Removes or adds licenses.
5. Returns to Licenses.
6. Original Licenses query/filter/scroll state remains intact.
7. Modified selection remains reflected.
8. Reopening License Pass restores the in-progress pass.

Do not require the operator to rebuild the handoff from scratch.

A full sign-out/session change must clear the in-progress pass.

---

## 3. Formalize selected-license resolution

Create a single helper/resource path that resolves each selected ID into one of these states:

- Ready
- Ineligible
- Unverified
- Missing

The current logic already does most of this. Consolidate it so component code does not independently merge verdicts from handoff resolution, known rows, current rows, and complete inventory in several places.

Each selected ID should have:

- current license row when known
- eligibility verdict
- evidence freshness/source
- whether it is safe to prepare

Do not silently clear an ID just because a temporary read is incomplete.

---

## 4. Improve revalidation semantics

A prepared pass should have a clearly defined revalidation point.

Before preparing a draft:

- Recheck selected IDs against the freshest complete inventory state available.
- If live lease/bound/flagged data is available, use it.
- If the complete inventory is building, do not condemn handed-off IDs as missing.
- If selected IDs cannot be verified, block preparation and say which ones need review.

Do not trigger duplicate whole-fleet scans solely for License Pass.

Reuse the shared account-scoped fleet state introduced by the Licenses/Insights work.

---

## 5. Virtualize large pass-ready lists

If the complete inventory can contain thousands of rows, License Pass must not render every matching row at once.

Add row virtualization/windowing for the primary selection list.

Requirements:

- Search applies across the complete in-memory inventory.
- Filter applies across the complete inventory.
- Select-all-ready operates over the logical filtered set, not only rendered rows.
- Selected count remains correct.
- Removing a selected row works whether or not it is currently rendered.
- `aria-setsize` / `aria-posinset` or equivalent semantics remain meaningful where practical.
- Keyboard focus must not disappear when the virtual window changes.

Do not sacrifice accessibility to improve DOM size.

---

## 6. Make search behavior consistent across complete and fallback modes

When the complete inventory is ready:

- Search locally.
- No provider-directory request should be made.

When complete inventory is unavailable/building:

- Directory search may be used as fallback.
- Clearly label that results are search results, not the complete account.
- A selected result remains known after changing pages/query.

The operator should not need to understand which backend path answered the search.

Only expose the difference when it changes confidence or scope.

---

## 7. Add explicit selection operations

Support predictable selection controls:

- Select all ready in current filtered result set
- Clear selection
- Remove one selected license
- Optional `View selected only`

Do not make `Select ready` ambiguous about scope.

The label or helper text must make clear whether it means all ready licenses in the active filter or all ready licenses in the account.

Prefer account/filter semantics that remain usable with virtualization.

---

## 8. Make draft freshness a first-class state

Current draft staleness is calculated from label, format, selection, and provider terms.

Keep that correctness, but represent draft state explicitly:

- Not prepared
- Prepared
- Outdated
- Blocked by changed eligibility

A prepared pass should become outdated when:

- Label changes
- Format changes
- Selection changes
- Provider defaults change

It should become blocked when:

- A selected license becomes ineligible
- A selected license can no longer be verified

The UI should distinguish `outdated draft` from `selection is no longer safe`.

---

## 9. Avoid duplicate data work

Audit route entry and navigation.

License Pass should reuse:

- Complete inventory snapshot
- Shared fleet/live overlay when already available
- Account lease defaults

Do not start a new large read just because the operator navigated from Licenses to License Pass.

Measure:

- Requests when entering License Pass from Licenses
- Requests on direct open
- Requests when changing search
- Requests when changing delivery format
- Requests when preparing a draft

Changing label or delivery format should never trigger provider reads.

---

## 10. Performance targets

Test at minimum:

- 100 licenses
- 1,000 licenses
- 5,000 licenses
- 10,000 licenses if fixtures permit

Targets:

- Search typing remains responsive.
- Filter changes feel immediate after inventory is loaded.
- Selection count updates immediately.
- Route transition from Licenses feels instant when shared data is already loaded.
- DOM row count remains bounded.
- No repeated expensive scan is triggered by route switching.

Record before/after numbers where practical.

---

# Accessibility

Verify virtualization and session-state changes carefully:

- Checkbox focus remains stable.
- Screen readers receive useful list position/count information.
- Search status is announced without excessive chatter.
- Selection changes are announced politely.
- Removed rows do not strand focus.
- Selected-only mode, if added, is clearly indicated.
- Keyboard selection works in both local-inventory and directory fallback modes.

---

# Edge states

Test:

1. 5,000 ready licenses
2. 5,000 licenses with mixed eligibility
3. Select all ready then remove one
4. Select across several search queries
5. Select a directory result, then clear search
6. Complete inventory becomes available after directory selections exist
7. Selected license changes from ready to leased
8. Selected license disappears from complete snapshot
9. Live overlay fails while cached inventory remains
10. Inventory rebuild begins with prior complete snapshot still on screen
11. Return to Licenses with modified selection
12. Re-enter License Pass
13. Sign out with prepared pass present
14. Sign into a different account
15. Same wallet reauthenticates into a new session
16. Prepared draft becomes outdated from terms change
17. Prepared draft becomes blocked from eligibility change
18. Mobile with many selected licenses
19. Keyboard focus during virtualization

---

# Implementation order

1. Map current state ownership and handoff flow
2. Define account-scoped pass session state
3. Consolidate selected-ID resolution
4. Reuse shared live fleet state
5. Add virtualization
6. Clarify select-all semantics
7. Implement explicit draft lifecycle state
8. Add route-continuity tests
9. Add large-fixture performance tests
10. Accessibility regression

---

# Likely files

- `src/components/dispenser-workspace.tsx`
- `src/lib/license-pass.ts`
- `src/App.tsx`
- shared inventory/fleet resource modules
- Licenses route state/session helpers
- `src/index.css`
- relevant tests

---

# Non-goals

Do not add:

- Provider issuing/publish routes
- Lease-code generation
- Public landing pages
- QR-code generation
- Email/SMS sending

Those belong only after an issuing contract is verified.

---

# Acceptance criteria

PR #13 is complete when:

- License Pass stays responsive with thousands of licenses.
- It reuses existing account data instead of starting duplicate scans.
- Selected-license state has one authoritative client model.
- The Licenses -> License Pass -> Licenses round trip preserves operator context.
- Draft freshness and safety state are distinct and understandable.
- Account/session changes cannot leak a prior pass into another session.

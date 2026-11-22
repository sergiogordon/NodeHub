# PR #5 Agent Plan: Licenses + Distribution Workflows

## Objective

Turn **Licenses** into the authoritative inventory-management surface and make **Dispenser** feel like a focused distribution workflow that starts from that inventory rather than a second inventory page.

This PR should reduce duplicate browsing, make ownership/static metadata easier to understand, and create a clean handoff from “manage inventory” to “prepare licenses for distribution.”

Guiding rule:

> Licenses is the catalog. Dispenser is a task performed with selected licenses from that catalog.

---

## Prerequisites and coordination

Prefer implementation after PR #1 through PR #4.

Preserve product boundaries:

- Nodes = fleet performance and exceptions
- Licenses = inventory, identity, grouping, lease metadata, aliases, and safe management
- Dispenser = selecting eligible inventory and preparing distribution

If provider write contracts remain unverified, this PR must keep publishing disabled. Improve the experience without pretending capabilities exist.

---

# Current problems to solve

The current Licenses page is powerful but dense. It combines:

- account-wide cached inventory
- live performance overlay
- reward windows
- pending rewards
- status filtering
- advanced filters
- groups
- aliases
- diagnostics
- lease management
- messaging
- row selection
- action dialogs

The current Dispenser page then introduces another inventory/search/selection surface plus disabled public-link and publish controls.

Problems:

1. Inventory and distribution selection are duplicated.
2. Static snapshot fields and live overlay fields can be visually mixed without enough hierarchy.
3. Too many columns compete in the Licenses table.
4. Row actions are broad and can feel like a toolbox rather than a coherent detail flow.
5. Dispenser spends significant screen space explaining unavailable publishing.
6. Selection state does not naturally carry from Licenses into Dispenser.
7. Grouping and bulk-selection affordances are only useful if tied to real workflows.

---

# Product model

## Licenses owns inventory truth

Licenses should answer:

- What licenses do I own/control?
- What is each license’s current stage?
- Which metadata is static/cached vs live?
- Which licenses are leased, bound, flagged, reporting, unassigned, or in transit?
- What group is this license in?
- What alias/identity should I use?
- What safe actions are available?

## Dispenser owns distribution preparation

Dispenser should answer:

- Which eligible licenses am I preparing to distribute?
- What terms/defaults apply?
- What prevents a selected license from being eligible?
- What would be published if provider publishing becomes verified?

It should not make the operator browse the whole catalog a second time unless no selection was passed in.

---

# Scope A: Simplify the Licenses inventory

## 1. Rebuild the top summary around inventory

Use a concise summary row based on the complete inventory snapshot when available:

- Total licenses
- Leased
- Bound / reporting
- Available / unassigned if trustworthy
- Activation credits only if operationally useful

Do not copy Nodes performance KPIs here.

Clearly distinguish inventory snapshot freshness from live performance freshness.

## 2. Reduce the default table columns

The current row exposes identity, status, uptime, split, rewards, pending rewards, last seen, lease end, and action.

Default view should prioritize:

- License identity / alias
- Stage/status
- Lease / assignment state
- One relevant live health field
- One relevant reward field only if useful
- Lease end or last activity, not both unless space supports it
- Inspect action

Move secondary fields into the license detail surface.

Candidate detail-only fields:

- distribution split source
- pending rewards
- node ID
- device name
- attestation details
- validation timestamps
- lease dates
- activation metadata
- provider/source notes

The goal is a table that can be read quickly, not a spreadsheet of every field.

## 3. Clarify snapshot vs live data

The catalog can be cached while performance overlays are fresher.

Make this understandable without repeating “snapshot” on every cell.

Preferred pattern:

- page-level inventory freshness label
- live overlay freshness label when relevant
- compact tooltip/disclosure explaining which fields refresh separately

Never make a seven-day cached catalog timestamp look like a current check-in.

## 4. Improve filters

Keep high-value inventory filters:

- All
- Reporting
- Leased
- Bound
- Flagged
- In transit
- Unassigned / available if safely derivable

Advanced filters such as attested-only or online-only should be behind disclosure unless frequently used.

Counts must come from complete-scope data or be labeled as loaded-scope counts.

## 5. Improve search and sorting

Once the complete snapshot is loaded:

- search locally across alias, ID, node ID, device name
- sort locally
- avoid unnecessary account-wide network search for inventory already in memory

Recommended sorts:

- Alias
- Stage
- Lease end
- Uptime if live overlay is available
- Rewards only when a selected reward window is meaningful

Do not expose a reward-window selector if most operators are here for inventory management and the same control is better owned by Nodes/Trends.

Consider removing or demoting the reward-window control from Licenses if it adds more complexity than value.

---

# Scope B: Strengthen license detail and actions

## 6. Make detail the place for depth

Opening a license should present a clear sequence:

1. Identity and current stage
2. Key operational status
3. Lease / ownership details
4. Device / attestation metadata
5. Reward / uptime context
6. Available actions

Do not expose every management module simultaneously.

Use tabs or sections only if they reduce cognitive load.

## 7. Consolidate actions

Current action types include alias, management, messaging, grouping, and diagnostics.

Preferred action hierarchy:

### Primary safe actions

- Edit alias
- Open message / conversation if eligible
- Inspect history / diagnostics

### Secondary inventory actions

- Add/remove group where verified
- Review lease/default settings

### Restricted/unverified actions

- Keep clearly disabled or review-only
- Explain why in one concise sentence
- Do not fill the page with repeated provider-contract warnings

## 8. Multi-select must lead somewhere useful

Selection should support clear workflows such as:

- Export selected
- Add selected to group, only if verified safe behavior exists
- Prepare selected for distribution

If a bulk action is not available, do not keep selection UI solely for future possibilities.

---

# Scope C: Make Dispenser a real workflow

## 9. Accept selected licenses from Licenses

Add a clean handoff from Licenses to Dispenser.

Example:

- Select eligible licenses in Licenses
- Click **Prepare distribution**
- Navigate to Dispenser with selection encoded safely in app state / URL context as appropriate
- Dispenser opens with those licenses preselected

Requirements:

- Never trust client selection without rechecking eligibility.
- If a selected license became leased/in-transit/ineligible, call it out individually.
- Preserve selection when navigating back when practical.

## 10. Stop Dispenser from being a second catalog

When launched with a selection:

- show selected licenses first
- show eligibility summary
- allow add/remove from selection through a lightweight picker

Do not lead with a second giant license inventory.

When opened directly with no selection:

- provide a simple search/add flow
- allow selecting eligible licenses
- link back to full inventory for advanced filtering

## 11. Reframe unavailable publishing

The current Dispenser shows disabled public-link/embed/publish controls and a large explanation of why publishing is disabled.

Until provider publishing is verified:

- keep one compact “Publishing unavailable” state
- show what can still be prepared locally
- do not present fake URL/embed fields as if almost usable
- avoid repeated disabled buttons that create dead-end interactions

Good structure:

- Selected licenses
- Terms/defaults preview
- Local draft summary
- One disabled final publish area with concise explanation

## 12. Terms/defaults preview

Use verified settings data to show what the distribution would use:

- share percentage
- lease duration
- minimum uptime
- marketplace/public visibility where returned

Do not let users edit fields unless the write path is verified.

If local draft editing is allowed, label it clearly as local/preparation-only and never imply provider state changed.

## 13. Eligibility explanation

For every non-selectable license, show the reason succinctly:

- already leased
- in transit
- eligibility not explicitly returned
- flagged/restricted if that actually blocks distribution

Do not make users infer why checkboxes are disabled from title attributes alone.

---

# Groups

If groups are retained:

- make groups a navigation/filtering aid, not a separate competing hierarchy
- clearly show whether group membership is provider-backed or local
- do not enable group writes without verified behavior
- allow group-filtered distribution selection only if membership scope is trustworthy

---

# Loading and stale-data behavior

Inventory snapshot building should feel like progress, not failure.

Requirements:

- Keep last complete snapshot visible during explicit refresh.
- Show rebuild progress quietly.
- Never render a partial prefix as the complete inventory.
- Live performance/pending overlays may fail without hiding static inventory.
- Alias updates should invalidate the snapshot without blanking the catalog unnecessarily.
- Dispenser should revalidate selected-license eligibility before preparing a draft.

---

# Accessibility

Verify:

- table/grid semantics
- selection checkbox labels
- select-all indeterminate state
- detail dialog/panel focus management
- Escape/close restores trigger focus
- disabled eligibility reasons are available to screen readers, not only `title`
- filter chips expose pressed state
- distribution selection is operable without drag-and-drop
- tabs, if used, follow keyboard tab patterns
- 200% zoom and 375px widths remain usable
- horizontal overflow remains contained

---

# Performance

- Reuse the complete inventory snapshot. Do not refetch the catalog for Dispenser when the same account snapshot is available.
- Local filter/search/sort after snapshot load.
- Memoize or window very large inventory rows if needed.
- Fetch detail modules only when a license is opened.
- Do not load messaging conversations for every inventory row.
- Do not run full fleet performance scans solely for Licenses.
- Avoid duplicating pending-reward reads across Licenses and selected detail where cached values suffice.

Measure large-fleet filtering, selection, detail opening, and Dispenser handoff.

---

# Edge states to test

1. inventory snapshot building from empty
2. prior snapshot visible while rebuilding
3. snapshot failure with prior data
4. snapshot partial auxiliary sources
5. 0 licenses
6. thousands of licenses
7. no live performance overlay
8. pending rewards unavailable
9. no groups
10. long aliases / unnamed licenses
11. alias edit success/failure
12. leased license
13. bound license
14. flagged license
15. in-transit license
16. unassigned license
17. missing lease end
18. selected eligible licenses
19. mixed eligible/ineligible selection
20. eligibility changes between Licenses and Dispenser
21. direct-open Dispenser with no selection
22. direct-open Dispenser with stale selection
23. public publishing unavailable
24. settings/defaults unavailable
25. mobile/tablet/desktop/wide
26. light/dark/custom accent
27. keyboard-only
28. reduced motion

---

# Implementation order

## Phase 1: inventory hierarchy

Simplify columns, filters, and snapshot/live semantics.

## Phase 2: detail/action hierarchy

Move depth out of rows and into a clear selected-license experience.

## Phase 3: selection workflow

Keep only useful selection and add Prepare distribution handoff.

## Phase 4: Dispenser simplification

Rebuild around selected licenses, eligibility, terms preview, and local draft.

## Phase 5: remove duplicated catalog behavior

Reuse snapshot/search primitives rather than maintaining two independent inventory experiences.

## Phase 6: edge states/accessibility/performance

Test large inventory and stale refresh before final visual polish.

---

# Likely files

Inspect first:

- `src/components/license-inventory.tsx`
- `src/components/license-detail.tsx`
- `src/components/license-inspector.tsx`
- `src/components/license-management.tsx`
- `src/components/license-alias-editor.tsx`
- `src/components/dispenser-workspace.tsx`
- `src/lib/license-directory-search.ts`
- `src/lib/operator-context.ts`
- `src/App.tsx`
- `src/index.css`

---

# Non-goals

PR #5 does not:

- enable unverified provider publishing
- manufacture public links or lease codes
- enable unverified lease/group mutations
- redesign fleet performance
- redesign Messages broadly
- change reward calculations
- rebuild the global shell

---

# Acceptance criteria

PR #5 is complete when:

- Licenses clearly owns the inventory catalog.
- The default inventory is materially easier to scan.
- Snapshot vs live fields are understandable.
- Deep metadata lives in detail rather than every row.
- Multi-select has real value or is removed.
- Selected eligible licenses can flow naturally into Dispenser.
- Dispenser no longer feels like a second inventory page.
- Ineligible licenses explain why they cannot be selected.
- Publishing remains honestly disabled until verified.
- Large fleets remain responsive.
- Mobile/keyboard/200% zoom acceptance passes.
- `npm run verify` passes.

---

# Handoff to PR #6

PR #6 owns **Messages and support workflow**. Licenses may provide a contextual “Message operator” action, but conversation triage, draft review, broadcast preparation, and support workflow should remain in Messages.
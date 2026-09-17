# PR #12 Agent Plan: License Pass Workflow Simplification

## Objective

Turn License Pass from a dense safety/specification screen into a clear three-step operator workflow:

1. Choose licenses
2. Confirm pass details
3. Prepare the pass

The page should make the intended job obvious within seconds while preserving every current correctness boundary around account scope, lease state, assignment state, flagged state, and missing provider data.

The guiding rule:

> Make the safe path obvious. Hide explanation until it is needed.

This PR is UX and interaction architecture. Do not add provider publishing behavior that does not exist.

---

## Current problems

The current page has strong validation but too much primary-screen explanation:

- Four summary metrics before the workflow
- A two-line freshness block
- A large eligibility-rules callout
- A separate handoff card
- A full inventory browser
- A separate pass builder card
- A local-draft confirmation block
- A dedicated publishing-unavailable section
- Generic workspace actions at the bottom

The operator has to read several paragraphs before reaching the actual task.

The page also repeats the same facts in multiple places: pass readiness, snapshot freshness, provider boundaries, selection counts, and publishing availability.

---

# Product model

License Pass should answer:

- Which licenses can I pass to a new device?
- Which licenses have I selected?
- What terms will the recipient inherit?
- How will the pass be delivered?
- What happens when I prepare it?

It should not make the operator think about inventory-index internals, provider route discovery, or implementation contracts unless a problem requires that detail.

---

# Scope

## 1. Replace the current page stack with a step-based workspace

Use three visible stages.

### Step 1: Select licenses

Primary content:

- Search
- Pass-ready filter/view
- Selected count
- License rows
- Clear selection

Secondary content:

- Show unavailable licenses
- Why a license is unavailable
- Data freshness

When arriving from Licenses with a handoff, selected rows should already be visible at the top and the operator should not need to process a second large 'Handed off from Licenses' card before continuing.

A compact banner is enough:

`12 licenses brought over from Licenses · 11 ready · 1 needs review`

If all are ready, keep this even quieter.

### Step 2: Pass details

Show only after at least one license is selected, or keep visually subdued until selection exists.

Include:

- Pass label
- Delivery format
- Provider-reported lease defaults
- Selected-license summary

Do not repeat every selected row here. Show count plus a compact expandable list when needed.

### Step 3: Prepare

One clear action:

`Prepare pass`

Before the action is enabled, tell the operator exactly what remains:

- Select at least one license
- Remove unavailable selections
- Add a label
- Wait for revalidation if required

Avoid a long status sentence that changes through many branches. Use short checklist-style requirements or one concise blocker at a time.

---

## 2. Simplify the top summary

Replace the four-metric strip with a smaller workflow summary.

Preferred information:

- Pass-ready licenses
- Selected licenses
- Optional unavailable count when it materially matters

Do not dedicate a primary metric to `Publishing: Not available`. That is implementation status, not an operator metric.

Do not repeat leased-license count unless it directly helps this workflow.

---

## 3. Collapse freshness and rules into one disclosure

Replace the current freshness block plus the large 'What makes a license pass-ready' callout with one compact disclosure:

`Eligibility & data quality`

Collapsed state example:

`Eligibility checked against complete inventory · live state current`

Expanded content may explain:

- Must be unleased
- Must be unassigned
- Must not be flagged
- Must not be in transit
- Missing state is treated as unavailable
- Snapshot timestamp
- Live-overlay timestamp/status

Do not expose provider-contract language in the collapsed state.

---

## 4. Redesign inventory rows for scan speed

The current rows show:

- Checkbox
- Identity
- Eligibility badge
- Eligibility sentence
- Last check-in
- Lease end

For pass-ready rows, this is too much.

Preferred compact row:

- Checkbox
- Alias + short ID
- Device state
- Eligibility badge
- Optional one-line reason only when unavailable

For ready rows, do not repeat a sentence equivalent to 'No lease and no device' on every row.

For unavailable rows, show the reason inline.

Examples:

- Assigned to Pixel 9
- Existing lease through Sep 30
- Flagged by provider
- Lease state not reported

Hide long provider wording behind details/tooltips when needed.

---

## 5. Default to pass-ready licenses

The primary list should emphasize licenses that can actually be used for this workflow.

Preferred behavior:

- Default view: Pass-ready
- Secondary toggle/filter: All licenses
- If coming from a handoff containing an unavailable license, keep that selected unavailable row visible so the operator can remove it.

Do not use 'Show flagged licenses' as the primary secondary control. Flagged is only one reason a license can be unavailable.

Use a more general concept such as:

- Pass-ready
- All licenses

or

- Ready
- Needs review

---

## 6. Improve handoff behavior

Keep the existing identity and revalidation protections.

Change only presentation.

Requirements:

- Handoff selection appears directly in the main selection model.
- Selected handed-off rows sort first.
- Any license that changed state is visibly marked.
- One-click removal remains available.
- Do not make the operator clear the handoff and then rediscover licenses.
- Returning to Licenses must preserve the modified selection as it does today.

If a handoff belongs to another account, show one compact error state and drop it.

---

## 7. Simplify delivery format selection

Keep Public link and Embed as the two formats if both remain part of intended product direction.

Use a compact segmented/radio control.

The current keyboard behavior is good and must remain accessible.

Do not present these as usable publishing modes yet. They are draft format choices only until an issuing route exists.

Copy should make that distinction once, not in multiple places.

---

## 8. Rework provider defaults

The provider default terms are important because the operator needs to understand what a future pass would inherit.

Present them as one compact summary:

- ULO share
- Duration
- Minimum uptime
- Marketplace visibility

If all four are returned, use a compact 2x2 facts layout.

If some values are missing, keep `Not reported` behavior.

Do not let missing values silently become defaults.

Add one contextual link to Settings when the operator needs to review account defaults.

Remove generic WorkspaceActions at the bottom.

---

## 9. Replace 'Prepare local draft' language

User-facing primary action should be simpler:

`Prepare pass`

The resulting state can say:

`Pass prepared locally`

Secondary text should then explain:

- No provider request was sent
- No lease was created
- No public link exists yet

Do not put 'local' in every button/heading. It reads like an internal implementation detail.

---

## 10. Replace the large publishing-unavailable section

Publishing unavailability still needs to be truthful, but it should not consume a full product section when there is no action to take.

After a pass is prepared, show a compact next-state panel:

`Issuing is not available yet`

Then explain briefly that NodeHub has not verified a provider issuing route, so no link/embed/code can be produced.

Before a draft exists, this information should be secondary and not dominate the workflow.

Do not render disabled Copy/Publish controls for nonexistent data.

---

# Accessibility

Verify:

- Step headings have a logical hierarchy
- Delivery format retains proper radio semantics and keyboard navigation
- Checkbox labels include meaningful license identity
- Unavailable reasons are not communicated by color alone
- Selected count changes use a quiet live region
- Handoff warnings are announced once, not repeatedly
- Hidden unavailable rows do not create confusing screen-reader counts
- Focus moves sensibly after removing a selected license
- 200% zoom remains usable
- Mobile controls have 44px touch targets where practical

---

# Responsive behavior

## Desktop

Use a two-column layout only if it materially helps:

- Left: selection list
- Right: pass details / preparation summary

Do not create two competing scroll containers.

## Tablet

Stack selection first, details second.

## Mobile

Use compact license cards rather than a squeezed desktop row.

Selected licenses should remain obvious without forcing horizontal scrolling.

---

# Edge states

Test explicitly:

1. Direct open with no handoff
2. Handoff with one ready license
3. Handoff with many ready licenses
4. Handoff where one license became leased
5. Handoff where one license became bound
6. Handoff where one license became flagged
7. Handoff containing an ID missing from the latest complete snapshot
8. Handoff from another account
9. Inventory still building
10. Inventory unavailable
11. Live overlay loading
12. Live overlay unavailable
13. Search with no results
14. Search with thousands of results
15. No pass-ready licenses
16. One pass-ready license
17. Thousands of pass-ready licenses
18. Missing provider defaults
19. Some provider defaults missing
20. Selection changed after draft preparation
21. Delivery format changed after draft preparation
22. Label changed after draft preparation
23. Light mode
24. Dark mode
25. Mobile
26. Keyboard-only use
27. Screen-reader navigation

---

# Implementation order

1. Baseline screenshots and interaction inventory
2. Remove redundant summary/freshness/rules/publishing blocks
3. Introduce step-based layout
4. Simplify row presentation
5. Integrate handoff into primary selection UI
6. Rework builder copy and blockers
7. Compact provider-default display
8. Responsive pass
9. Accessibility pass
10. Regression against Licenses handoff behavior

---

# Likely files

Inspect before editing:

- `src/components/dispenser-workspace.tsx`
- `src/lib/license-pass.ts`
- `src/index.css`
- `src/App.tsx`
- relevant License Pass tests

Do not broaden this PR into provider write routes, new server endpoints, or lease creation.

---

# Acceptance criteria

PR #12 is complete when:

- A first-time operator can understand the workflow without reading a wall of explanation.
- The safe path from selection to prepared pass is visually obvious.
- Handoff from Licenses feels like continuity, not a second workflow.
- Ready rows are compact and easy to scan.
- Unavailable rows explain exactly why they cannot be passed.
- Provider defaults remain truthful.
- No new issuing/publishing behavior is implied.
- Existing account-scope and revalidation protections remain intact.

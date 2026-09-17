# PR #10 Agent Plan: License Detail Workspace

## Objective

Turn the full single-license workspace into a focused operator surface where one license can be understood and acted on without navigating through stacked cards, duplicate actions, or implementation-oriented copy.

PR #8 simplifies the inventory. PR #9 makes it scale. PR #10 should make opening one license feel like a deliberate product experience rather than a detail dump.

The guiding rule:

> A license workspace should answer identity, state, performance, lease status, and valid next actions before it asks the operator to explore deeper sections.

---

## Product job

The full license workspace should answer:

- What license am I looking at?
- Is it active/healthy enough to investigate further?
- Is it leased and to whom/under what returned terms?
- What has it earned?
- Is anything pending?
- When did it last validate?
- What actions are actually available now?
- Where do I go for history, messages, or identifiers?

---

# Current problems to solve

The current detail experience includes:

- Back button
- Previous/Next navigation
- large header
- status badges
- evaluation state
- Copy ID
- command bar
- always-visible alias editor
- reward MetricStrip
- four section buttons
- LicenseManagement
- multiple Facts cards
- links to Rewards and Trends
- message section
- identifier section
- global left/right keyboard shortcuts

The capability is useful, but hierarchy and interaction can be calmer.

---

# Scope

## 1. Rebuild the header around identity and state

The header should immediately show:

- Alias/name
- Masked license ID
- Device label if returned
- Primary operational state
- Lease state
- Last successful validation/check-in

Use compact badges only for meaningful exceptions/state.

Preferred examples:

- Online / Offline / Status unavailable
- Leased / Unleased
- Flagged

Do not show Evaluation status unless a real provider-backed evaluation capability exists.

### Alias editing

Remove the permanently rendered AliasEditor from the page body.

Instead:

- Put a small edit/pencil affordance beside the alias/name.
- Open the existing alias workflow in a compact dialog/popover or inline edit state.
- Preserve current mutation/verification behavior.
- After save, update the detail header and cached inventory alias consistently.

---

## 2. Simplify the top-level metrics

Use one concise metric strip directly below the header.

Preferred metrics:

1. 24H rewards
2. 7D rewards
3. Lifetime rewards
4. Pending rewards

### Requirements

- Keep provider semantics accurate.
- Pending unavailable vs not loaded vs zero must remain distinguishable.
- If pending data was deferred by PR #9, focus/opening this license is a valid trigger for that read.
- Avoid repeating the same values immediately below in Overview facts.

---

## 3. Remove the large command bar

The existing “Focused license” command bar repeats navigation and actions.

Replace it with a compact action cluster in the header or beneath metrics.

Primary action should depend on what is actually valid.

Potential actions:

- Review lease
- Message ULO, only when provider-reported active lease exists
- Copy ID

Secondary navigation such as Rewards and Trends should not compete with primary license actions.

If those cross-page links remain useful, place them contextually inside History or a small overflow menu.

---

## 4. Rebuild sections as real tabs

Use proper tabs for:

- Overview
- Rewards & uptime
- Messages
- Identifiers

### Accessibility

Implement a correct tab pattern:

- `role="tablist"`
- `role="tab"`
- `aria-selected`
- `aria-controls`
- `role="tabpanel"`
- roving `tabIndex`
- ArrowLeft/ArrowRight move between tabs when tab focus is active
- Home/End optional but preferred

Do not use generic buttons with `aria-pressed` as tabs.

---

## 5. Remove global bare-arrow license navigation

The current detail workspace listens for ArrowLeft/ArrowRight globally to move between licenses when focus is not in an input/select/textarea.

Remove this behavior.

It can conflict with:

- tab navigation
- buttons
- links
- future grid controls
- assistive-technology expectations

Keep explicit Previous/Next controls.

If a keyboard shortcut is retained, use a deliberate modified shortcut such as Alt+Arrow and make it discoverable. Do not add a shortcut merely to preserve the old behavior.

---

## 6. Improve Previous / Next license navigation

Keep the useful filtered-list pager established by the inventory.

### Requirements

- “X of Y” should reflect the filtered/sorted inventory context the operator came from.
- Previous/Next should preserve current filters/sort on return.
- Changing license should update focus and heading correctly.
- If the focused license leaves the current filter due to refreshed state, handle it gracefully instead of producing a broken pager.
- Buttons must remain disabled when no next/previous item exists.

---

# 7. Flatten the Overview tab

The Overview tab should not be a grid of equal-weight Facts cards.

Organize it around a few operator questions.

## A. Lease

Show returned lease facts together:

- Leased status
- Lease start
- Lease end
- UNO / ULO split
- Minimum uptime requirement when available
- Remaining duration if already supported by helpers

Put **Review lease** here.

## B. Device & health

Show:

- Device
- Bound state
- Attestation
- Attestation tier
- 7D uptime
- Last validation absolute + relative time

Do not duplicate reward metrics here.

## C. Activation / assignment

Show activation dates and related returned state only if those fields materially help operators.

If they rarely matter, use disclosure rather than another permanent card.

## D. Attention

Only show when there is something to review:

- Flagged
- Flag reason
- In transit
- Other verified exception

No empty Attention card.

---

# 8. Rework lease management placement

`LicenseManagement` is useful but visually heavy.

Preferred approach:

- Overview shows lease summary + one **Review lease** action.
- Clicking opens the management workflow in a dialog/drawer or a clearly scoped section.
- Do not render all review-only management cards by default on every Overview tab visit.

### Preserve safeguards

Do not weaken:

- fresh preview
- explicit confirmation
- one upstream request
- post-write readback verification
- fail-closed behavior
- unavailable states when provider authorization is unverified

The goal is presentation cleanup, not mutation shortcutting.

---

# 9. Improve Messages tab

When an active lease exists:

- Load the existing license-scoped messaging conversation.
- Keep the context focused on this ULO/license.
- Preserve send review/confirmation safeguards.

When no active lease exists:

Use a compact empty state:

> Messaging is available when this license has an active provider-reported lease.

Do not show a large error-like card for an expected unavailable state.

---

# 10. Improve Rewards & uptime tab

This tab should own the detailed historical investigation.

Keep `LicenseHistory`, but make the surrounding experience clear:

- Current range/context
- Historical rewards
- Historical uptime
- pending reward/unlock context where relevant
- task category data already supported

Avoid repeating top metrics unless they help orient the history.

If `LicenseHistory` has its own redundant header/controls, audit them during this PR and simplify where safe.

---

# 11. Improve Identifiers tab

Technical identifiers belong here rather than in the main page.

Show:

- Full/masked License ID according to preference
- Node ID
- Chain ID
- Device/provider identifiers only when actually returned and useful

Provide explicit copy controls beside identifiers rather than one global Copy ID action if that is cleaner.

### Masking

Respect the account-scoped mask preference.

Copy behavior should copy the actual identifier only after an explicit copy action, even when visually masked.

---

# 12. Action dialog accessibility

Audit all detail-related dialogs.

Prefer the app’s shared/native dialog primitive if one exists after earlier PRs.

Requirements:

- Background is inert while modal is open.
- Focus moves into dialog.
- Escape closes unless unsafe for an in-flight confirmation.
- Focus returns to invoking control.
- Correct `aria-labelledby` / `aria-describedby`.
- No document-level homemade focus trap duplication where a shared primitive can own it.

---

# 13. Freshness and data quality

Use one compact detail freshness treatment.

Potential format:

> Inventory snapshot 2h ago · Performance 4m ago · Pending rewards 7m ago

Only show timestamps that are truthful and available.

Use a secondary Data quality disclosure for:

- snapshot vs live data
- pending data unavailable
- missing provider fields
- ULO estimate semantics if shown

Do not repeat data-origin paragraphs in every section.

---

# 14. Responsive behavior

## Desktop

- Header, metrics, tabs, and content should align to one clear reading column.
- Do not create a sprawling four-card mosaic just because width exists.

## Tablet

- Actions wrap cleanly.
- Facts become two-column or one-column as needed.

## Mobile

- Back + pager remain usable.
- Alias, state, and actions do not overflow.
- Metrics stack cleanly.
- Tabs are scrollable only if necessary and retain accessible labels.
- No identifier or table content forces page-level horizontal overflow.

---

# 15. Edge states

Test:

1. Alias present
2. No alias
3. Alias save success
4. Alias save failure
5. Online
6. Offline
7. Status unavailable
8. Flagged with reason
9. Flagged without reason
10. Active lease
11. No lease
12. Lease dates missing
13. Distribution split missing
14. Pending rewards positive
15. Pending rewards zero
16. Pending rewards not loaded
17. Pending rewards unavailable
18. Unlock scheduled
19. Unlock timing unknown
20. Performance row present
21. Performance unavailable
22. Missing uptime
23. Attested
24. Not attested
25. Attestation unavailable
26. Messaging eligible
27. Messaging unavailable because no lease
28. History available
29. History partial
30. History unavailable
31. Previous/Next at start/end
32. Focused license disappears from refreshed filter result
33. Mask IDs on/off
34. clipboard unavailable
35. mobile/tablet/desktop
36. keyboard-only
37. 200% zoom
38. reduced motion
39. light/dark/custom accent

---

# 16. Implementation order

## Phase 1: Baseline

Capture detail screenshots and map duplicated content/actions.

## Phase 2: Header + alias interaction

Rebuild identity/state and move alias editing into a compact action.

## Phase 3: Metrics + action hierarchy

Install the concise reward/pending summary and remove the old command bar.

## Phase 4: Real tabs + keyboard model

Implement tab semantics and remove global bare-arrow navigation.

## Phase 5: Overview flattening

Restructure lease, health, activation, and attention information.

## Phase 6: Management/messages/history/identifiers

Simplify each deep section without weakening safeguards.

## Phase 7: Dialog/freshness/responsive polish

Complete modal, data-quality, mobile, keyboard, and theme acceptance.

---

# 17. Files likely involved

- `src/components/license-detail.tsx`
- `src/components/license-management.tsx`
- `src/components/license-history.tsx`
- `src/components/license-alias-editor.tsx`
- `src/components/license-messaging.tsx`
- shared dialog/tab primitives if available
- `src/index.css`
- `src/App.tsx`
- navigation/inventory helpers for filtered pager behavior
- tests around license detail

---

# 18. Non-goals

Do not include:

- License Pass redesign
- New provider mutations
- New group mutation support
- New lease evaluation provider calls
- Large fleet virtualization work already owned by PR #9
- Broad global shell redesign

---

# 19. Acceptance criteria

PR #10 is complete when:

- Alias editing no longer occupies permanent page space.
- Header communicates identity/state/lease/check-in clearly.
- Top metrics are concise and non-duplicative.
- The old command bar is gone or materially reduced.
- Detail sections use a correct tab pattern.
- Global bare-arrow license navigation is removed.
- Overview is organized around lease, health, activation, and attention rather than equal-weight fact cards.
- Lease management is available on demand rather than dominating default view.
- Messages/history/identifiers each have a clear job.
- Expected unavailable states look intentional rather than error-like.
- Freshness/caveats are consolidated.
- Mobile and keyboard behavior are polished.
- Existing provider mutation safeguards remain intact.
- Repository verification passes.

---

## Handoff to PR #11

PR #10 completes the core Licenses experience.

PR #11 should be a focused **Licenses quality and continuity pass** across inventory/detail/License Pass handoff, catching remaining edge cases, state restoration issues, and inconsistencies before moving on to the License Pass page itself.
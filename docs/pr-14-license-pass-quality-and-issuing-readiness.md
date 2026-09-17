# PR #14 Agent Plan: License Pass Quality and Issuing Readiness

## Objective

Run the final License Pass product-quality pass after PR #12 and PR #13, then prepare the UI architecture for a future verified issuing route without pretending that route exists today.

The goal is not to add speculative publishing. The goal is to make License Pass feel finished now and make the eventual provider integration land cleanly later.

The guiding rule:

> Finish the product state we actually have, and isolate the future state behind a clean contract.

---

# Product outcome

After this PR, License Pass should feel complete even while issuing remains unavailable.

An operator should be able to:

- Arrive from Licenses or open License Pass directly
- Find pass-ready licenses quickly
- Understand why a license cannot be used
- Build and modify a selection
- Review inherited lease defaults
- Choose a delivery format
- Prepare a truthful local pass record
- Understand exactly what is and is not possible next
- Return to Licenses without losing context

No dead controls, fake links, fabricated codes, or unexplained disabled actions should remain.

---

# Scope

## 1. End-to-end interaction audit

Use the app from the perspective of a real UNO.

Walk every path repeatedly:

- Licenses -> select -> License Pass
- License Pass direct open
- Search -> select -> prepare
- Handoff with changed license state
- Remove/add licenses
- Change label/format after preparation
- Return to Licenses
- Re-enter License Pass
- Sign out / switch account

For every interaction ask:

- Is the next action obvious?
- Is this click necessary?
- Does this label match the operator's mental model?
- Does the UI explain a disabled state before the operator clicks it?
- Does the page retain context?
- Is any information repeated?
- Is any implementation language still visible without a reason?

Remove more than you add.

---

## 2. Standardize terminology

Choose one consistent vocabulary and apply it across Licenses and License Pass.

Recommended concepts:

- Pass-ready
- Selected
- Needs review / unavailable
- Pass label
- Delivery format
- Provider defaults
- Prepared pass
- Issuing unavailable

Avoid switching among:

- dispenser
- draft
- handoff
- distribution
- public distribution
- local draft
- pass

unless the concepts are genuinely different.

The route/component may keep legacy internal names temporarily, but user-facing copy should use License Pass language consistently.

---

## 3. Remove remaining implementation-language leakage

Search the full License Pass flow for copy such as:

- provider route
- discovered route inventory
- write contract
- post-write behavior
- account-scoped preparation
- local browser state
- snapshot contract

Keep technical detail only inside an expandable Data Quality / Technical details area when it materially helps support/debugging.

Primary copy should explain operator consequences instead.

Example:

Instead of:
`No verified provider write contract exists.`

Prefer:
`Issuing is not available yet, so NodeHub cannot create a link or lease from this pass.`

Technical details may then explain why.

---

## 4. Create an issuing adapter boundary

Define a narrow internal interface for future issuing behavior.

The UI should not call speculative endpoints.

The adapter may expose conceptual states such as:

- unsupported
- available
- preparing
- issued
- failed
- verification-pending

And future issued data such as:

- pass ID
- delivery URL
- embed snippet
- provider lease/reference ID
- created timestamp

Do not fabricate any of these values today.

Current implementation should always resolve to `unsupported` unless a verified route is actually added later.

The purpose is to prevent future issuing logic from being mixed directly into the page component.

---

## 5. Define the future safe issuing sequence

Document and encode expectations for a future provider integration.

Any future issuing action must follow this sequence:

1. Revalidate session/account identity.
2. Revalidate every selected license.
3. Fetch current provider defaults.
4. Present exact terms before submission if issuing creates leases or commitments.
5. Require explicit operator confirmation.
6. Send one provider request.
7. Read back provider state.
8. Only present the pass as issued when readback confirms it.
9. If outcome is ambiguous, do not retry automatically.
10. Keep enough request/reference information for support diagnostics without exposing secrets.

No agent implementing this PR should add an issuing endpoint merely to satisfy the interface.

---

## 6. Prepared-pass summary refinement

The final prepared state should be useful, not merely a success callout.

Show:

- Pass label
- Number of selected licenses
- Delivery format
- Provider defaults summary
- Preparation timestamp
- Current state: Prepared locally / Issuing unavailable

Allow:

- Edit selection
- Edit details
- Discard prepared pass

Do not add Copy Link, QR, Embed, Send, or Publish actions while no issued artifact exists.

If the pass becomes outdated, make the update action obvious:

`Refresh prepared pass`

If it becomes unsafe because a license changed eligibility, use a stronger state:

`Selection needs review`

---

## 7. State and copy polish

Audit every state:

### Healthy

Keep copy short.

### Loading

Do not replace the whole page if useful prior data exists.

### Inventory building

Explain progress without making it look broken.

### Partial/unavailable data

State what the operator can still do.

### No ready licenses

Provide a useful explanation and a direct path back to Licenses.

### Handoff changed

Name the affected license and reason.

### Prepared but outdated

Explain what changed.

### Issuing unsupported

One concise explanation, not repeated across several cards.

---

## 8. Mobile polish

License Pass is an action workflow and should work comfortably on a phone.

Verify:

- Search stays reachable
- Selection controls remain obvious
- Selected count does not scroll away unnecessarily
- Row text does not become excessively tall
- Builder controls use full-width touch-friendly layout
- Prepared summary remains readable
- Bottom actions do not hide behind browser chrome

Consider a sticky mobile selection/preparation bar only if it removes repeated scrolling and remains accessible.

---

## 9. Accessibility pass

Test with keyboard and semantic inspection.

Verify:

- Heading order
- Radio group behavior
- Checkbox naming
- Selection count announcements
- Focus after removal
- Focus after preparation
- Focus after discarding a pass
- Error announcement behavior
- Virtualized-list semantics from PR #13
- 200% zoom
- Reduced motion
- High-contrast/system colors where practical
- Light/dark/custom accent contrast

Do not rely on badge color to distinguish ready versus unavailable.

---

## 10. Performance regression

Confirm PR #12/#13 improvements survived the polish pass.

Measure:

- First useful paint on direct open
- Licenses -> License Pass route transition
- Search responsiveness at 5,000 licenses
- Selection updates
- Prepare-pass interaction
- DOM row count
- Provider request count

No UI-polish change should reintroduce large route-entry reads or unbounded row rendering.

---

## 11. Security and privacy regression

License Pass deals with account-scoped license IDs and may eventually produce transferable artifacts.

Verify now:

- Handoff remains account/session scoped.
- Another account cannot receive stale selected IDs.
- IDs remain masked according to current account preference where appropriate.
- No license data is written to localStorage merely for convenience unless the existing security model explicitly permits it.
- Prepared passes do not contain fabricated secrets/codes.
- Clipboard actions exist only for real data.
- No future issuing adapter logs sensitive tokens or codes.

---

## 12. Remove obsolete code and styles

After the final UX is stable:

- Remove old Dispenser-only CSS no longer used.
- Remove dead publishing-preview code.
- Remove stale comments referring to old UI structure.
- Remove unused icons/components.
- Rename internal types/functions only when doing so is low-risk and clearly improves maintainability.

Do not perform a broad unrelated repo rename in this PR.

---

# Testing matrix

Test at minimum:

1. Direct open, empty selection
2. Clean handoff from Licenses
3. Handoff with changed eligibility
4. Foreign-account handoff
5. Complete inventory ready
6. Inventory building
7. Inventory unavailable
8. Live overlay ready
9. Live overlay unavailable
10. No pass-ready licenses
11. One ready license
12. 5,000 mixed licenses
13. Search and select across filters
14. Prepare pass
15. Change label after prepare
16. Change format after prepare
17. Change selection after prepare
18. License becomes ineligible after prepare
19. Return to Licenses
20. Re-enter License Pass
21. Sign out
22. Account switch
23. Mobile portrait
24. Tablet
25. Desktop wide
26. Light mode
27. Dark mode
28. Custom accent
29. Keyboard-only
30. Screen-reader semantic review
31. Reduced motion
32. Slow network
33. Offline/failed refresh with prior data visible

---

# Likely files

- `src/components/dispenser-workspace.tsx`
- `src/lib/license-pass.ts`
- new issuing adapter/module if helpful
- `src/App.tsx`
- `src/index.css`
- route/session state helpers
- tests
- docs describing provider issuing integration requirements

---

# Non-goals

Do not implement an actual provider issuing path unless the repository now contains verified request/response evidence and the work is explicitly approved.

Do not manufacture:

- URLs
- lease codes
- QR codes
- embed snippets
- provider IDs
- confirmation states

---

# Acceptance criteria

PR #14 is complete when:

- License Pass feels finished in its current supported state.
- Primary copy is operator-facing rather than implementation-facing.
- No dead or fake publishing controls remain.
- Prepared-pass state is useful and editable.
- Future issuing behavior is isolated behind a clear internal interface.
- Current unsupported issuing state remains truthful.
- Mobile, keyboard, accessibility, performance, privacy, and account-scoping checks pass.
- The team struggles to find another meaningful License Pass UX improvement without adding a genuinely new provider capability.

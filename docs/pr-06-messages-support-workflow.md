# PR #6 Agent Plan: Messages + Support Workflow

## Objective

Turn **Messages** into a fast, trustworthy operator-support workspace rather than a collection of license search, conversation, draft-assist, and broadcast modules.

The page should help an UNO support many ULOs with the least possible friction while keeping every outbound message human-reviewed and grounded in verified account context.

Primary questions:

1. Who needs a response?
2. What is the conversation about?
3. What verified context matters?
4. What reply is safe to send?
5. Does this need escalation instead of a normal reply?

Guiding rule:

> Triage first, conversation second, assistance third, sending last.

---

## Prerequisites and coordination

Prefer implementation after PR #1 through PR #5.

Reuse established patterns for:

- loading and stale data
- context/focus
- search
- status/severity
- detail/workbench focus management
- compact disclosure
- responsive layouts

If messaging provider writes remain environment-gated, preserve every existing review/confirmation/readback boundary. UX polish must not weaken mutation safety.

---

# Product boundary

Messages owns:

- finding an operator
- viewing the conversation
- seeing unread/reply-needed state where actually returned
- preparing source-backed drafts
- reviewing message risk/limitations
- sending through verified messaging contracts
- preparing broadcasts where supported
- identifying issues that should be escalated to official Unetwork support instead of answered as if CCV controls them

Messages does not own:

- general license inventory management
- fleet-wide analytics
- reward calculations
- provider bug resolution
- automatic unsupervised messaging

---

# Current problems to solve

The current workspace has solid building blocks but still exposes its architecture:

- separate target picker
- page-scoped leased-license list
- account-wide directory search only after typing
- optional current-page draft queue
- conversation workbench
- broadcast mode
- account messaging status
- repeated boundary/explanation copy

Problems:

1. Finding a target and triaging a queue are different jobs but visually compete.
2. Current-page draft batching is safe but can feel arbitrary without stronger workflow framing.
3. Search, queue, conversation, and broadcast all compete for primary attention.
4. “AI assist” can look more authoritative than the evidence behind it.
5. Conversation context should clearly separate provider facts from drafted language.
6. A support operator needs escalation guidance integrated into the flow.
7. Empty/ineligible/unavailable states can consume too much screen space.
8. Mobile and narrow desktop workbench behavior needs to feel deliberate.

---

# Scope A: Rebuild the page around a support inbox/workbench

## 1. Create a clear three-state workspace

Use one dominant workspace with these states:

### A. Inbox / triage

Default state when no target is open.

Shows:

- messaging availability / opt-in state
- unread count when trustworthy
- reply-needed queue when the source supports it
- prepared draft queue when explicitly requested
- search/find operator

### B. Conversation

When an operator is selected.

Shows:

- operator/license identity
- conversation timeline
- verified account/license context
- suggested reply/review state
- compose/review/send controls

### C. Broadcast

Explicit mode separate from one-to-one conversation.

Shows:

- audience scope
- exclusions/ineligible recipients
- message review
- preview/confirmation boundaries

Do not render conversation and broadcast as two equal panels at once.

## 2. Make search global and fast

Target lookup should not depend on waiting through provider page pagination.

Requirements:

- search alias / license ID across the account directory
- show immediate local/recent matches where available
- debounce remote directory search only when necessary
- preserve Enter-to-open only for a truly unique match
- Escape clears
- show index-building progress without implying no match
- selection opens conversation and moves focus to the conversation heading

Target lookup should feel like command search, not page browsing.

## 3. Reduce default page browsing

The current page-specific leased-license picker is useful as fallback but should not dominate the experience.

Prefer:

- recent/unread/reply-needed operators first when the source supports them
- global search second
- “Browse leased operators” as secondary disclosure/fallback

Do not force the operator through pages just to find someone they already know by alias or ID.

---

# Scope B: Make triage useful

## 4. Establish explicit message states

Where supported by real data, show states such as:

- Unread
- Reply likely needed
- Draft ready
- Review required
- No action suggested
- Messaging unavailable/ineligible

Do not infer unread or reply-needed from incomplete data if the provider does not return enough evidence.

## 5. Reframe the draft queue

The existing bounded batch is intentionally safe. Preserve bounded behavior but present it as a triage action rather than a mysterious page-level AI batch.

Preferred workflow:

- Button: **Prepare replies for this queue**
- Explain scope concisely: current verified queue, max bounded targets
- Show progress
- Return a short list grouped by state
- Prioritize “Review required” and “Draft ready”
- Clicking a row opens the conversation with the prepared assist attached

Keep the queue human-reviewed. Do not auto-send.

## 6. Make assist evidence inspectable

Every draft-assist result should make it possible to answer:

- Why was this draft suggested?
- What verified facts were used?
- What limitations exist?
- Why is it marked ready vs review?

Keep the default display concise.

Use an expandable **Why this suggestion** section for:

- evidence
- confidence
- limitations
- reason code when useful to support/debugging

Do not expose internal engine jargon as primary UI.

---

# Scope C: Improve conversation handling

## 7. Strengthen conversation identity

The conversation header should clearly show:

- operator alias
- shortened license ID
- eligibility / messaging state
- unread count if returned
- lease relationship context when relevant

Provide quick contextual links to:

- license detail
- node performance
- reward history

Only show links that help answer the current issue.

## 8. Make timeline states intentional

Design for:

- no conversation yet
- historical conversation
- unread inbound message
- archived/resolved state if returned
- pagination/has-more if available
- stale refresh
- fetch failure with prior thread visible

Message direction should be visually clear without color alone.

Timestamps should be readable and consistent.

## 9. Build a disciplined compose/review flow

Suggested reply and manual reply should converge into one reviewable composer.

Preferred stages:

1. Draft text
2. Review context/limitations
3. Explicit Send
4. Confirmation/readback

Requirements:

- never send automatically after generating a draft
- preserve manual edits
- show character/length constraints if provider imposes them
- disable duplicate sends while request is pending
- on failure, preserve the typed draft
- after successful send, confirm via existing readback behavior rather than optimistic fake success

## 10. Add support-policy guardrails to drafting

The assistant must remain aligned with CCV’s actual role.

Generated drafts must not claim that CCV:

- operates Unetwork
- controls rewards or task availability
- processes withdrawals
- fixes Unetwork bugs
- guarantees rewards, earnings, approvals, reimbursements, payment dates, or technical resolution dates

Low-reward language must remain non-guaranteed and explain that rewards can vary based on uptime, task availability, location, carrier, device eligibility, successful completion, client demand, review, and network adjustments.

Account-specific problems such as missing/incorrect rewards, attestation, binding, login/access, app bugs, or failed withdrawals should be recognized as cases for official Unetwork support where appropriate.

Do not silently turn a support escalation into a reassuring normal reply.

## 11. Add escalation assistance

When the conversation indicates official investigation is needed, surface a compact **Escalation recommended** state.

Examples:

- good uptime but no/incorrect rewards
- missing rewards
- failed/pending withdrawal
- unexpected license behavior
- persistent attestation/binding issues
- login/access failures
- reproducible app bug

The workspace should help collect:

- account email when available/user-provided
- license ID
- device/app version when known
- country/carrier when relevant
- issue start date
- steps attempted
- screenshot/transaction ID references when provided

If NodeHub cannot retrieve a field, do not invent it.

The draft may direct the ULO to `support@unetwork.io` when official investigation is needed. Do not claim an escalation was sent unless the operator actually sends one.

---

# Scope D: Broadcast workflow

## 12. Make broadcast intentionally separate

Broadcast is higher risk than one-to-one messaging.

Requirements:

- explicit entry into Broadcast mode
- show audience scope before drafting
- show eligible / excluded counts
- make exclusions inspectable
- require preview before confirmation
- require explicit final confirmation
- preserve provider write gates/readback
- do not allow hidden audience changes between preview and confirm

## 13. Broadcast content safety

Broadcast drafting should avoid:

- guaranteed reward/income claims
- guaranteed task availability
- guaranteed fix/payment/reimbursement timelines
- claiming CCV controls Unetwork

Use exact dates for dated operational updates.

Separate known facts from expectations.

---

# Loading, stale, partial, error behavior

Messages has multiple independent reads. One failure must not erase unrelated work.

Examples:

- account messaging summary unavailable, but global operator search still works
- target directory building, but open conversation remains usable
- assist batch fails, but manual conversation remains usable
- conversation refresh fails, but prior thread stays visible
- send fails, draft remains editable
- broadcast audience read fails, one-to-one messaging remains available

Never turn “cannot read” into “no messages.”

---

# Performance

Search performance is a top priority.

Requirements:

- reuse the durable license directory/index
- do not scan the entire inventory for every keystroke
- cache recent successful target lookups appropriately by authenticated account
- cancel superseded searches
- avoid re-reading account status when opening every target unless needed
- batch assist remains bounded and concurrent within safe limits
- do not fetch conversation for every queue row
- lazy-load broadcast modules until opened

Measure:

- time from typing alias/ID to first result
- time to open conversation
- time to return from conversation to search
- assist queue preparation time
- composer input latency

Target perceived search should be near-instant on warm index and clearly progressive while an index is building.

---

# Accessibility

Verify:

- inbox/search/conversation/broadcast states have clear headings
- focus moves intentionally when opening/closing a conversation
- return focus lands on the previous target/search control
- message direction is not color-only
- unread status is announced semantically
- compose fields have persistent labels
- send errors are announced without destroying focus
- assist evidence disclosure is keyboard accessible
- broadcast confirmation has proper dialog semantics and focus trap
- 200% zoom remains usable
- mobile mode does not trap the user in an offscreen pane

---

# Edge states to test

1. messaging opt-in false
2. account messaging summary unavailable
3. zero leased operators
4. directory index building
5. global search no match
6. unique match
7. many matches
8. long aliases/IDs
9. selected license becomes ineligible
10. no conversation yet
11. conversation with many messages
12. unread inbound
13. archived/resolved thread if returned
14. thread refresh failure with prior data
15. assist not requested
16. assist loading
17. draft ready
18. review required
19. no action needed
20. assist unavailable
21. assist partial/error
22. manual draft only
23. edited assisted draft
24. send pending
25. send succeeds/readback confirms
26. send fails and draft is retained
27. duplicate-send prevention
28. escalation recommended
29. broadcast unavailable
30. broadcast audience partial
31. broadcast with exclusions
32. broadcast preview/confirm mismatch protection
33. mobile/tablet/desktop/wide
34. light/dark/custom accent
35. keyboard-only
36. reduced motion

---

# Implementation order

## Phase 1: state model and information architecture

Define inbox, conversation, and broadcast as exclusive primary modes.

## Phase 2: global target search

Make finding an operator fast before redesigning assistance.

## Phase 3: triage queue

Reframe bounded assist as a support queue with clear states.

## Phase 4: conversation workbench

Improve identity, thread, composer, review, send, and readback.

## Phase 5: escalation support

Integrate official-support recognition and context collection.

## Phase 6: broadcast workflow

Tighten audience/preview/confirm UX without weakening safety boundaries.

## Phase 7: performance/accessibility/edge-state pass

Stress test warm/cold search, long threads, failures, and narrow widths.

---

# Likely files

Inspect first:

- `src/components/messages-workspace.tsx`
- `src/components/messages-workspace.css`
- `src/components/license-messaging.tsx`
- `src/components/messages-broadcast.tsx`
- `src/lib/license-directory-search.ts`
- `src/lib/bff-client.ts`
- `src/App.tsx`
- message-assist server modules and tests
- messaging/broadcast server modules and tests

---

# Non-goals

PR #6 does not:

- auto-send AI-generated replies
- create an unsupervised support bot
- claim CCV controls Unetwork
- bypass provider messaging opt-in/eligibility
- weaken preview/confirmation/readback controls
- scan thousands of conversations automatically without a verified contract
- invent account details for escalation
- redesign the global shell

---

# Acceptance criteria

PR #6 is complete when:

- Finding a known operator is fast and predictable.
- The default page reads as a support inbox/triage workspace.
- Conversation and Broadcast are clear, separate modes.
- Assist output is evidence-backed and human-reviewed.
- Draft edits survive send errors.
- Official-support cases are recognized instead of falsely reassured.
- Provider mutation safeguards remain intact.
- Warm-index search no longer feels like a 30-second page-by-page operation.
- Mobile/keyboard/200% zoom acceptance passes.
- `npm run verify` passes.

---

# Handoff to PR #7

PR #7 owns the final cross-product pass: navigation, global shell, responsive consistency, shared empty/loading/error states, accessibility, perceived performance, naming, and removal of remaining duplicate or dead UI across all workspaces.
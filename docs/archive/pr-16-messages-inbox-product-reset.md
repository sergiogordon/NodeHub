# PR #16 Agent Plan: Messages Inbox Product Reset

## Objective

Turn the current Messages page into a calm support inbox that answers three questions immediately:

1. Who needs a response?
2. Which replies are ready for review?
3. Which conversations can wait?

The current page exposes too much internal machinery. Provider-page scoping, reply-generation internals, confidence metadata, evidence blocks, fallback browsing, queue preparation controls, and broadcast capability compete with the actual support job.

This PR is a product and interaction reset. It must not introduce a new model provider, TypeSafe integration, scheduled scanning, or automatic sending.

The guiding rule:

> Make the operator manage conversations, not infrastructure.

## Product model

Messages becomes one support workspace with four operator-facing states:

- **Needs you**: review, escalation, blocked, or ambiguous cases.
- **Drafts ready**: safe drafts already prepared for review.
- **Waiting**: latest message is from the operator or no reply is needed.
- **All conversations**: searchable fallback and history.

The primary action at the top is:

**Scan messages**

For now this is manual. The button starts the account-wide scan pipeline added in PR #19 once available. Before PR #19 lands, wire the control only to existing supported scan behavior or a clearly unavailable placeholder. Do not fake account-wide coverage.

## Scope

### 1. Replace the current page hierarchy

Preferred desktop hierarchy:

- page header
- unread / needs-you / drafts-ready summary
- Scan messages action
- inbox filters/search
- conversation list
- conversation panel

Do not keep a separate giant Reply Triage Queue card.

Do not require the operator to first browse licenses to locate a conversation.

### 2. Use conversation-first rows

Each inbox row should show only the facts needed to triage:

- operator / alias
- last inbound message excerpt
- unread indicator
- latest activity time
- compact status: Needs you, Draft ready, Waiting, Escalation
- optional category when it materially helps

Do not show reason codes, evidence counts, model names, or source details in every row.

### 3. Split-view conversation workspace

Desktop:

- left: inbox
- right: selected conversation

Tablet/mobile:

- inbox screen
- full-width conversation screen
- clear Back affordance

Conversation workspace should include:

- recipient identity
- message history
- verified license/account facts when relevant
- suggested reply when available
- editable composer
- Send / Review send flow
- compact Decision details disclosure

### 4. Decision details disclosure

Move engineering/support evidence behind one disclosure.

It may contain:

- classification
- confidence
- verified facts
- relevant policy sources
- limitations
- escalation reasoning
- model/engine metadata
- TypeSafe result later

Primary UI should not expose reason codes like ESCALATE_MISSING_REWARDS unless the operator opens this disclosure.

### 5. Remove or demote current clutter

Review and remove where no longer needed:

- Current page / max 12 badges
- “prepare replies for this queue” as a permanent card
- fallback browse-one-provider-page workflow in primary UI
- repeated verified-context panels
- verbose limitation lists
- permanent broadcast controls in the inbox header
- generic implementation explanations

Broadcast remains supported but should be a clearly separate entry point such as **New broadcast**, not part of normal triage.

### 6. Search

One account-wide search field.

Search by:

- alias
- license ID
- message text where supported
- optional ULO identifier if returned

Do not make the operator choose between Search and Browse modes.

If account-wide conversation search is not available yet, preserve the current account-wide license directory search as a transitional fallback but keep the product framing conversation-first.

### 7. Empty/loading/error states

Design explicitly:

- no unread conversations
- no conversations
- scan not run yet
- scan running
- prior results visible while scan refreshes
- provider read partially unavailable
- one conversation failed while others succeeded
- messaging opt-in disabled
- conversation became ineligible
- draft unavailable but conversation usable

Never blank the entire inbox because one target failed.

### 8. Draft interaction

A draft should feel like a suggestion, not a report.

Primary actions:

- Edit
- Send / Review send
- Regenerate later when PR #17 exists

Secondary:

- Discard suggestion
- View why

Never auto-send in this PR.

### 9. Accessibility

Verify:

- inbox list keyboard navigation
- selected row semantics
- focus transfer between inbox and conversation
- mobile Back focus restoration
- live announcements for new scan results
- draft text remains editable with keyboard
- message bubbles have semantic sender/time labels
- status never relies on color alone
- 200% zoom
- reduced motion

### 10. Performance

The inbox must not render thousands of conversation DOM nodes.

If the returned conversation set can grow large:

- paginate or virtualize
- retain selection as the window changes
- keep search responsive
- avoid re-reading conversation history for unchanged rows

## Non-goals

Do not add:

- TypeSafe
- OpenAI generation
- vector search
- scheduled scanning
- auto-send
- background auth
- new provider scraping

## Acceptance criteria

PR #16 is complete when:

- Messages feels like a modern support inbox.
- An operator can tell what needs attention within seconds.
- Conversation review does not require understanding provider-page mechanics.
- Engineering metadata is available but secondary.
- Broadcast is clearly separate from one-to-one support.
- Mobile and keyboard workflows are coherent.
- No existing verified send protections regress.

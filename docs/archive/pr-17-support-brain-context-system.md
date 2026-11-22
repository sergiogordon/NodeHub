# PR #17 Agent Plan: Support Brain and Conversation Context

## Objective

Replace the Chrome extension / ChatGPT-tab dependency with a server-side Unetwork-specific support context system inside NodeHub.

The goal is not “call an LLM with the latest message.” The goal is to reproduce the useful intelligence of the long-running Unity / WMT support chat in a versioned, inspectable system:

- conversation context
- current CCV / Unetwork policy
- live account evidence
- Sergio-approved reply examples
- strict structured output

The guiding rule:

> NodeHub owns truth and context. The model only drafts language from that context.

## Source material to migrate

Use the existing support extension as input, not as production truth.

Relevant concepts to preserve:

- support intent categories
- safety rules
- U-Dash investigation idea
- duplicate prevention
- audit trail
- human-review boundaries
- Sergio tone patterns

Do not blindly copy stale links, old Unity terminology, or outdated policy text from the extension.

Current policy in NodeHub/project documentation is authoritative.

## Scope

### 1. Versioned support policy pack

Create a server-side policy source with entries such as:

- policy_id
- category
- effective_at
- supersedes
- authority
- customer_safe
- content

Cover at minimum:

- withdrawals
- low rewards
- uptime
- no tasks/calls
- bind/unbind/rebind
- attestation
- login/access
- missing/incorrect rewards
- failed withdrawals
- Scout / Runner / ScoutQuest when applicable
- CCV versus Unetwork responsibility
- $5 match
- inactivity/license rules
- escalation routing

Policy changes must be testable and reviewable in source control.

### 2. Conversation context model

For each conversation maintain a server-side support context record containing:

- conversation/thread identifier
- license ID
- participant identity if available
- recent messages
- durable thread summary
- unresolved issue
- previous guidance already given
- support ticket number if present
- last operator response
- latest inbound message ID/time
- last processed message ID

Do not rely on an LLM conversation as the only memory.

### 3. Thread summary

Build/update a concise thread summary when useful.

It should preserve:

- issue history
- troubleshooting already tried
- commitments/expectations already communicated
- escalation status
- unresolved question

It must not invent facts.

Summary generation should be replaceable/rebuildable from authoritative message history.

### 4. Live evidence enrichment

Before drafting, gather only relevant account facts.

Examples:

- lease state
- bound state
- uptime
- last check-in
- reward windows
- pending rewards
- attestation state when actually returned
- current provider eligibility
- relevant task state if available

Use an intent-to-evidence map so every support message does not trigger every expensive read.

Missing evidence remains missing.

### 5. Approved reply library

Persist operator-approved replies as examples.

Suggested metadata:

- intent
- issue shape
- customer tone
- escalation state
- source conversation ID
- approved reply
- whether AI draft was edited
- edit distance or changed flag
- policy version
- sent timestamp

Use these as retrieval examples, not hard-coded templates.

Do not retain more customer data than needed.

### 6. Retrieval layer

Given a new inbound message, retrieve:

- relevant current policy
- relevant recent thread context
- relevant live evidence
- 2-4 similar approved Sergio replies where available

Retrieval must be bounded.

Old/superseded policy should not outrank current policy.

### 7. Model drafting contract

Create a provider-agnostic drafting interface.

Structured result should include at minimum:

- intent
- summary
- draft
- confidence
- escalation recommendation
- missing facts
- cited policy IDs
- cited evidence IDs
- retrieved-example IDs

No free-form hidden decision data should be required by the UI.

### 8. Prompt design

The model should receive:

- CCV role boundaries
- current policies
- exact verified account evidence
- relevant prior thread context
- examples of Sergio-approved replies
- strict no-guarantee rules
- output schema

Do not send the entire support corpus every time.

### 9. Draft provenance

Every saved draft should record:

- model/provider/version
- policy version IDs
- evidence IDs
- retrieved example IDs
- input message ID
- generation timestamp
- resulting classification/confidence

This makes later audits and evals possible.

### 10. Feedback loop

When Serg edits and sends a draft:

- preserve original draft
- preserve final sent reply
- mark approved unchanged / approved edited / rejected
- make final approved reply eligible for future retrieval

Do not automatically treat rejected drafts as good examples.

## Storage

Prefer D1 for support workflow state and metadata.

If semantic retrieval requires a dedicated index, keep D1 IDs as the authoritative record keys.

Avoid putting sensitive conversation data in browser localStorage.

## Security/privacy

- server-side model keys only
- redact secrets from logs
- never send wallet secrets, OTPs, access tokens, or provider auth tokens to the model
- keep tenant/account boundaries explicit
- conversation retrieval must be account-scoped
- support examples from one tenant must never appear in another tenant's prompt

## Evaluations

Build a fixture set from sanitized historical support cases.

Cover:

- greetings
- withdrawals
- low rewards
- good uptime but low rewards
- no tasks
- missing rewards
- failed withdrawal
- attestation
- login
- bind/rebind
- account-specific issues
- frustration
- prior guidance already given
- follow-up questions that require thread memory

Evaluate:

- policy correctness
- no unsupported guarantees
- correct CCV/Unetwork ownership
- escalation decision
- tone
- whether previous guidance is repeated unnecessarily

## Non-goals

Do not add:

- scheduled scanning
- automatic sending
- TypeSafe gating
- unattended provider auth
- browser ChatGPT bridge

## Acceptance criteria

PR #17 is complete when:

- NodeHub can generate a context-rich support draft without ChatGPT.com being open.
- The draft can explain which policy/evidence/examples informed it.
- Conversation history materially affects follow-up replies.
- Approved Sergio replies can improve future drafts.
- All context is tenant-scoped, versioned, and auditable.

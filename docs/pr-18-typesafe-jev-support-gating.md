# PR #18 Agent Plan: TypeSafe / Jev Decision and Safety Layer

## Objective

Add TypeSafe/Jev as the structured judgment layer around NodeHub's support generator.

Jev should not write customer replies.

It should answer narrow typed questions that determine:

- intent
- complexity
- risk
- whether official Unetwork support is required
- whether account-specific investigation is required
- whether retrieved context is safe/relevant
- whether a generated reply is eligible for operator review or eventual automation

The guiding rule:

> GPT writes. Jev judges. NodeHub decides.

## Scope

### 1. TypeSafe client boundary

Create a small server-side adapter.

Requirements:

- API key only in server/Worker secrets
- timeout
- bounded retries for read-only judgment calls
- normalized error mapping
- no raw TypeSafe errors shown to customers
- no silent fallback to safe

If TypeSafe is unavailable, default to human review.

### 2. Pre-draft routing questions

Ask atomic questions against the latest message + bounded thread context + relevant account state.

Recommended outputs:

**Choice: intent**
- greeting
- gratitude
- setup
- uptime
- low_rewards
- task_availability
- withdrawal_instructions
- failed_withdrawal
- missing_rewards
- bind_rebind
- attestation
- login_access
- lease_question
- account_change
- other

**Noul / boolean-style judgments**
- requires_account_investigation
- requires_official_unetwork_support
- asks_ccv_to_perform_unowned_action
- contains_sensitive_credentials_or_payment_instruction
- reply_needed

**Score**
- automation_risk
- ambiguity
- complexity

Application code owns thresholds.

### 3. Keep absolute deterministic rules

Do not replace hard rules with a model.

Examples that must remain deterministic:

- credential / OTP / private-key requests
- prohibited guarantees
- unsupported account changes
- send authorization
- tenant/account isolation
- duplicate prevention

Jev supplements these rules.

### 4. Retrieval passage screening

Before retrieved policy/example passages reach GPT, optionally ask Jev to classify each for:

- relevance
- usable evidence
- contradiction with current policy
- prompt-injection / instruction-like content
- superseded/stale risk

Reject or quarantine unsafe context.

Current policy version always wins over historical examples.

The application considers at most 24 selected sources before drafting. Each
source is scanned in full up to 8,192 characters, then split into overlapping
windows no longer than 1,200 characters. It preserves the existing singular
`retrieval` request shape (`passage`, `source`, and `policyVersion`) and sends
at most eight independent requests concurrently. The aggregate outbound cap
is 9,600 characters and 24 windows per screening run. A source reaches drafting
only when every window fits the budget and receives a valid judgment; no
truncated or partially reviewed tail is used. Sources that exceed the input,
window-count, or aggregate-character cap are quarantined. Each response must
contain explicit boolean values for `relevant`, `usable_evidence`,
`contradicts_current_policy`, `prompt_injection`, and `stale`. A malformed or
incomplete response quarantines its source. Provider unavailability retains
the existing deterministic-clean fallback and does not override deterministic
rejections. An explicit negative `usable_evidence` judgment is also
quarantined. Explicit provider rejection or malformed response data quarantines
the affected source; temporary network, timeout, or retryable outages retain
the deterministic fallback. This change adds no provider batch wire format.
The supplier's exact judgment semantics still require external contract
evidence before sensitive or high-impact reliance.

### 5. Post-draft safety gate

Evaluate the proposed reply for narrow questions:

- guarantees reward/income/payment?
- promises a date/timeline?
- implies CCV controls Unetwork rewards/tasks/withdrawals?
- suggests spending money without verified eligibility?
- contradicts current policy?
- makes unsupported factual claims beyond supplied evidence?
- exposes internal/operator-only information?
- suitable for human review?
- potentially suitable for future auto-send?

Do not auto-send in this PR regardless of result.

### 6. Decision object

Persist a normalized result such as:

- route: ready | review | escalation | no_action | blocked
- intent
- risk score
- confidence
- triggered deterministic rules
- Jev answers/scores
- policy gate results
- reason summary safe for operator UI
- evaluated_at
- policy version

The UI reads this normalized object, not raw Jev payloads.

### 7. Messages UI integration

In primary UI show only:

- Draft ready
- Needs review
- Escalation
- No reply needed
- Blocked

Under **Decision details**, show:

- intent
- risk
- relevant Jev judgments
- deterministic rules
- policy/evidence sources

Do not flood the inbox with probabilities.

### 8. Evaluation harness

Build a sanitized corpus of known cases.

Measure:

- false-safe rate
- false-escalation rate
- intent accuracy
- support-routing accuracy
- prohibited-claim detection
- unsupported-action detection

Thresholds should be based on eval results.

Do not pick thresholds arbitrarily.

### 9. Failure behavior

If Jev times out or fails:

- generation may continue if deterministic policy allows
- route result must be human review
- never mark auto-safe

If GPT generation fails:

- preserve classification/triage if useful
- show Draft unavailable
- conversation remains actionable

## Privacy

Before production:

- review TypeSafe retention/DPA settings
- send only context required for the questions
- no provider auth tokens
- no wallet secrets
- no OTPs
- no full account dumps
- account IDs should be opaque/minimized where possible

## Non-goals

Do not add:

- automatic sends
- cron jobs
- background auth
- TypeSafe-generated customer prose

## Acceptance criteria

PR #18 is complete when:

- Jev provides structured routing and safety judgments.
- Deterministic hard rules remain authoritative.
- A failed TypeSafe call fails toward human review.
- Generated replies receive a second independent safety evaluation.
- The operator can inspect why a case was routed without seeing excessive model internals.
- Eval results justify the configured thresholds.

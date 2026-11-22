# PR #19 Agent Plan: Manual Account-Wide Scan, Triage, and Respond Pipeline

## Objective

Add one manual **Scan messages** action that processes unread support work across the account, not just the currently returned provider license page.

This is the first scalable operational version of the Support Inbox.

No scheduled/background scanning yet.

The guiding rule:

> One click should discover the work, prepare what can be prepared, and leave only real decisions for the operator.

## Critical boundary

The scan runs only while the operator has a valid interactive NodeHub session.

Do not add unattended provider authorization.

Do not extend session TTL solely for this feature.

Do not create cron triggers.

## Scope

### 1. Account-wide unread discovery

Research and use the best verified provider path available for discovering unread conversations.

Do not derive unread inbox by blindly scanning every license if a provider messaging summary route can safely identify candidates.

If provider APIs cannot prove complete account-wide unread discovery, represent coverage honestly.

The result must include:

- conversation/license identity
- unread count where returned
- latest activity
- conversation ID / provider reference
- discovery coverage state

### 2. Scan run model

Persist a scan run in D1:

- run ID
- account/tenant ID
- started_by
- started_at
- completed_at
- state
- coverage
- candidate count
- processed count
- draft count
- review count
- escalation count
- no-action count
- failure count

Only one active scan per account unless explicitly proven safe otherwise.

### 3. Deduplication

Use provider message IDs + conversation identity.

Do not regenerate a response for an inbound message already successfully processed unless:

- operator requests Regenerate
- policy version materially changed and operator explicitly refreshes
- prior attempt failed/incomplete

### 4. Work queue

For each unread candidate:

1. acquire item/run lock
2. load full required conversation context
3. update/retrieve thread summary
4. classify/risk route
5. fetch relevant live evidence
6. retrieve policy + approved examples
7. screen retrieved context
8. generate draft when allowed
9. post-draft safety gate
10. persist normalized result

Bound concurrency.

Avoid request storms against Unetwork, OpenAI, or TypeSafe.

### 5. Progressive UI

The Scan messages button should immediately show progress.

Example:

Scanning 24 conversations · 9 processed · 4 drafts ready · 2 need review

Results should stream/refresh into the inbox as they complete.

Do not make the user wait for the entire run before seeing the first useful draft.

Allow leaving the Messages page while the server-side run continues only if the runtime architecture safely supports the in-flight request/job. If not, keep behavior explicit and do not pretend it is background work.

### 6. Run recovery

If the browser reloads:

- show the persisted last scan state
- do not duplicate already completed items
- allow Retry failed
- allow Rescan new unread

Ambiguous external requests must not be automatically repeated when duplicate effects are possible.

### 7. Review workflow

After scan:

**Needs you**
- high-risk
- escalation
- missing context
- TypeSafe unavailable
- policy conflict
- generation failed

**Drafts ready**
- generated
- passed deterministic + Jev output gate
- still requires operator send

**Waiting**
- latest message already from operator
- no reply needed

Operator can:

- edit draft
- send
- discard
- regenerate
- mark resolved/no reply

No auto-send.

### 8. Sending

Reuse the existing preview -> confirm -> readback messaging contract.

Before sending:

- revalidate conversation/lease target
- ensure inbound message has not changed in a way that invalidates draft
- bind confirmation to exact body + target
- read back send

If a newer inbound message arrives after draft generation, flag draft as stale.

### 9. Scalability

Test:

- 10 unread
- 100 unread
- large account with thousands of leased licenses but few unread
- provider partial failures
- one slow conversation
- OpenAI failures
- TypeSafe failures

The scan should scale with unread work, not blindly with total inventory whenever possible.

### 10. Observability

Record:

- scan duration
- discovery coverage
- per-stage latency
- model/token usage where allowed
- TypeSafe latency
- provider read counts
- draft outcomes
- send outcomes
- operator edits

Do not log full sensitive message bodies into ordinary logs.

### 11. Operator metrics

Add only a compact support activity view:

- unread discovered
- drafts prepared
- needs review
- sent after review
- average scan duration

Do not turn Messages into an analytics dashboard.

### 12. Manual scan affordances

Header:

- **Scan messages**
- last successful scan time
- current run status
- optional retry failed count

Do not require the operator to click prepare replies again after scanning. Scan already means discover + triage + prepare.

### 13. Provider auth

Explicitly document:

- this run requires an active interactive NodeHub session
- provider refresh may occur through the existing session path
- scheduled scanning is blocked on a separately verified background authorization design

## Non-goals

Do not implement:

- twice-daily cron
- background provider grant
- auto-send
- team assignment
- SLA paging

## Acceptance criteria

PR #19 is complete when:

- one button finds unread work across the account to the maximum verified coverage.
- results are deduplicated and persisted.
- safe drafts appear without a second preparation step.
- risky/uncertain cases route to Needs you.
- sends still require operator action and verified readback.
- large accounts with few unread messages do not require manually browsing license pages.
- reload/retry does not generate duplicate work.
- coverage limitations are truthful.

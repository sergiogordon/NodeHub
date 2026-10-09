# Private beta workflow testing

> Superseded: the runtime simulation APIs and workspace navigation described
> below have been removed from the real beta repair. This document records the
> earlier, rejected simulation approach. It is not an instruction for the
> current beta. Current beta uses native account workspaces; unavailable paid
> replies and automation are explicitly reported as disconnected. See
> [the real owner capability plan](real-beta-owner-capability.md) for the
> remaining canonical credential, allowance and scheduling work.

These three workflows use fixed synthetic data and an encrypted, account-scoped
`beta_workflow_tests` record. They are available only to the authenticated account
owner in the private beta deployment. Production has no test route or enabled UI.
The exact-IP, upstream read-only, cron and queue protections remain in force.
No transport, credentials, recipients or provider data can be supplied to a simulator.

## Where to test

Open Community Manager, Settings → Scheduled Automation, or Insights → Reward
review in private beta. Each opens the same Beta workflow testing workspace at
the relevant test. The three tabs share saved test state, and reset clears only
the selected synthetic workflow. Sign-in and terms/privacy choices remain the
owner's actions; synthetic tests do not create consent or Google permission.

## Community delivery

Plan the fixed sample audience, inspect eligible and suppressed recipients, and
approve or reject a draft. Mute and support holds are checked again immediately
before simulated delivery. Simulate delivery success, known failure or unknown
outcome. Success records a local receipt; an unknown outcome remains held and
cannot be resent. Advance the test clock to exercise cooldowns. No actual
message, AI inference, private-knowledge publication or scheduled job occurs.

## Scheduled triage

Reconnect the synthetic owner and explicitly enable the 08:00/20:00 UTC sample
schedule. Advance only the bounded test clock and press the due-run button.
Test complete coverage, partial coverage, failure, expiry and explicit bounded
retry. Missing conversations remain not evaluated. There is no live provider
reconnection, background timer, cron or queue delivery. Real scheduling stays
unchanged.

## Reward verification

Run mock review on fixed license/day records, including missing uptime, unknown
owner attribution and pending-only amounts. Review a mock case, prepare a draft
addressed to `example.invalid`, record its review, and revise provisional
evidence. Changed evidence makes prior drafts stale. No reward claim, payout,
email or provider certification occurs. `REWARD_REVIEW_PROVIDER_SEMANTICS_VERIFIED`
remains false. [Source investigation](beta-reward-semantics-evidence.md) records
the unresolved owner-share, UTC, pending and settlement contract questions.

## Persistence and release

Migration0026 creates only the new synthetic-state table; no consent or account
backfill is performed. Take a beta D1 recovery bookmark before applying it.
State uses AES-GCM with account and revision authenticated as additional data.
Compare-and-swap revisions prevent stale overwrites; bounded mutation receipts
make an interrupted response safe to replay. Refresh shows current saved state.
Client-supplied tenant selectors, raw state, recipients and destinations are
rejected.

The release owner verifies the exact reviewed artifact, applies the migration
only to isolated beta, uploads without rebundling, checks binding/secret names,
and promotes only that beta UUID. A new source SHA and manifest digest supersede
the previous beta acceptance target. Production remains gated on Sergio's
personal acceptance of that exact new artifact and separate migration review.

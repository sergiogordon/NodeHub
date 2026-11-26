# WP1 queue hardening rollout

## Summary

This work adds a pre-dispatch delivery cap, deduplicated queue sends, a platform delivery limit, invocation budgets, stale-claim recovery, claim-safe dead-letter marking, idle ready-lease handoff and cron step isolation. The handoff uses the exact generation 360 boundary and requires explicit opt-in. Review the implementation and verification status before release.

## Regression tests

- Delivery 10 bypasses processing (bug: post-process cap skipped when the run is killed).
- DLQ failure retries delivery 10 and acknowledges later deliveries (bug: poison message loops or is lost at the platform cap).
- Dead-letter redelivery reuses its key (bug: duplicate dead-letter records).
- Continuation redelivery reuses its key (bug: chain fork after a lost ack).
- Missing count is recorded (bug: silent cap bypass).
- Opaque continuation IDs are hashed (bug: an opaque message ID crashes the continuation send).
- Queue config has a delivery cap in both sources (bug: no platform backstop when consume never runs).

- Queue budget defaults and clamps (bug: an unsafe or absent budget when the env var is missing).
- Issuance can finish before another candidate starts (bug: a 300s kill mid-issuance).
- Run abort applies only to provider reads (bug: an aborted create left uncertain or quarantined).
- Deadline checkpoints completed licenses and retries without progress (bug: a reschedule with zero progress).
- Sweep re-drives expired claims without touching live claims (bug: a stuck running row is never re-driven, or a live claim is clobbered).
- Dead-letter marking fences claims and terminates repeated poison work (bug: poison reward work re-driven forever).
- Idle generation 360 hands off and cron claims once (bug: an unbounded chain pinned to an old build).
- Handoff requires opt-in and an idle hop (bug: a chain stalls because cron never re-signals it).
- A failed earlier cron step does not skip inventory pickup (bug: a failing cron step skips ready-lease pickup).

Existing Vercel runtime and config tests were updated for the new delivery logs, the delivery count in DLQ failure logs, and the trigger configuration.

## Prerequisites

Each step requires Serg's separate explicit OK: merge, deploy or promotion, environment changes, production tests, and drain.

## Rollout

1. In preview, confirm the queue trigger accepts `maxDeliveries` and run synthetic two-build handoff checks.
2. After Serg merges, a Vercel production build is created. Deployments do not reliably move the alias. With separate approval, run `vercel promote <new dpl> --scope sergiogordons-projects`, then verify `manage.unetworknodes.io` points to the new deployment using `vercel alias ls` or inspect.
3. Watch each deployment for timeouts, dead letters and their causes, handoff events, and cron step failures.

## Drain

Draining `dpl_AQEMkQNz` (the 1b21542 pinned chain, about 97% of deliveries) means deleting that deployment. This is irreversible and requires Serg's separate explicit OK. Work survives in the database: the ready-lease lease expires within five minutes and cron re-signals within one slot. Never delete `dpl_6wnou7kd`.

## Rollback

Primary: `vercel promote dpl_H8N1L5TkkohKZsR6WwSKSmXYEahD --scope sergiogordons-projects`. The secondary, last-resort deployment is `dpl_6wnou7kdGL5DM8CHC9y5YuMNCSi9`; it predates #229 and loses the broadcast reply filter and reopen routes. Do not delete it. Keep the PR A deployment alive while its pinned deliveries settle; pending work remains in the database.

The seven-day validation window starts after the drain, not at merge.

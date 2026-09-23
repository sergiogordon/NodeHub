# Scheduled message triage coverage

The first production manual trigger of the scheduled triage path on 2026-09-23
proved that Cron/Queue/D1 work executed, but account-wide conversation discovery
exceeded the provider's response-size limit. The source scan recorded
`coverage_state=unavailable` and `PROVIDER_RESPONSE_TOO_LARGE`, with zero
candidates and zero drafts. The automation run incorrectly said `completed`.
It did **not** establish that the inbox was clear.

The follow-up changes use the provider's table-valued conversation RPC with a
small projection, an unread filter, and a four-row keyset page plus one
sentinel. The provider cursor lives in D1 on the work item; Queue payloads still
contain only the work ID. Each delivery rechecks the current authorized tenant
session, scans a bounded page, and queues the next page until the unread walk
ends. A missing, invalid, or oversized provider page now produces incomplete
coverage rather than a successful run. A new message in the same conversation
gets a distinct fallback dedupe key when the provider omits a message ID.

Migrations `0013_automation_message_cursor.sql` and
`0014_correct_incomplete_message_scans.sql` were applied separately to staging
and production before the Worker release. The repair changed three production
source scans with unavailable coverage from `completed` to `failed` and the
associated automation run from `completed` to `failed`; a read-only check then
found zero source scans still marked completed with incomplete coverage.

The staging wallet-signed acceptance must now start a throwaway-account message
triage run, wait for its Queue completion, and confirm that the source scan's
coverage is complete. This verifies the live filtered RPC and Queue path
before the production deployment. No acceptance step sends a message.

The first staging run completed the Queue work with complete D1 source coverage,
but its acceptance lookup returned `MESSAGE_SCAN_RUN_NOT_FOUND` from a warm
Worker isolate. A targeted D1 read-through fixed stale isolates, but the next
staging run exposed a second ordering gap: the automation run became completed
before the scan adapter flushed its buffered source row. The same signed-in
lookup succeeded shortly afterward. The Queue worker now awaits the source
scan flush before publishing automation completion. Tests cover both the
two-isolate read-through and this commit-order boundary.

A production run then advanced through several pages but one Queue invocation
stopped before finishing its source scan, leaving a durable `running` scan row.
Subsequent work attempts reported `MESSAGE_SCAN_ALREADY_RUNNING` and did not
claim success. The Worker now retires only a scheduled scan whose D1 update is
older than two minutes and whose tenant has no unexpired running work claim;
it preserves the cursor so the page can be retried. Queue delivery is limited
to one work item per invocation, and each unread page contains at most four
candidates so provider reads remain bounded.

PR #21 passed repository verification and staging wallet-signed acceptance
(46/46 checks) and deployed to production on 2026-09-23. A fresh signed-in
production manual triage run completed 25 source pages, processed 61 unread
conversations, and ended with zero page failures and `coverage_state=complete`.
The signed-in Settings UI showed **Inbox triage completed**, with the
twice-daily opt-in still enabled. Read-only production D1 checks found zero
completed source scans with incomplete coverage and zero scheduled scans stuck
in `running`. The abandoned earlier source scan was marked
`MESSAGE_SCAN_INTERRUPTED`; it was not presented as a completed inbox sweep.

# License Pass bulk create and revoke

The server exposes two POST routes:

- `/api/license-pass/admin/bulk-create` uses the existing admin-tools owner
  session and same-origin checks. Its JSON body contains `ids`, `widgetId`,
  `idempotencyKey`, and optional `dryRun`.
- `/api/operator/license-pass/bulk-revoke` uses the scoped operator revoke
  capability from the existing operator route. Its JSON body contains `ids`,
  `reason`, `idempotencyKey`, optional `targetKind` (`license` or `lead`), and
  optional `dryRun`. The server resolves the tenant and owner from durable
  reservation data; the request does not choose an owner.

Create follows the browser owner boundary because it adds stock to an owner's
pass. Revoke follows the operator boundary because an operator can address
reservations independently of a browser session. The operator endpoint does
not grant browser CORS access. IDs are explicitly supplied and checked using
fresh per-license reads; the bulk paths do not enumerate `licenses_get_all_ids`.

`dryRun` defaults to true. Execution requires `dryRun: false` and
`NODEHUB_LICENSE_PASS_BULK_ENABLED=1`, in addition to the existing issuing or
operator-revoke gates, live mutation gate, freeze, owner checks, and durable
storage. Both `NODEHUB_LICENSE_PASS_BULK_ENABLED` and
`NODEHUB_LICENSE_PASS_BULK_RPC_ENABLED` default off. Neither is set by the
repository's production configuration.

With the RPC flag off, the runners loop through the existing single-license
RPCs. With it on, guarded create and revoke coordinate per-item durable fences
and send up to three IDs per bulk RPC. `NODEHUB_LICENSE_PASS_BULK_BATCH_SIZE`
can lower the runner group size and is capped at 10; the RPC group is further
capped at three. Create separates items with different saved terms into
separate RPCs. Each item is revalidated inside the paced dispatch. Create
requires attributable readback; revoke retains each lock through its existing
attribution and delayed confirmations. A failure before a participant joins
cannot leave its peers waiting for that participant.

The create contract is documented in `license-pass-bulk-prepared.md`. The
source-observed bulk-end body contains `license_ids`, and its rows contain
`license_id`, `success`, and `error`. The bulk-end contract is bundle-derived
and has not been live-tested. Missing, empty, malformed, null, or timed-out
responses do not establish success. Ambiguous writes remain quarantined and are
not retried automatically. A 429 honors Retry-After and quarantines affected
items before subsequent work. Revoke confirmation does not establish that a
previous code will be rejected by the provider's claim endpoint.

Results preserve submission order and include an `id` and one of `created`,
`revoked`, `refused`, `unknown_retry`, or `skipped` with a reason. Provider
lease codes are never returned or logged. Each item is audited and fenced
before dispatch; repeated keys replay the stored result instead of dispatching
again. The revoke path also uses its existing operator audit and idempotency
protections.

A durable per-tenant fence is shared by bulk and admin-alias writes. It is held
through final preflight and the provider request, and the next write is delayed
at least two seconds after completion; 429 can extend that delay. A process
interruption can strand the fence. It does not expire automatically, because
the provider may have received the write. An operator must investigate the
uncertain operation and confirm no write remains in flight before arranging a
controlled storage repair. No automatic retry or fence reset is performed.

Migration `0062_license_pass_bulk_item_ledger.sql` is additive and has not
been applied to a deployed database. **DO NOT MERGE/DEPLOY.**

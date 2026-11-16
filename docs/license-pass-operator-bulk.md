# License Pass operator bulk work (not yet exposed)

The operator bulk runners are internal and are not HTTP endpoints. Do not
merge or deploy this work until route authentication, per-item audit and
idempotency, and end-to-end tests are complete.

`NODEHUB_LICENSE_PASS_BULK_ENABLED` defaults off. Execution also requires the
existing create or revoke gates. `NODEHUB_LICENSE_PASS_BULK_RPC_ENABLED` defaults
off; with it off the runners use the existing single-license provider RPCs.
With it on, the hardened create and safe revoke paths currently send a
single license in each bulk RPC. The create contract is documented in
`license-pass-bulk-prepared.md`. The source-observed bulk-end request uses
`license_ids` and returns rows with `license_id`, `success`, and `error`;
independent safe-revoke readbacks remain required. Missing, malformed, or null
responses do not establish success. The RPC adapter does not yet combine
multiple independently locked targets into one request.

The write pacer shares the durable per-tenant schedule with admin alias
writes, with at least two seconds between writes and Retry-After deferral on
429. `NODEHUB_LICENSE_PASS_BULK_BATCH_SIZE` is capped at 10; this limits
runner groups, not a multi-license RPC. No response or audit should contain a
lease code. An ambiguous write stays quarantined and is not automatically
retried.

Migration `0062_license_pass_bulk_item_ledger.sql` adds the item ledger; it
has not been applied to a deployed database. Pending keys are permanent fences
because a process can fail after dispatch. The internal audited-create wrapper
uses the ledger, but route integration and complete replay coverage remain
unfinished. Revoke already uses the operator revoke audit and idempotency path;
a bulk route must also audit skipped and refused items.

The planned create route must use the same authenticated owner and same-origin
checks as the existing admin tools. The planned revoke route must use the
operator revoke token and route boundary, because it can resolve operator
requests independently of a browser owner session. Neither route has been
implemented yet. Both must default to dry-run and require `dryRun: false`, the
bulk execution flag, and all existing action-specific write gates to execute.

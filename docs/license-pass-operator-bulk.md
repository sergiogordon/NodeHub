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

With the RPC flag off, the runners use the existing single-license RPCs. With
it on, guarded create and revoke use the corresponding bulk RPC with one
license per call. This deliberately retains the existing per-item locks,
attribution, fresh pre-dispatch checks, and readbacks; it does not combine
multiple independently locked items into one provider request. The create
contract is documented in `license-pass-bulk-prepared.md`. The source-observed
bulk-end body contains `license_ids`, and its rows contain `license_id`,
`success`, and `error`. The bulk-end contract is bundle-derived and has not
been live-tested. Missing, empty, malformed, null, or timed-out responses do
not establish success; ambiguous writes remain quarantined and are not
retried automatically.

`createLockedBulkRpcBatch` is an internal coordination building block tested
with fake multi-row responses. It is not connected to either route. Its caller
must retain each item's durable fence until settlement, revalidate every item
inside the paced dispatch, and signal participants that exit before enqueueing.
Route integration must preserve those guarantees before it can replace the
current singleton requests.

The current pacing reservation precedes the final provider reads. If those
reads outlast the reserved interval, another isolate can reserve a later slot
before the first request reaches the provider. Strict spacing between actual
egress times under that race is not yet established; coordinated dispatch
must close that gap as well.

Results preserve submission order and include an `id` and one of `created`,
`revoked`, `refused`, `unknown_retry`, or `skipped` with a reason. Provider
lease codes are never returned or logged. The per-item key fence and audit
record are durable, and an interrupted attempt does not become eligible for a
second dispatch. The revoke path also uses its existing operator audit and
replay protections. `NODEHUB_LICENSE_PASS_BULK_BATCH_SIZE` caps runner groups
at 10. The shared per-tenant durable write schedule reserves slots at least two
seconds apart and honors Retry-After on 429 responses, subject to the egress
timing limitation above.

Migration `0062_license_pass_bulk_item_ledger.sql` is additive and has not
been applied to a deployed database. A deployment must not enable these flags
until the migration, provider behavior, and operational rollout have been
separately reviewed. **DO NOT MERGE/DEPLOY.**

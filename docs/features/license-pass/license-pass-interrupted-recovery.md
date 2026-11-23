# Interrupted License Pass activation recovery

This patch descends from exact production `8f20c45ec6c1449cef82982dfa52c4ad4dac4b77`. It does not enable issuance, change admission limits, rotate a token, migrate schema or promote the general-use candidate.

A reservation whose `updatedAt` is later than `createdAt` has crossed activation CAS. A queued provider job is not evidence that provider creation was unattempted. The owner may reconcile only after the existing eight-minute activation grace period; fresh and unstarted reservations remain ineligible.

`quarantineInterruptedReservation` uses one transaction with tenant, reservation, observed timestamp, pool and allocation predicates. It releases the local reservation into the existing quarantine representation (disabled pool plus ambiguous allocation), marks its queued job refused, and retains the reservation, original claim hash, admission count and inventory exclusion. It never returns the license to stock. Concurrent activation settlement or another recovery wins the CAS, never both.

The existing reconciliation implementation then reads the selected provider lease. It never calls provider settings or create. Confirmed matching readback settles the original encrypted reservation and allocation. Missing/unverified readback remains ambiguous and excluded. A later readback can settle that same admission. Existing original-key frozen recovery returns only a settled result.

Every provider command checks the activation marker as the final awaited operation before dispatch. Configuration reads therefore cannot suspend between that check and dispatch. A command already dispatched may finish after quarantine; no duplicate create is authorized. A late original settlement cannot erase a reconciled code or downgrade an issued allocation.

Owner Activity advertises server-derived `canReconcile` for stale in-flight reservations, using the existing Reconcile control. Authorization, exact tenant/license/pass policy and expired-pilot recovery guards remain server enforced.

## Release and acceptance

Keep the live pass paused and `NODEHUB_LICENSE_PASS_ISSUING=0` during upload, deployment and reconciliation. Preserve the live five pilot pins, expiry, storage secret, service bindings, D1 bindings, cron, queues, ingress and feature flags. Build the existing `server/owner-manual-production-worker.mjs` entrypoint, retaining its named RPC exports. Do not use the checked-in Wrangler environment as a replacement for fresh live metadata.

After exact-source review and validation, deploy a sealed package derived from fresh sanitized live configuration. The sole browser operator refreshes Activity and invokes Reconcile once for the existing admission. Verify the resulting allocation, pool, encrypted-code presence and zero additional admissions; do not expose code/token values. An ambiguous outcome is not permission to create again. CCV retains the original durable key and performs result recovery only after NodeHub confirms assignment.

A 90-second CCV request allowance aligns with the existing widget relay; 120 seconds for its route provides response-processing headroom. These are bounded client budgets, not a guarantee of server maximum latency and not proof that the previous failure was a timeout. No automatic retries or key rotation are introduced.

## Live audit inventory drift

The complete 85-asset public portal scan on October 13 discovered four new invoice RPC literals. They are recorded only in the existing disabled source inventory, all conservatively classified `write-unknown`, with regression coverage. No endpoint is enabled, invoked, trusted or exposed. The supplemental source graph binds this observation-only change to exact production8f20.

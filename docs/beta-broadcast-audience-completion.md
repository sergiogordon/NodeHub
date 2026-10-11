# Beta Broadcast audience completion candidate

This candidate starts from deployed beta source `8ffe9dc368d1e500b39cb9edb829e1e96243bdfb`. Production source `0a663ea8a7236732b5beb278027b2b4768cee699` and the original combined sealed package remain intact. No deploy, remote migration, testing resume, model invocation or customer message is part of this repair.

## Defect and separate gates

The deployed Broadcast resolver checks only the first 25 bound/leased licenses. Refresh repeats that slice. The observed real account checked 25/3345 and selected 6, so its audience could never become complete. That is a completion defect in the user flow, even though the per-invocation bound protects the Worker.

Provider Broadcast delivery is independently and deliberately disabled: `sendImplemented=false` and `liveAccepted=false`. The beta testing pause separately blocks new paid draft preparation with `OWNER_BETA_PAUSED`; it does not freeze the inbox or saved draft reads. License Pass freeze applies only to License Pass writes. None of these gates is removed here.

## Completed flow

The existing client follows server-issued continuations automatically until every candidate is classified. Each invocation checks at most 25 candidates, with concurrency 4. The server derives all candidates, selects one eligible representative per operator across all pages, and publishes only owned license IDs/aliases and aggregate counts. Provider participant and lease IDs remain private.

Encrypted D1 pages and metadata bind the walk to tenant, subject, durable session proof and inventory fingerprint. CAS and an expiring claim admit one continuation. Stale completions cannot overwrite a successor or leave an orphan page. Replaying an already completed continuation reads its saved result without repeating eligibility requests. Earlier metadata reads exclude concurrently committed later pages.

Inventory changes, opt-out, session replacement, storage corruption, unknown cursor, expired snapshot, unresolved targets or client non-progress block complete review. The client cancels on navigation/audience changes and never presents a partial audience as complete. Bounds: 10000 candidates, 16 retained checks per session, 30-minute server retention, 20-minute client deadline and 5-minute freshness for a completed review snapshot. These bounds fail explicitly rather than silently narrowing the audience.

Text review references the complete server snapshot and rechecks account consent, session and inventory. Individual eligibility is the captured walk result, not an instantaneous new sweep of thousands of RPCs. UI copy describes that boundary and requests refresh when eligibility changes. Delivery remains unavailable even in final confirmation. A future accepted send implementation must revalidate current lease/recipient consent and provide durable delivery/idempotency semantics; it cannot use this snapshot alone as dispatch authority.

Large reviews retain a snapshot reference instead of thousands of IDs in each in-memory review. Existing short-lived confirmation state is retained; no live delivery acceptance is inferred from a successful preview.

## Local evidence

`server/broadcast-audience-walk.test.mjs` uses actual SQLite and independent service instances for 3345 candidates/134 pages, 29 synthetic unique operators, cross-page deduplication, lost-response replay, concurrent claims, scope changes, inventory drift, stale reviews, unresolved targets, encryption/tamper checks, cancellation, non-progress and expired-claim fencing.

`scripts/broadcast-audience-workerd-check.mjs` runs actual local workerd/D1 with a second synthetic provider Worker and blocks external egress. It resolves 3345 candidates/134 requests, with at most 27 provider reads per invocation, and successfully reviews the completed snapshot. Its elapsed timings are local wall time; they do not prove live Free-plan CPU headroom or provider latency.

`scripts/broadcast-audience-walk-browser-check.mjs` uses the real UI/client/server and SQLite, with all external origins blocked. It checks automatic selection, exact text, disabled final delivery, refresh invalidation, error/empty handling, cancellation and responsive 375/768/1280/1440 widths. `scripts/message-draft-batch-browser-check.mjs` now matches the automatic four-item queue, retaining edits, approval boundaries, stale-input handling, simulated uncertain transport, cancellation and late-response races. It verifies that deliberate pause blocks new preparation while saved drafts remain readable. All model and send responses in that harness are synthetic.

Cloudflare's [D1 limits](https://developers.cloudflare.com/d1/platform/limits/) and [Worker limits](https://developers.cloudflare.com/workers/platform/limits/) justify bounded requests. Local workerd evidence proves runtime semantics, not live platform throughput.

## Release handoff

1. Review the candidate diff and exact source/tree and retain the original beta source/package. No production cherry-pick or feature promotion is included.
2. Review and apply only `0036_broadcast_audience_walk.sql` to the isolated beta database in a separately authorized action. It adds two read-checkpoint tables and an expiry index; it does not modify existing pass, queue, license or testing rows. Retain the target recovery bookmark and full existing ledger/row preservation evidence. Do not apply the whole migration directory or production schema.
3. Reseal a beta-only Worker/assets package from this source, preserving current beta bindings, public network policy, disabled preview URLs, WAF protections, License Pass freeze and testing pause. The previous sealed package cannot be relabeled as this candidate.
4. Obtain the exact beta release acceptance and source/digest gate. Then perform read-only actual audience resolution and verify full coverage/counts, text review and the disabled delivery gate. Do not scan, generate paid drafts or send customer broadcasts as verification.
5. If local/real runtime or provider limits fail, retain the old beta Worker and leave the new schema additive. Restoring code needs no destructive checkpoint-table drop. No rollout or recovery execution is claimed by this document.

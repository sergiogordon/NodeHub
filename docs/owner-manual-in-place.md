# Owner manual drafting inside the existing production key boundary

This candidate removes the operator storage-key transfer needed by the separate
broker. It adds `OwnerManualDraftApi` to the existing production Worker `nodehub`.
The production key remains in that Worker and is used there to read the existing
owner settings/knowledge and encrypt isolated manual results. No secret is
retrieved, copied, exported, entered, or installed elsewhere.

The default export is the exact existing production Worker handler object.
HTTP, cron, queue, existing flags, provider writes, OCR scope/caps, and frontend
are preserved. A small production support-run adapter guard prevents private
beta results from entering production reads, recovery, review, or hydration.
The SQL quota count still includes every original and new reservation.

## Persistent grant changes requiring exact approval

| Worker | Proposed change | Authority |
| --- | --- | --- |
| `nodehub` | Add `BETA_PROOF_DB` → existing beta D1 `167f457a-fded-49a3-94ab-2d5b00b95869` | Read fresh owner/session/Terms audit metadata in reviewed code. A D1 binding itself is broader than a read-only database grant. |
| `nodehub` | Add `OWNER_MANUAL_BETA_CONTEXT` → `nodehub-staging#OwnerBetaContext` | Retrieve reviewed private beta knowledge. This existing platform entrypoint also exposes scheduler methods; the new production code calls only `snapshot`. |
| `nodehub` | Enable `OWNER_MANUAL_BETA_ENABLED=1` and add named `OwnerManualDraftApi` | Five methods only: status, create, get, feedback, copied. Existing canonical DB/key remain in production. |
| `nodehub-staging` | Connect `OWNER_BETA_API` → `nodehub#OwnerManualDraftApi` | Existing owner beta UI can request manual drafting using the canonical encrypted model credential and shared cumulative allowance. |

The approved old `nodehub-owner-beta-api` package is superseded for manual
drafting. That separate Worker stays private, keyless and disconnected; it is
not deleted or activated by this proposal. Its old approval does not authorize
this new in-production capability or the new connections above.

The production capability can spend from the existing owner allowance and read
its canonical support context. It is a persistent access change even though
there is no key transfer. Manual execution also shares production's Worker
resource and failure domain. A future change to trusted Worker code could use the
D1/service bindings more broadly. Approval must cover the exact source,
artifact digest and these connections. Nothing is deployed by preparing this
candidate.

## Runtime boundaries

Every operation verifies the fixed canonical owner from production membership,
the actual upstream subject/web3 wallet, the current active beta session and
native Terms audit. Google opt-out does not revoke already accepted native
Terms, but any proof revision change invalidates the pinned operation. Provider
bearers are transient; storage/model credentials never enter RPC responses or
transport errors. The beta key also stays in its existing beta Worker.

Creation hashes the verified beta account ID and caller request key into the
reserved `owner-manual-v1:` namespace before native idempotency lookup/claim.
Encrypted rows carry both a dedicated marker and verified beta account ID.
Beta reads/review/copy/parent recovery cannot access original production or
scheduled rows. Production cannot replay/read/review/recover private beta rows;
even an unmarked known-UUID UPSERT cannot overwrite their durable envelopes.
Public result scope uses beta identity and strips internal capability fields.

Generation preserves original settings, model, canonical knowledge, grounding,
approval fences and shared 50-run/$5 cumulative owner policy with 10 runs per
UTC day. Reservations never refill or refund after failure. An independent
private copy of the existing raw-response validation also rejects model replies
requesting credentials before display redaction. Existing production drafting
imports and behavior stay unchanged. Subjective tone flags can leave a safe,
grounded final draft usable with the existing honest owner warning.

Only allowlisted read-only Unity operations and bounded OpenAI response/token
calls are reachable from this manual capability. It has no send, scheduler,
cutover, generic SQL/URL, settings write, knowledge publish, OCR, queue or cron
method. The production context connection's additional scheduler methods do
not become reachable through it. Beta cron and consumers remain empty;
production scheduling remains unchanged. No migration, database restoration,
legacy job retirement or migration 0028 is part of this package.

## Evidence and rollout limits

Synthetic two-database tests cover native grounding/tone/unsafe outcomes,
encryption, session/Terms/settings/knowledge revocation, redirects, redacted
errors, reviewed copy-only feedback, duplicate/restart handling, cross-surface
known IDs, scheduled parents, beta account isolation, durable forged overwrite,
daily/cumulative caps and competing claims for the final shared slot. Real local
workerd verifies exact default-handler object identity, the five-method RPC
allowlist, reserved-property/scheduler denial and fail-closed disabled wiring.
A configured local workerd test also verifies enabled status through two real
D1 databases and a private snapshot RPC, then durable logout revocation, with
zero inference/reservations. It uses no real credential or external service.

The actual production bindings and live draft remain
unverified until approved release. After approval, recheck IP/WAF, exact live
production and beta versions/configs, outstanding work and current allowance.
Preserve production secret bindings through an existing-key version upload;
do not run a secret-put command. Connect the sealed artifacts in stages and
verify enabled private status without inference before one eligible live
Generate. Never send the customer reply. If session/Terms input or an eligible
unanswered thread is unavailable, stop that dependent test and report the
smallest required input; do not invent consent or a customer question.

Rollback disconnects beta's new API service and removes the new production
connections/flag while retaining this package's production run isolation guard.
The sealed `production-rollback-isolated.json` uses the same guarded bundle with
the new grants removed. Private reservations remain counted. The prior exact
production version may be restored only after a read-only check proves that
zero `owner-manual-v1:` reservations exist: its old adapter lacks the isolation
guard and could expose or recover private rows by a known UUID even after beta
is disconnected. Do not delete, replay, or refund reservations to allow rollback.

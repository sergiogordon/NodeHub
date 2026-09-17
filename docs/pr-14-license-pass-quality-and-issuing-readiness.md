# PR #14 Agent Plan: License Pass Lifecycle, Recovery, and Product Hardening

## Objective

Finish License Pass after PR #12 (pool configuration) and PR #13 (public lease-code issuance) by adding the operator lifecycle view, ambiguous-outcome recovery, operational controls, and the final product-quality pass.

This PR must build on the verified provider contract in `docs/provider-lease-code-contract.md` and must not invent unverified provider states.

The guiding rule:

> Make every issued code traceable operationally without ever exposing the code itself to the wrong place.

---

# Product outcome

After this PR, a UNO should be able to:

- configure a dispenser pool
- place a Request License experience on a website
- safely issue one provider lease code per request
- see which internal license was allocated
- understand whether an allocation is reserved, issued, ambiguous, failed-safe, or otherwise locally known
- stop new requests instantly
- remove licenses from a pool
- investigate ambiguous outcomes without causing a second provider create
- understand pool capacity and request history
- recover operationally when the provider or NodeHub has a partial failure

The public requester should receive only what they need to activate their leased license.

---

# Verified lifecycle boundaries

PR #15 proves:

- provider generation creates a persistent code-bearing lease record before any ULO/device claim
- the code is tied to the selected license through the license-scoped create/readback path
- provider revocation uses `licenses_end_license_lease`
- revocation endpoint name/body are source-verified, but successful live revocation/readback behavior has not yet been observed
- claim/bind transitions have not yet been safely captured
- code TTL/reuse/single-use behavior remains unknown

Therefore this PR must distinguish **NodeHub allocation state** from **provider claim/bind state**.

Do not label an issued code `claimed`, `bound`, `expired`, or `unused` unless a later verified read supports that state.

---

# Scope

## 1. Add an UNO-facing dispenser operations dashboard

License Pass should now have two clear modes or sections:

### Configure

Pool membership, terms, public integration, enable/disable.

### Activity

Recent public requests and internal allocation outcomes.

Activity rows should show safe operational fields such as:

- allocation ID
- created time
- masked/internal license reference for the UNO
- local state
- lease start/end observed from provider when available
- requested terms
- dispenser source
- safe error category

Never show the lease code in the activity list.

---

## 2. Define local allocation states clearly

Use a small explicit local state machine.

Recommended semantics:

- `reserved`: NodeHub owns the candidate lock; provider create not yet confirmed
- `issued`: provider readback confirmed a lease/code was created
- `failed_safe`: failure occurred before any possible provider create, or no lease was verified
- `ambiguous`: provider create may have happened and final authoritative state could not be resolved
- `released`: reservation was intentionally returned before provider create

Names may vary, but tests and UI copy must distinguish them.

Do not overload provider words such as `active` or `pending` when the provider's naming has not been verified.

---

## 3. Add ambiguous-allocation quarantine and recovery

An `ambiguous` allocation is not eligible for reuse.

Requirements:

- associated license remains quarantined from the public pool
- no automatic provider create retry
- admin activity view clearly marks `Needs investigation`
- operator can trigger a safe read-only reconciliation
- reconciliation may call authoritative provider readback for that same license

If reconciliation finds a code-bearing lease record:

- transition local state to `issued`
- do not expose the lease code in normal admin UI

If reconciliation proves no lease exists according to a verified no-lease readback contract:

- release the license back to the pool only when that no-lease behavior has been safely established

Until no-lease readback semantics are verified, fail closed.

---

## 4. Add dispenser kill switch and pool safety controls

The UNO needs immediate control over public issuance.

Support:

- enable/disable dispenser
- rotate public dispenser identifier if supported by architecture
- remove licenses from future allocation
- optionally cap daily issuance count at NodeHub level

Disabling the dispenser must:

- block new public requests
- not revoke already issued provider leases
- not destroy audit records

Pool removal must not mutate an already issued lease.

---

## 5. Add operational pool health

Show useful admin signals:

- configured licenses
- currently allocatable
- locally reserved
- issued
- ambiguous/quarantined
- recent successful requests
- recent failed-safe requests

Do not expose internal counts on the public request surface.

If current provider state is stale or unavailable, reflect uncertainty rather than presenting a false available count.

---

## 6. Add safe manual reconciliation

For one allocation/license at a time, allow an authenticated UNO to refresh authoritative provider lease readback.

Requirements:

- ownership check first
- no provider write
- one readback per operator action
- result updates local allocation state only when contract supports the conclusion
- code value must be discarded/redacted unless a narrowly approved secure recovery flow exists

This is primarily for ambiguous outcomes and support diagnostics.

---

## 7. Keep revocation behind a separate safety gate

PR #15 discovered the provider revocation RPC:

`licenses_end_license_lease`

But successful live revocation behavior and no-lease readback semantics remain unverified.

Therefore:

- do not expose a production `Revoke issued pass` button merely because the endpoint name is known
- keep any internal revocation adapter feature-gated and source-approved
- require a dedicated safe live validation before enabling it

If the repo later contains verified revocation success/readback evidence, implement it as a separate confirmed action with explicit irreversible confirmation and post-write readback.

---

## 8. Plan claim/bind observation without fabricating it

The product ultimately needs to know when a ULO claims the code and binds a device, but PR #15 did not establish that contract.

This PR should add the architectural seam for future claim observation, not a guessed state.

Document the next research experiment needed:

1. issue a safe test code
2. claim it with a controlled ULO account/device
3. capture provider state before/after claim
4. identify authoritative read endpoint and changed fields
5. determine whether code remains readable/reusable
6. determine device/bound transition semantics

Until then, an `issued` allocation means only:

> Provider lease/code creation was confirmed.

It does not mean the recipient claimed or bound it.

---

## 9. Public success-state polish

The hosted/embed request experience should feel finished.

On success:

- show the lease code prominently
- provide one clear Copy Code action
- explain the activation path in concise steps
- avoid exposing provider implementation terms
- no license ID anywhere

Suggested guidance:

1. Open Unetwork.
2. Choose License Operator.
3. Enter this lease code.
4. Continue sign-in/binding in the app.

Security requirements:

- `Cache-Control: no-store`
- code never enters URL/history
- code is not included in analytics or error monitoring
- no third-party script should receive the code through DOM scraping/event payloads where avoidable

Add a clear warning that the code should be treated like a private access credential.

---

## 10. Public failure-state polish

Handle at least:

- no licenses available
- dispenser disabled
- rate limited
- temporary provider failure before create
- ambiguous issuance outcome
- invalid/unknown dispenser

Public copy must not reveal internal license state or whether a specific license exists.

For ambiguous provider outcomes, return a generic temporary failure. Do not expose internal quarantine details publicly.

---

## 11. Observability without secret leakage

Add metrics/events that help operate the dispenser:

Allowed examples:

- request count
- success/failure count
- pool exhaustion count
- latency buckets
- ambiguous allocation count
- rate-limit count
- dispenser ID or tenant-safe opaque key

Never include:

- lease code
- bearer token
- cookies
- wallet signatures
- full provider response bodies

Review server logging and exception serialization explicitly.

---

## 12. Data retention and privacy

Define retention for allocation/audit records.

Keep only what is operationally required.

Do not persist recipient identity because generation does not require recipient identity and the public request model does not need it for the provider call.

If IPs are used for rate limiting, avoid long-term raw-IP storage where an ephemeral/hash/bucket approach is sufficient.

Document retention choices.

---

## 13. Accessibility and mobile

Verify the public requester flow separately from the authenticated UNO admin flow.

Public flow:

- CTA is keyboard accessible
- pending state announced once
- code output has a clear label
- copy success announced politely
- error state receives focus/announcement appropriately
- mobile copy action is easy to use

Admin flow:

- activity state not communicated by color alone
- reconciliation controls have clear names
- tables/lists remain usable at 200% zoom
- pool controls work on tablet/mobile

---

## 14. Performance and reliability pass

Confirm:

- public request does not scan full inventory
- D1 candidate lookup uses indexes
- request path has bounded provider calls
- duplicate clicks do not create duplicate issuance attempts
- UI disables/resists repeated submit while request is in flight
- server still protects against duplicate requests even if client submits twice
- admin activity pagination remains fast with large history

Add stress tests around reservation contention.

---

## 15. End-to-end test matrix

At minimum:

1. One available license, one request
2. Pool exhausted
3. Dispenser disabled
4. Concurrent requests
5. Provider settings write fails
6. Provider create fails before side effect
7. Provider create response lost but readback confirms code
8. Provider create/readback remains ambiguous
9. Admin reconciles ambiguous allocation
10. Pool member becomes leased outside NodeHub
11. Pool member becomes bound
12. Pool member removed during public request
13. Account disables dispenser during request burst
14. Rate limit hit
15. Public success on mobile
16. Public success with keyboard only
17. Code absent from URL/logs/analytics
18. Sign-out/account switch in admin view
19. 10k allocation history rows with pagination
20. Slow provider response

---

# Likely files

- License Pass admin components
- public hosted/embed components
- D1 allocation/dispenser schema
- public request route from PR #13
- `server/license-pass-provider.mjs`
- reconciliation service/module
- logging/metrics wrappers
- tests/fixtures
- `docs/provider-lease-code-contract.md`
- new claim/revocation research follow-up doc if needed

---

# Non-goals

Do not invent or enable without new evidence:

- claimed state
- bound state
- code expiration
- code single-use semantics
- automatic unused-code revocation
- code regeneration
- automatic provider revoke
- recipient email/wallet binding

---

# Acceptance criteria

PR #14 is complete when:

- License Pass works as an operational dispenser product, not a prototype.
- The UNO can configure, enable/disable, and monitor the dispenser.
- Public requests safely receive lease codes without ever seeing license IDs.
- Ambiguous outcomes are quarantined and reconcilable without duplicate writes.
- Admin activity gives enough safe detail for support and operations.
- Lease codes remain out of logs, URLs, analytics, and plaintext history.
- Unverified claim/revocation/expiration behavior is still clearly fenced off.
- Mobile, accessibility, concurrency, performance, and security regression tests pass.

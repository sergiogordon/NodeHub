# PR #13 Agent Plan: Public License Dispenser and Lease-Code Issuance

## Objective

Implement the actual public License Pass request flow:

`Request License -> atomically reserve one eligible pool license -> issue provider lease code -> return only the lease code`

This is the core product capability that makes License Pass useful from a UNO website hero/banner or embed.

PR #15 is the provider-contract prerequisite. PR #12 provides the durable account-scoped pool configuration.

The guiding rule:

> Public callers request a lease code. They never choose or receive a license ID.

---

# Verified provider contract

Read `docs/provider-lease-code-contract.md` before coding.

The verified creation flow is:

1. `licenses_save_license_settings`
2. `licenses_create_license_lease`
3. `get_lease_id_by_license` authoritative readback

The provider create request is scoped by the selected license ID internally.

The authoritative readback returns:

- lease code
- start/end timestamps
- share percentage
- minimum uptime percentage

Important safety rules:

- lease codes are bearer credentials
- codes must not be logged, analyzed, placed in URLs, or exposed outside the response that needs them
- provider create must never be blindly retried after an ambiguous response
- one readback may resolve an ambiguous create outcome
- the provider's concurrency/idempotency behavior is unverified
- NodeHub therefore owns the public reservation/concurrency guard

---

# Product flow

The public flow should support a UNO website integration such as:

`[ Request a License ]`

When clicked:

1. Public client calls a NodeHub dispenser endpoint identified by a public dispenser token/slug, not by a license ID.
2. NodeHub applies abuse/rate controls.
3. NodeHub begins an atomic reservation transaction.
4. NodeHub selects one configured pool license whose latest trusted state is allocatable.
5. NodeHub marks that license reserved for this issuance attempt before leaving the transaction.
6. NodeHub calls the internal `issueLeaseCode()` adapter using the selected license internally.
7. NodeHub validates authoritative provider readback.
8. NodeHub marks the reservation issued.
9. NodeHub returns only the lease code and safe recipient-facing metadata with `Cache-Control: no-store`.

No public response should contain the license ID.

---

# Scope

## 1. Add a public dispenser identity

Each configured dispenser needs a public, non-secret identifier suitable for website integration.

Requirements:

- opaque/random enough not to expose account IDs or wallet addresses
- revocable/rotatable by the UNO
- maps server-side to exactly one authenticated UNO/tenant configuration
- never maps directly to a license ID

Do not use the UNO wallet address or internal tenant primary key as the public request identifier unless the existing security architecture explicitly requires it.

---

## 2. Add the public request endpoint

Create the narrow public action needed by the hero/banner.

Conceptual shape:

`POST /api/public/license-pass/:dispenserId/request`

Exact route naming can follow repo conventions.

Request body should be minimal.

Do not ask the public requester for:

- license ID
- recipient wallet
- email
- device ID

unless a later verified provider contract requires those values. PR #15 proves code generation itself does not require them.

Expected successful response should contain only what the recipient needs, for example:

```json
{
  "leaseCode": "...",
  "issuedAt": "...",
  "leaseEndsAt": "...",
  "uloSharePercentage": 50,
  "minimumUptimePercentage": 55
}
```

Do not expose internal license identifiers, provider request IDs that reveal internal structure, auth tokens, or raw provider payloads.

Send:

- `Cache-Control: no-store`
- appropriate content/security headers

---

## 3. Build atomic D1 reservation/allocation

This is the most important application-owned correctness layer.

Because provider concurrency behavior is unverified, two simultaneous public requests must never be allowed to select the same license.

Create a durable allocation/reservation record with states such as:

- `reserved`
- `issued`
- `failed_safe`
- `ambiguous`
- `released`

Names may differ, but semantics must be explicit.

The allocation transaction must:

1. identify the dispenser/tenant
2. consider only licenses configured in that pool
3. exclude licenses already reserved/issued locally
4. select one eligible candidate deterministically or fairly
5. write the reservation before returning the selected ID to application code

Use D1 transaction/conditional-write semantics supported by the current Cloudflare architecture.

A plain `SELECT` followed by an unguarded `INSERT` is not sufficient.

---

## 4. Revalidate before provider creation

The D1 pool is not authoritative for current provider lease state.

Before `issueLeaseCode()` is called:

- use the freshest owned provider row available
- confirm ownership
- confirm no lease
- confirm no assignment/bind
- confirm not awaiting claim / existing code-bearing lease
- confirm not flagged
- confirm not in transit
- reject unknown state

If the chosen row is no longer eligible:

- release/close the local reservation safely
- try another candidate only when no provider create write has been attempted for the rejected candidate
- bound the number of candidate retries per public request

Do not spin indefinitely through stale pool entries.

---

## 5. Call `issueLeaseCode()` exactly once per reserved candidate

Use the PR #15 internal adapter rather than duplicating provider RPC logic in the public route.

The adapter already owns:

- settings write
- create write
- authoritative readback
- term validation
- ambiguous-create handling
- code secrecy

The public endpoint must not call provider RPCs directly.

Once the adapter's create step may have been attempted, never issue a second create for that same candidate as an automatic retry.

---

## 6. Handle ambiguous outcomes safely

Differentiate:

### Failure before provider create

Safe to release reservation and optionally choose another candidate.

### Provider create attempted, authoritative readback confirms lease/code

Mark issued and return the code.

### Provider create attempted, result remains ambiguous after adapter readback

Do not retry create.

Mark allocation `ambiguous` or equivalent and return a generic temporary failure to the public caller without exposing sensitive details.

Remove that license from further automated allocation until an authenticated UNO/admin resolution flow clears it.

### Provider explicitly rejects before creating a lease

Map to a safe internal failure, release only when the adapter can prove no lease/code exists.

Do not infer provider side effects from HTTP status alone unless PR #15 contract supports that inference.

---

## 7. Do not invent expiration/reuse behavior

The provider contract does not yet prove:

- code TTL
- single-use behavior
- whether generation can be repeated
- whether an unused generated lease expires

Therefore:

- do not create a fake lease-code expiration timer
- do not automatically recycle issued licenses
- do not regenerate a code for an issued license
- do not label the provider state `expired` unless observed later

Local reservation timeouts may exist only for reservations where no provider create was attempted.

---

## 8. Public request UX

Provide a minimal hosted request surface and an embed-friendly path.

The intended hero/banner experience should be simple:

1. `Request License`
2. short pending state
3. success with lease code and clear copy action
4. concise instruction: open Unetwork, choose License Operator, enter the lease code

Never show:

- license ID
- node ID
- provider internals
- pool size unless the UNO intentionally configures that copy

On success:

- make code copyable
- do not write it into location/query/hash
- do not persist it to localStorage
- do not send it to analytics
- avoid rendering it into third-party error/reporting context

Consider masking after copy only if that improves shoulder-surfing safety without making recovery impossible. Do not invent a retrieval flow in this PR.

---

## 9. Embed integration

Support the website use case with the safest simple integration available in the repo architecture.

Preferred options:

- hosted NodeHub request page opened from the UNO hero CTA
- embeddable iframe/widget calling the public dispenser endpoint

If embed is implemented:

- support configured allowed origins
- set CSP/frame policy intentionally
- do not trust parent-page input for account/license selection
- public dispenser ID is the only pool selector
- rate limits apply equally to hosted and embedded flows

Do not expose a client-side API that accepts arbitrary license IDs.

---

## 10. Rate limiting and abuse controls

Public lease-code generation creates a real provider lease record, so abuse controls are mandatory.

At minimum implement layered controls suitable for Cloudflare:

- per-dispenser request rate limit
- per-IP rate limit
- short burst protection
- global safety ceiling per dispenser/account
- server-side audit counters without lease-code values

Add a CAPTCHA/Turnstile gate if the current product architecture supports it cleanly or if abuse testing indicates it is necessary.

Failures should not reveal whether a particular internal license exists.

---

## 11. Audit records without secrets

Record enough for the UNO and support to understand allocations without persisting the lease code in plaintext.

Recommended safe fields:

- allocation ID
- dispenser ID
- internal license ID server-side
- state
- created/updated timestamps
- lease start/end observed from provider
- requested terms
- error category/code that contains no provider secret

Do not log or persist:

- lease code plaintext unless a later approved encrypted retrieval design explicitly requires it
- bearer tokens
- provider session cookies
- wallet signatures

If the code must be shown once, treat it as write-only/ephemeral after the response.

---

## 12. Pool exhaustion behavior

When no allocatable license remains:

Return a stable public product state such as:

`No licenses are available right now.`

Do not reveal:

- total UNO inventory
- number leased
- internal eligibility reasons

The admin License Pass page may show richer pool diagnostics.

---

# Concurrency tests

Required tests must include:

1. 2 simultaneous requests with 1 eligible license -> exactly one provider issuance attempt
2. 10 simultaneous requests with 5 eligible licenses -> at most 5 unique reservations/issuances
3. request races with admin pool removal
4. request races with provider state becoming leased/bound
5. provider create timeout after write -> no automatic create retry
6. provider readback confirms timed-out create -> issued once
7. ambiguous readback -> license quarantined locally
8. pre-create validation failure -> reservation released safely
9. exhausted pool -> stable no-availability response

Use deterministic fixtures/mocks for provider behavior. Do not perform destructive live concurrency tests against production licenses.

---

# Security tests

Verify:

- public route cannot choose license IDs
- dispenser ID cannot cross tenant/account boundaries
- request/response logs redact lease codes
- thrown errors never contain lease code
- access token never reaches browser
- lease code never appears in URL
- response is `no-store`
- code is not written to analytics/session replay
- invalid/foreign dispenser IDs return non-enumerating responses where practical

---

# Performance

Public request latency includes provider writes/readback, so optimize only application overhead.

Requirements:

- pool candidate lookup is indexed
- reservation transaction is bounded
- no full inventory scan occurs per public request
- no N+1 search through thousands of licenses
- provider calls occur only after one candidate is selected

---

# Likely files

- `server/license-pass-provider.mjs` from PR #15
- new public dispenser route/module
- D1 schema/migrations for dispenser + allocation/reservation state
- `src/lib/license-pass.ts` or new shared dispenser contract types
- public hosted/embed UI components
- Cloudflare Worker routing/config
- tests/fixtures
- `docs/provider-lease-code-contract.md`

---

# Non-goals

Do not implement:

- ULO claim-state detection as `BOUND`
- automatic code expiry
- automatic code regeneration
- automated provider revoke/release of unused codes
- public retrieval of previously issued codes
- email/SMS delivery

Those require additional verified lifecycle behavior and belong to PR #14 or a later contract-discovery PR.

---

# Acceptance criteria

PR #13 is complete when:

- A UNO can configure a pool in PR #12 and expose a public Request License experience.
- A public requester never supplies or receives a license ID.
- Concurrent requests cannot allocate the same license through NodeHub.
- Exactly one provider create attempt occurs for an issuance candidate.
- Successful requests return the provider-validated lease code and safe terms only.
- Ambiguous provider outcomes never trigger a blind retry.
- Lease codes are absent from logs, URLs, analytics, and persistent plaintext storage.
- Pool exhaustion and abuse states are safe and understandable.
- The flow is ready to place behind a UNO website hero/banner or embed.

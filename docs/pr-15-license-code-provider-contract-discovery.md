# PR #15 Agent Plan: License Code Provider Contract Discovery

## Objective

Determine exactly how Unetwork lease codes are generated, which provider record creates them, how they are tied to a specific license, and what state transitions occur before and after a ULO claims the code.

This is the most important prerequisite for the public License Pass / dispenser workflow.

Do not build a public issuing experience from assumptions.

The intended product flow is:

> Website visitor clicks **Request a License** -> NodeHub atomically selects one eligible UNO-owned license -> NodeHub requests a lease code for that specific license from Unetwork -> NodeHub returns the lease code to the requester -> the requester enters the code in the Unetwork app -> Unetwork claims/binds the underlying license according to the provider lease contract.

The external artifact is the **lease code**. The underlying license ID must remain internal to NodeHub and the UNO.

---

# Why this PR exists

Current NodeHub code deliberately refuses to manufacture lease codes because no verified provider issuing route has been captured.

That is the correct behavior.

We have enough evidence to understand the user-facing workflow, but not enough evidence to safely implement the provider write.

This PR is therefore a **contract-discovery and proof PR**, not a broad License Pass UI redesign.

The PR should end with one of two outcomes:

1. **Verified issuing contract**: NodeHub has captured, documented, tested, and safely wrapped the exact provider route needed to generate a lease code for a specific owned license.
2. **Verified blocker**: The agent documents exactly what is still missing and proves why issuing cannot yet be implemented without inventing behavior.

Do not merge an unverified provider write path.

---

# Confirmed product facts

Treat these as established requirements.

## Lease code is the public credential

A ULO enters a lease code in the Unetwork app to access a leased license.

The public dispenser must output a **lease code**, never a license ID.

The license ID is internal NodeHub/UNO state.

## UNO / marketplace supplies the code

Existing Unetwork documentation describes a lease code as being supplied by a Node Operator or through the marketplace.

Third-party UNO services also distribute codes to users rather than exposing license identifiers.

## Claiming the code activates the selected lease/license relationship

The Unetwork app accepts the lease code before or during ULO onboarding. Once accepted, the leased license appears in the operator experience and is associated with the device/account according to Unetwork's own rules.

## Lease terms matter

UNO defaults include at least:

- UNO / ULO reward share
- lease duration
- minimum uptime requirement
- marketplace visibility

NodeHub already exposes these as read-only provider defaults in License Pass.

Do not assume whether the defaults are copied into the lease at code-generation time or claim time until the provider behavior is captured.

---

# Strong indications that are NOT yet contract facts

The following are plausible and supported by public/community behavior, but are not sufficient to implement against without capture.

- A code is associated with one underlying license or lease opportunity.
- The reward split shown after claim is derived from the code/lease configuration.
- Lease codes are likely single-use or otherwise become unusable after successful claim.
- Codes may expire or be released back to the pool when unused.
- Generating a code may reserve a license before it is claimed.

Different public distributors describe different hold/expiry windows. Do not encode a TTL from those sources.

Expiry, reservation, revocation, and reuse semantics must come from the provider contract.

---

# Unknowns this PR MUST answer

The PR is incomplete until each item below is either answered with captured evidence or explicitly documented as unresolved.

## Provider endpoint

Determine:

- host
- path
- HTTP method
- content type
- authentication mechanism
- CSRF/session requirements
- required headers
- request payload
- response payload
- status/error codes

## License binding

Determine exactly how the provider identifies the license being issued:

- license ID
- contract/token ID
- node ID + license ID
- lease record ID
- another provider-specific identifier

Prove that the returned code corresponds to the selected license.

## Lease creation timing

Determine whether a lease record is created:

- when the code is generated
- when the code is claimed
- in two stages, such as reservation then activation

Capture the provider state immediately before generation, immediately after generation, and after claim if a safe test claim is available.

## Reservation semantics

Determine whether generating a code changes any of:

- `isLeased`
- `isBound`
- marketplace visibility
- lease start/end
- holder/account fields
- claim/reservation state
- another status field

This answer is essential for concurrency safety.

## Code lifecycle

Determine:

- whether code is single-use
- expiration/TTL
- whether unused code can be revoked
- whether a second code can be generated for the same license
- whether generating a new code invalidates the old one
- whether a claimed code can ever be reused
- whether the provider exposes code state such as pending / claimed / expired / revoked

Do not perform destructive experiments on production licenses without an explicit safe test path.

## Lease terms

Determine which terms are captured by the issuing request:

- share percentage
- duration
- minimum uptime
- marketplace state
- target email/wallet, if any
- other terms

Determine whether the route uses:

- account defaults
- per-license defaults
- explicit request values
- a provider-side template

## Recipient binding

Determine whether code generation is:

- anonymous / bearer-code only
- pre-bound to an email
- pre-bound to a wallet
- optionally bound to a recipient

The public website workflow must not ask for identity fields the provider does not require.

## Readback

Identify the authoritative provider read that proves code generation succeeded.

A successful POST response alone is not enough for a live write path if a reliable post-write readback exists.

---

# Discovery procedure

## Phase 1: Inventory existing NodeHub evidence

Before using the provider portal:

1. Search the repository for all lease, claim, marketplace, license action, route inventory, and captured provider artifacts.
2. Inspect existing BFF provider adapters and write-safety patterns.
3. Identify how lease revoke/extend/settings preview and confirmation are currently guarded.
4. Reuse existing redaction and account-ownership checks.
5. Document what NodeHub already knows before making new observations.

Do not create a second provider-client architecture just for lease codes.

---

## Phase 2: Capture the real management-portal generation flow

Using an owned test license that is safe to manipulate:

1. Record the license's current provider state.
2. Open the official Unetwork management experience as the UNO.
3. Navigate to the exact UI used to generate/provide a lease code for that license.
4. Capture the browser network request generated by that action.
5. Record the response.
6. Immediately re-read the license through the provider UI/API and record changed fields.
7. If safe and explicitly intended for testing, claim the code on a test ULO/device and record the post-claim state.

### Capture requirements

Store sanitized evidence only.

Preserve:

- request method
- path
- payload field names and value shapes
- relevant non-secret headers
- response structure
- provider status/error behavior
- before/after state shape
- timestamps

Redact or omit:

- authentication cookies
- bearer tokens
- wallet signatures
- actual lease codes
- personal emails
- private wallet identifiers unless already part of an approved fixture

A real lease code must never be committed to the repository.

---

# Phase 3: Prove code-to-license association

The agent must prove the returned lease code is tied to the license NodeHub selected.

Acceptable evidence includes one or more of:

- request contains the selected license identifier and response returns the code
- response returns both code metadata and selected license identifier
- provider readback exposes pending code/lease state under that license
- controlled claim causes exactly that selected license to transition to leased/bound state

Do not infer association merely because a code was returned after a UI click.

---

# Phase 4: Map the provider state machine

Create a small provider-state diagram based only on observed behavior.

Target shape, if evidence supports it:

```text
AVAILABLE
  -> CODE_RESERVED
  -> CODE_CLAIMED / LEASE_ACTIVE
  -> BOUND
```

But do not force these names or transitions if the provider behaves differently.

Document:

- initial state
- generation state
- claim state
- bound state
- expiration/revocation state if observed
- legal retry behavior at each stage

This state model becomes the basis for public-dispenser concurrency handling.

---

# Phase 5: Add sanitized fixtures and contract tests

Once the route is verified:

1. Add sanitized request/response fixtures matching the observed provider contract.
2. Add parser/validator tests for success and known error states.
3. Add ownership tests proving a caller cannot request a code for another account's license.
4. Add state-gate tests proving only provider-confirmed eligible licenses can reach the issuing adapter.
5. Add readback tests if post-write verification exists.
6. Add log-redaction tests proving lease codes cannot appear in server logs or thrown error messages.

Fixtures must use fake codes such as `TEST-LEASE-CODE-001`.

Never use a real provider code in tests.

---

# Phase 6: Build the provider issuing adapter, not the public dispenser yet

If the route is fully verified, introduce a narrow internal provider adapter.

Suggested conceptual API:

```ts
type IssueLeaseCodeInput = {
  licenseId: string;
};

type IssuedLeaseCode = {
  licenseId: string;
  code: string;
  expiresAt: string | null;
  providerState: string | null;
  issuedAt: string;
};

async function issueLeaseCode(input: IssueLeaseCodeInput): Promise<IssuedLeaseCode>
```

The real type must match captured provider evidence.

Do not invent `expiresAt`, state names, or other fields if the provider does not return them.

The adapter must:

- verify account ownership before write
- verify current eligibility immediately before write
- perform exactly one provider issuance attempt per idempotency unit
- validate the provider response
- perform post-write readback when available
- return the code only to the trusted caller
- never log the code

Do not wire it directly to a public unauthenticated endpoint in this PR.

---

# Concurrency research requirement

The final public dispenser will receive concurrent anonymous requests.

This PR must determine what the provider itself guarantees and what NodeHub must guarantee.

At minimum answer:

- Can two code-generation requests target the same available license concurrently?
- Does the first request immediately make the license unavailable?
- Does the provider reject the second request deterministically?
- Is there an idempotency key?
- Is there a reservation ID?

If provider concurrency behavior cannot be proven, the later dispenser implementation must add a NodeHub-side atomic reservation before calling the provider.

Recommended future NodeHub pattern if needed:

1. Select eligible license inside a D1 transaction.
2. Insert/update an account-scoped reservation with a uniqueness constraint on license ID.
3. Commit reservation.
4. Call provider issuance.
5. Persist only safe metadata about the issuance.
6. Release reservation on verified failure according to provider retry semantics.

Do not persist plaintext lease codes unless the product requires retrieval after the initial response and the security design explicitly approves it.

---

# Security requirements

Lease codes should be treated as bearer credentials unless the provider proves otherwise.

Requirements:

- never place a lease code in application logs
- never place a lease code in analytics events
- never include a code in error telemetry
- avoid placing codes in URL query strings
- prevent browser/referrer leakage
- use `Cache-Control: no-store` for responses containing a code
- keep code-bearing responses out of shared caches
- ensure public API responses expose the code but not the underlying license ID
- rate-limit the future public request endpoint
- add abuse controls before public deployment
- do not expose UNO wallet/session credentials to the browser embed

If codes must be stored, prefer encrypted storage or a keyed one-way representation when plaintext retrieval is not required.

---

# Public research findings to keep in mind

These sources are useful context but are not substitutes for capturing the official provider route.

- Official/legacy Unetwork application material says a lease code is supplied by a Node Operator or the marketplace and entered by the ULO to access the leased license.
- UNO setup material says wallet/default settings define reward share, lease duration, minimum uptime, and marketplace visibility for licenses.
- Public third-party UNO services currently automate license-code distribution from website request flows.
- Public guides commonly state that the code is what the ULO enters to claim the license and that the resulting reward split is associated with the lease/code.
- Public sites disagree on code hold/expiry periods, so expiration must remain unknown until verified from the provider.

Do not copy third-party expiry, formatting, or reservation rules into NodeHub.

---

# Deliverables

This PR should contain:

1. `docs/provider-lease-code-contract.md`
   - verified endpoint
   - method
   - sanitized request schema
   - sanitized response schema
   - authentication notes
   - ownership requirements
   - code lifecycle
   - state transitions
   - observed errors
   - concurrency behavior
   - readback behavior
   - unresolved items

2. Sanitized provider fixtures.

3. Automated contract/parser tests.

4. Internal provider issuing adapter if and only if the route is sufficiently verified.

5. Security/redaction tests.

6. A short follow-on implementation recommendation for the public License Pass dispenser.

---

# Explicit non-goals

Do NOT in this PR:

- expose a public `Request License` endpoint
- redesign the License Pass UI
- send email
- create an iframe/embed API
- manufacture lease codes locally
- expose license IDs to visitors
- infer a provider endpoint from naming conventions
- infer expiration from third-party websites
- automatically retry ambiguous provider writes
- generate multiple real codes simply to explore edge cases without a safe test strategy

---

# Acceptance criteria

PR #15 is ready only when all of the following are true:

- The exact provider route used to issue a lease code has been captured or the blocker is explicitly proven.
- The relationship between the selected license and returned code is evidenced, not assumed.
- The point at which the provider considers the license reserved/leased is documented.
- Code lifecycle behavior is documented to the extent safely observable.
- UNO/ULO lease-term behavior is documented from provider evidence.
- Recipient pre-binding behavior is documented.
- Relevant provider error states are captured.
- Concurrency/idempotency behavior is either proven or explicitly unresolved.
- No real lease code, auth token, cookie, signature, email, or other sensitive value is committed.
- If an issuing adapter is added, it is account-scoped, eligibility-gated, validated, redacted, and not publicly exposed.
- The next agent can implement the website `Request License` flow without guessing how a lease code is produced.

---

# Follow-on PR after discovery

Once PR #15 verifies the provider contract, the next PR should implement the real dispenser path:

```text
Request License
  -> select + atomically reserve eligible license
  -> provider issueLeaseCode(selected license)
  -> return lease code only
  -> track reservation / claim state
  -> remove claimed or unavailable license from pool
```

The public API must never return the license ID.

The website/embed UI can then become a very simple experience:

```text
Request a License
        ↓
Checking availability…
        ↓
Your lease code: ********
Copy code
Open setup instructions
```

NodeHub owns the pool and allocation logic. Unetwork remains the authority that creates and accepts the lease code.

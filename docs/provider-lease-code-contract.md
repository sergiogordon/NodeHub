# PR #15: Provider lease-code discovery and contract

Status: creation is verified for a narrow internal adapter; revocation is
source-verified but intentionally not executed live; public issuing remains
disabled.

Observed on 2026-09-17 UTC in the signed-in Chrome session supplied for this
task. The controlled target was one UNO-owned marketplace license with no active
lease. The target identifier and the real lease code are intentionally omitted.
The redacted fixture is in
server/fixtures/license-code-provider.redacted.json.

## Evidence standard

This contract combines two independent observations:

1. The current official portal bundle,
   manage.unetwork.io/assets/index-BGqiL0r9.js, gives the exact Supabase RPC
   names, methods, request fields, authentication model, and call order.
2. The official portal was driven once on the safe target. Its pre-generation
   Lease tab said No active lease. The generation form was submitted with its
   untouched defaults. The page then showed a lease record with a copy-code
   control; a fresh reload preserved that record.

The browser extension did not expose a raw HAR/CDP body stream in this session.
The request schemas below are therefore source-captured and live-effect
verified, not a retained credential-bearing HAR. No real cookie, bearer token,
wallet signature, license identifier, or lease code was written to the repo.

## Provider and authentication

| Field | Verified contract |
| --- | --- |
| Host | https://api.unityedge.io |
| Transport | HTTPS JSON |
| Method | POST |
| Auth | Supabase publishable key in apikey plus the signed-in session JWT in Authorization: Bearer |
| Body header | Content-Type: application/json |
| CSRF | No separate CSRF field or header appears in the official Supabase client path |
| Browser session | The provider session is held by the portal; NodeHub must use its server-held access token and never forward browser cookies |

The publishable key is not a credential. The access token, cookies, wallet
signature, and all lease codes are credentials and must never be logged.

## Generation sequence

The portal performs exactly two writes in this order. If the settings write
fails, the portal does not call the create RPC.

### 1. Save future defaults

POST /rest/v1/rpc/licenses_save_license_settings

Sanitized body:

    {
      "leaseDefaultDurationMonths": 12,
      "leaseDefaultMinUptimePercentage": 55,
      "leaseDefaultSharePercentage": 50,
      "licenseId": "selected-license-id",
      "marketplaceOn": true
    }

This is a per-license future-default and marketplace-visibility write. It is
not evidence that an already active lease can have its terms rewritten.

### 2. Create the lease/code

POST /rest/v1/rpc/licenses_create_license_lease

Sanitized body:

    {
      "durationMonths": 12,
      "licenseId": "selected-license-id",
      "minUptimePercentage": 55,
      "sharePercentage": 50
    }

The request contains the selected license ID directly. The portal requires a
non-empty RPC data value and reports No data returned when the RPC payload is
empty, but it does not use the returned record fields. The exact create
response record schema is therefore intentionally not promoted to a NodeHub
contract.

Observed control bounds are share 0–100, duration 1–12 months, and minimum
uptime 0–100. When marketplace visibility is on, the portal keeps the ULO share
at or above 50 percent.

## Authoritative readback

After query invalidation, the Lease tab reads:

POST /rest/v1/rpc/get_lease_id_by_license

Sanitized body:

    { "licenseid": "selected-license-id" }

The captured readback shape is:

    {
      "startAt": "ISO timestamp",
      "endAt": "ISO timestamp",
      "leaseCode": "bearer credential",
      "sharePercentage": "0..100",
      "minUptimePercentage": "0..100"
    }

The readback is authoritative for the adapter. NodeHub must validate the
license-scoped request, the non-empty code, timestamps, percentages, and that
the returned terms equal the requested terms. The code is returned only to the
trusted caller and is never included in logs, analytics, URLs, or error text.

## Live state transition

Before generation, the official Lease tab reported No active lease. The form
showed 50 percent share, 12 months, 55 percent minimum uptime, and marketplace
visibility on. After the two writes, the same selected-license Lease tab
reported:

- Start Date 09/17/2026
- End Date 09/17/2027
- Minimum uptime 55 percent
- UNO / ULO share 50 / 50
- COPY LEASE CODE
- REVOKE LEASE

A fresh provider reload preserved the same record. The selected license had no
ULO/device messaging control, so this is a provider-issued pending/active lease
record, not proof of a claimed or device-bound lease. The independent U-Dash
read still displayed No active lease after refresh; that surface is not the
authoritative provider readback for this contract and must not be used to prove
or deny code issuance.

This proves the code-to-license association at the provider boundary: the
create request names the selected license, and the code-bearing readback is
requested by that same license identifier. It does not prove the later claim
transition.

## Revocation sequence

The official provider portal bundle calls this RPC when the operator confirms
the irreversible **REVOKE LEASE** action:

POST /rest/v1/rpc/licenses_end_license_lease

Sanitized body:

    { "licenseId": "selected-license-id" }

Revocation is a single provider write. It does not repeat the settings write or
create a replacement lease. A future internal revocation adapter must:

1. Confirm that the selected license is the expected owned license and that a
   lease currently exists.
2. Send the `licenses_end_license_lease` RPC exactly once.
3. Read the selected license back through
   `get_lease_id_by_license` and confirm that the lease/code is gone before
   reporting success.

The endpoint name, method, and body field are verified from the current signed-in
portal bundle. We did **not** click the destructive revoke control during this
discovery run, so the provider's successful response body, no-lease readback
shape, idempotency behavior, error/status mapping, and post-revoke retention
period remain unverified. The test lease created for discovery was therefore
left in place intentionally.

## Lifecycle and recipient rules

Verified:

- Generation creates a persistent provider lease record before any ULO claim was
  performed.
- The generated terms are visible on that record.
- The UI exposes a copy-code action and a permanent revoke action.
- The generation request contains no email, wallet, device, or other recipient
  field. The adapter must not ask for or send one.
- Creation is the ordered `save settings -> create lease -> read back` flow.
- Revocation is the ordered `end lease -> read back absence` flow; it is not a
  second create call and does not reuse the settings RPC.

Unresolved and intentionally not guessed:

- Whether the provider names the pre-claim state pending, awaiting claim, or
  active.
- Whether a code is single-use, when it expires, whether unused codes can be
  revoked/released, and whether a second code invalidates the first.
- What exact fields change when a ULO claims the code and binds a device.
- Whether the provider accepts concurrent generation calls, exposes an
  idempotency key/reservation ID, or deterministically rejects the second call.
- Provider-specific error envelopes and status codes for duplicate, stale,
  unauthorized, or already-claimed requests.
- Provider-specific success/error behavior and readback semantics after
  `licenses_end_license_lease`.

The follow-on public dispenser must therefore reserve a NodeHub license
atomically before making the provider call and must never retry an ambiguous
create. A safe claim experiment is required before claiming any provider
state as BOUND.

## Internal adapter

server/license-pass-provider.mjs exports issueLeaseCode. It is deliberately
not a public route and fails closed unless both the source-controlled approval
and runtime gates are supplied by the caller. It:

1. Requires a fresh owned row with an explicit matching owner wallet.
2. Rejects leased, bound, awaiting-claim, flagged, in-transit, or unknown state.
3. Sends the exact settings body once, then the exact create body once.
4. Reads the selected license once through get_lease_id_by_license.
5. Returns only the validated code and observed lease terms to its trusted
   caller.
6. Treats a lost create response as ambiguous and resolves it only with the
   single readback; it never retries the provider write.
7. Keeps codes out of logs and thrown error messages.

The adapter does not persist a code, claim a code, expose license IDs, or wire
to an unauthenticated endpoint.

## Follow-on dispenser recommendation

The next PR can implement:

    Request License
      -> D1 transaction selects and reserves an eligible license
      -> issueLeaseCode(selected license)
      -> return only the lease code with Cache-Control: no-store
      -> track claim/readback state

That PR still needs rate limiting, abuse controls, encrypted retrieval only if
the product requires replay, and a safe provider claim experiment. It must not
invent a TTL, retry policy, provider state name, or recipient binding.

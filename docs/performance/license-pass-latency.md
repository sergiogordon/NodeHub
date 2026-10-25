# License Pass request latency

Read-only production inspection on October 24, 2026 found a successful public
request at 7:19 PM Central with 17,030 ms Worker wall time and 670 ms CPU time.
The request originated from the CCV website's server, with the expected website
Origin. This establishes server-side latency, not a browser rendering delay.
No new live issuance, email, or provider mutation was used for this inspection.

The active wallet dispenser was open and owner-bound, with explicit issuance
opt-in, a 1,000-license inventory limit, 12-month duration, 45% UNO / 55% ULO
share, and 55% minimum uptime. Its older cap-one pilot was closed. No settings,
tokens, schema, or lease terms were changed.

The public BFF previously hydrated all dashboard stores and joined their flush
queue. It now uses the tenant/session/audit lifecycle, as authentication does.
Pass admission, inventory, reservations, allocations, rate limits, and settlement
remain direct awaited D1 operations. Related writes still complete before a
successful response. Owner-console requests retain the full storage boundary.

Each target validation previously fetched the full provider identity list twice
and the selected row once, sequentially. It now reads membership and the exact
account-scoped row once each, concurrently. Validation still repeats before each
settings/create write; ownership, flags, transit, occupancy, policy revision,
session checks, durable reservation fences, and authoritative lease readback
remain required. No provider writes were parallelized, retried, or removed.

`license_pass_request_timing` logs record only the fixed public route, method,
status, and hydration/handler/flush/total milliseconds. They contain no email,
token, request key, license ID, wallet, or lease code. Use these after release to
separate remaining provider/issuance time from storage overhead.

The CCV website has a companion change using Next.js `after()` for NodeHub email
and notification work when no global `waitUntil` is present. Issuance and durable
website assignment remain awaited. The existing email outbox and reminder worker
retain retry/deduplication responsibility. That change requires its own review
and website release.

Regression tests hold dashboard hydration indefinitely while public requests
finish, require target reads to overlap, reject wrong-owner/wrong-selector rows,
and change provider flags between successive validations. Existing issuance,
replay, concurrency, expiry, failure, and D1 tests remain the correctness gate.

These are source and synthetic-test improvements. The 17,030 ms observation is
the production baseline; no post-release latency or subsecond issuance has been
established. The provider must still create and confirm a lease before NodeHub
can return its code. Compare natural, authorized production traffic after both
releases before claiming the visitor wait is fixed.

## Measured after the storage change shipped

On October 25, 2026 the production Worker (version
`fdaf6b50-186d-405b-aa5b-50622c0e645c`, uploaded after that change) logged one
successful `POST /api/public/license-pass/request`:

| phase | ms |
| --- | ---: |
| hydrate | 153 |
| handler | 15,563 |
| flush | 100 |
| total | 15,816 |

Hydration and flush were no longer the wait. The handler still repeated, before
the settings write, before create, and again on readback, the account-wide
`licenses_get_all_ids` membership list and `license_groups_get_all` (every
group, including member licenses). The signed-in account has 5,005 licenses.
Those catalog reads are what the official portal does not do when it generates
one lease: it saves settings, creates the lease, and reads that lease back.

Public issuance now validates with `licenses_get_licenses` for the one selected
license, in parallel with the small wallet-settings read. Group membership is
read only when the pass has a group override or a selected group. The code
readback runs that same selected-license ownership check in parallel with
`get_lease_id_by_license`. A selected row that omits an eligibility boolean
still merges a fresh membership record and does not guess the flag. Fresh
checks still run before each provider write. `license_pass_issue_phases` records
only phase names and durations.

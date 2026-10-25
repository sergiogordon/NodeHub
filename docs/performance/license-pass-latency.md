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

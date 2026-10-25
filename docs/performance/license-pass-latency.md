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
license. That route is `POST /functions/v1/licenses_get_licenses` with
`{ role: "uno", licenseId, skip: 0, take: 1 }`. It is the portal's one-license
read and the only allowlisted call that reports `isBound`, `isLeased`,
`flagged`, and `inTransit` for that license. `licenses_get_by_ids` is not
allowlisted. `licenses.settings` is a small REST read and does not carry those
flags, so it cannot replace the eligibility check. Wallet settings are skipped
on this path because the pass definition is the terms source. Group membership
is read only when the pass has a group override or a selected group.

A pass with no group override reads eligibility once, before any provider
write. The provider session is still refreshed and the reservation is still
re-read immediately before settings and before CREATE. A group override, or a
selected group, still rechecks membership immediately before each of those
writes: membership can change after settings, and CREATE must not be sent when
the final snapshot is ambiguous. The code readback stays
`get_lease_id_by_license` plus the same selected-license ownership check. A
selected row that omits an eligibility boolean still merges a fresh membership
record and does not guess the flag.

The public D1 claim no longer pages every unleased published id into the
Worker and binds that list through `json_each`. It reads the published
generation, then reserves one pool row with a join to
`early_match_license_rows` for that generation. A missing generation is still
`LICENSE_PASS_BUSY` and does not fall through to the 30-second snapshot
window. The in-memory profile has no shared table to join, so it keeps the id
list. `license_pass_issue_phases` records only phase names and durations,
including recover, admit, inventory, expire, reserve, and the provider reads.

The activation fence is still a compare-and-set: `renewReservation` extends
the deadline and bumps `updatedAt` before any provider write, and the
reservation is re-read before that write is allowed. A reservation this
request just created skips the second expiry sweep, because claim already
swept and the 15-minute TTL cannot have elapsed. The renew confirmation reads
ride in the same D1 batch as the update. The wallet-schema probe is remembered
after the first positive result, instead of seven `PRAGMA` queries before
every later statement. The provider session starts during the claim, and the
single eligibility read starts as soon as the license id and pass terms are
known, overlapping the fence. It cannot start before the claim: the license id
is the claim's result. Settings and CREATE still wait until the fence and that
read have both succeeded, and the reservation compare-and-set still runs
immediately before each of those writes. Phase names `lookup`, `facts`,
`renew`, `reread`, `cas`, and `settle` time those steps. `sweep` is present
when the reservation is not a fresh claim.

## Existing code delivery

`NODEHUB_LICENSE_PASS_EXISTING_CODES_ONLY=1` switches scalable passes to verified
stock delivery. Production enables it; the cap-one replay remains separate.
An empty or stale pool refuses the request. It never falls back to settings or
lease creation, including pending reservations from an earlier release.

The owner imports up to 25 existing pool license IDs through More → Stock
existing codes. The owner must first remove them from other active dispensers.
Import checks fresh ownership, recipient/device occupancy, flags, transfers,
the existing code, matching reward split and the original lease window. It
preserves the provider code and timestamps. Unknown or incompatible terms are
rejected rather than rewritten. Each code retains its original uptime
requirement, which is returned to the visitor. The importer has no provider write call.

The provider retains `nodeId` on some unclaimed, unbound licenses. Its presence
alone does not prove a device is currently bound. Import and background review
use fresh `isBound`, recipient and lease-state facts; missing flags, an assigned
recipient or a current device binding still refuse stock. The live rejected
samples exposed this difference between historical linkage and current occupancy.

Claims require stock verified within 20 minutes. The existing 15-minute cron
reviews up to 20 stale stock rows per pass without creating replacements,
independently of the paused generation limit. Unreviewed stock becomes
unavailable when its verification window lapses. Ownership changes, rotation,
pause and competing claims are checked at the durable assignment boundary.
One database batch commits the reservation, allocation, job and stock draw;
its insert/transition receipts authorize the response without repeated
settlement reads. Same-key retries return the durable original code.

The Crown Capital browser baseline on October 25 was a successful `/api/lead`
POST taking 4887.517 ms, using a previously prepared NodeHub code. No code was
redeemed. The final comparison must use a fresh checkout after the production
release; local fixtures and branch previews do not establish that timing.

The lease window and stock verification window are separate from code
expiration. Crown Capital continues to display “Lease code: No expiration.”
No database migration is needed for this change. The stored generation limit
of zero is retained; enabling stock delivery does not authorize new leases.

## Prepared inventory burst review (2026-10-25, source candidate)

PR164's prepared-stock claim selected the same oldest row before asynchronous
cryptography. Isolated exact-stock tests initially fulfilled 3/50 requests; the
new claim reserves a row inside the SQL write before encryption, and an
interrupted settlement resumes the same reservation. The new local actual
Worker HTTP test fulfilled 50/50 requests from one synthetic egress address in
both existing-code and live modes, with 50 distinct codes and zero provider
requests. Observed local p95 was 691–741 ms. This is not a production SLO or a
provider benchmark. Run `npm run cf:accept` for the isolated acceptance fixture.

A scalable pass with `readyLeaseLimit > 0` now uses prepared stock on its visitor
path. Empty stock returns `LICENSE_PASS_POOL_EMPTY` (409); stock needing fresh
verification returns `LICENSE_PASS_BUSY` (503). Both signal coalesced refill.
They never fall through to provider creation. Passes explicitly configured with
limit zero retain the existing live behavior. The existing-code-only flag,
origin/token/tenant/owner checks, pause/freeze gates and replay contract remain.
Ready admission is durable across isolates. Anonymous clients retain two
requests/10 seconds and six/minute. The CCV pass requires a read-only decision
from its pinned admission endpoint for the exact saved request key/email and
current widget-token hash. Only admitted demand receives the shared-egress
64/10-second,120/minute quota; the per-widget ceiling remains500/minute after
successful proof. Pre-attestation checks use a separate64/10-second,120/minute
per-client quota, so invalid proof traffic cannot spend another client's shared
admission capacity. Subjects are purpose-derived HMACs.
Invented keys, changed emails, wrong-widget proof and attestor outages cannot
consume CCV stock. A verified demand cannot mint through another dispenser.
No new credential, signing key or connector permission is introduced.

Refill reserves durable operations before dispatch, including failed attempts
in a global four-attempt/minute ceiling. Ready plus unresolved operations must
fit the configured limit. Uncertain writes retain their license and capacity
fence; recovery uses read-only owned-code checks after backoff. Existing codes
are observed and sent for explicit exclusive-stock review, never silently
reminted or imported. Cooldowns are excluded before the inventory ceiling.
A durable generation-fenced queue job coalesces visitor signals and drives
minute-scale refill/review, with the existing 15-minute cron healing lost sends.
This uses the existing queue binding; no additional infrastructure is required.

Read-only maintenance is independent of the creation limit and attempt budget.
An owner reducing the target to zero does not strand remaining stock or an
interrupted original claim. A zero-limit job stops once no stock or uncertain
operation needs maintenance; it never creates replacement leases.
An explicit provider400 releases its operation capacity only after a successful
read-only absence check. If that read fails, the rejection evidence is retained
for later reconciliation. Timeouts and ambiguous outcomes keep their fences.

The four-attempt ceiling is an application policy, not a verified provider
quota. At four successful creates per minute, fifty stock units require thirteen
rate windows (about 12–13 minutes plus provider latency); provider failures,
unresolved writes and other tenants extend this. The prior two-per-15-minute
cron alone required twenty-five ticks. Fifty verified units can absorb one
fifty-request burst; a configured target of 25 cannot. Repeated bursts require
`buffer >= burst + arrival_rate * refill_lead_time + safety_margin`, within owned
eligible inventory and approved provider economics. The current configured
ceiling is fifty, so it supports one fully stocked fifty-request burst without
a spare-code margin. A future 60–75 unit buffer would require separate capacity
work, authorized inventory and higher review throughput: four
reviews/minute with a five-minute review age and twenty-minute claim-freshness
window safely supports about fifty units with little outage margin. Do not
increase stock or provider budgets based solely on this local test.

Public shipped UDash and official provider clients support a better preparation
shape: one `licenses_bulk_create_license_leases` call, bounded point readbacks,
then bulk dispenser stock insertion. UDash visitor `grab_claim` consumes persisted
stock separately. Sources: [UDash API client](https://www.udash.xyz/_next/static/chunks/0wx6_yf6gw632.js?dpl=dpl_5E3wTUgJTMg6JjZueKrvXv2MHu2p),
[UDash dispenser workflow](https://www.udash.xyz/_next/static/chunks/0l8m9hay65tc4.js?dpl=dpl_5E3wTUgJTMg6JjZueKrvXv2MHu2p),
[official provider client](https://manage.unetwork.io/assets/index-GQeSp9_f.js).
No live RPC was invoked. Batch maximum, eligibility, response/partial-failure
semantics, idempotency, atomicity and legitimate provider throughput remain
unverified. The generic bulk mutation remains disabled; this candidate adopts
the proven preparation/dispensing split without guessing a production batch
contract. A later batch adapter must reserve each operation, keep the same
attempt/license budget, and durably reconcile each member under partial failure.

UDash's advertised fifteen-minute visitor reservation is not proof that its
provider code expires. NodeHub never recycles issued/emailed codes based on a
hold timer. Original terms and codes stay attached to their original assignment.
Lease time starts on provider creation, so pre-generation spends useful lifetime
before claim: a one-day delay loses about 1/365 of a twelve-month lease, or 1/61
of a two-month lease. No automatic extension, revoke or remint is introduced.

Acceptance limits: all tests use synthetic stock/provider callbacks and ephemeral
D1; no real customer, email, Slack, provider write or production load is exercised.
A live fifty-request guarantee additionally needs reviewed deployment/schema,
fifty currently valid exclusively owned stock units, provider limits and batch
acceptance if used, monitoring/queue failure alarms and CCV waitlist recovery.
The CCV cron currently excludes NodeHub request keys; empty-pool waitlisting
therefore needs its own durable retry reconciliation before claiming end-to-end
cold-pool completion. Production migration 0047 remains intentionally held.

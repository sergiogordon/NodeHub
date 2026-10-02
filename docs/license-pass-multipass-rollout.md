# License Pass preparation and rollout review

This implementation is local and issuance remains disabled. It was developed
from main `c0df463939f44f65a522bc63c24cdfd9d15cbd62` on the isolated branch
`feat/license-pass-safety-multipass`. No unpublished reply/trial work was imported.
There is no deployment, push, PR, real token, customer pool, provider write,
wallet signature, persistent grant, redemption, payment, email or model call in
this work. The local browser and issuance tests use synthetic licenses only.

Migration 0015 was reported applied and verified by the separate migration task
in staging at 22:51:25 UTC and production at 22:52:04 UTC. This implementation
did not perform or repeat that remote operation. **Migration 0016 requires a
separate schema review and approval before any remote execution.**

## Portal and compatibility

The account-scoped pass selector supports up to 20 independently named passes.
Creation saves a paused draft. Each pass has its own widget identity, token hash,
exclusive pool, a ULO input converted to the stored provider UNO percentage, duration,
minimum uptime, marketplace visibility, exact HTTPS origins, lifetime claim
budget and optional UTC expiry. Marketplace visibility requires at least 50%
UNO under the existing provider constraint; shares and uptime are whole percentages, duration is 1–12 months.

Tokens are generated locally only following the explicit integration-token
action. They are displayed once, stored hashed, and absent from frame URLs,
activity and account lists. Rotation invalidates the previous token and preserves
the pass's pause state. Resume and pause are separate actions. Unsaved edits can
be canceled; selecting a pass or changing account clears transient tokens and
selection. Responses from an obsolete selection are discarded. Revision checks
reject stale concurrent settings updates instead of overwriting them.

`/api/license-pass/passes` adds authenticated list/create/update operations.
Every settings route retains session, account ownership, host/origin, method,
content-type and bounded-body checks. Caller-supplied tenant selectors are
rejected. Existing single-pass config and activity routes remain compatible;
public HTTP claims through the legacy route require the new safety policy,
issuance kill switches and the same public rate limiter. With issuing disabled,
both public admission routes return 503 before spending any lifetime budget.
For migrated passes, writes on the legacy config endpoint also require
`expectedRevision`; unversioned/stale writes return 409 and clients must refresh.
Legacy reservation-only module/store helpers remain available for compatibility,
and cannot bypass policy through an HTTP route or issue through a legacy config.

Pausing, rotating or expiring a pass stops further authorized requests. This is
**local pass policy**, not provider token expiry. The upstream provider has no
verified code-expiry/revocation control here. Already issued code lifetime comes
from the verified provider lease readback. A provider call already in flight may
complete; local controls cannot undo its side effects. No redemption or device
binding has been added.

## Safety and pool conflicts

Issuance still requires the source-controlled reviewed provider boundaries and
both existing deployment kill switches. The additional
`NODEHUB_LICENSE_PASS_PILOT_TENANT` must equal one exact authenticated tenant ID;
missing values, lists, whitespace or a different tenant fail closed. No actual
pilot tenant or activation flag is configured by this branch.

The browser loader relays frame requests from the partner page so the browser's
actual Origin can be checked. It verifies frame origin/source; the frame verifies
parent origin/source/request key. Exact HTTPS origins allow neither wildcard
subdomains nor path matching. Origin restrictions are **not authentication**:
non-browser clients can forge Origin and public embed credentials are visible to
visitors. They complement scoped tokens, rate limiting, the pilot restriction
and durable cap; they are not complete abuse protection.

A license has one pool row per account. Adding it to a second pass produces
`POOL_CONFLICT`; the portal explains this rejection. Removing an available row
releases membership for explicit reassignment. Reserved, issued and uncertain
allocations stay locked. Disabled uncertain rows cannot be revived or moved by
refreshing inventory. Pool membership is configuration, not proof of continuing
provider eligibility.

Immediately before issuance, fresh owned-license reads bind the exact ID to the
authenticated wallet and retain flags, transit, bound/leased facts and lease
state. A newly reported restrictive fact wins over stale false values. V2
issuance requires explicit false flagged/transit facts; unknown facts fail
closed. Policy, token, pilot and kill switches are checked again at each provider
command boundary after fresh verification. The originally presented token hash
is retained through owner-session lookup and checked before activation, so early
rotation cannot silently authorize an old caller against a new config. Configuration races cannot select a
different tenant or pass. External provider state can still change after its
last read; no upstream atomic ownership/issuance primitive has been verified.

D1 admission atomically checks the pass identity, revision, token, state,
expiry and budget while claiming its exclusive pool row, inserting the visitor
reservation, job and allocation in one transaction. D1 batches execute
sequentially and roll back on failure ([Cloudflare D1 documentation](https://developers.cloudflare.com/d1/worker-api/d1-database/)).
The budget is conservative: **every admitted reservation counts forever**,
including expired, failed and ambiguous attempts. Retries with the same
pass/key reuse the existing reservation; they never refund budget or admit
another license. Owners may explicitly edit the budget; zero blocks admission.
Durable cap/locks hold across isolates. Production admission and issuance refuse
the ephemeral in-memory store; it is used only for local fixtures. The existing request limiter is an
additional deployment control, not the durable cap.

Session lookup failure uses an atomic cleanup that can release only an unstarted
reservation; a late duplicate cannot free another request's active license.
Activation uses a durable compare-and-set winner. A started activation that
times out/crashes is quarantined rather than returned to the pool. Unknown
provider outcomes are never automatically retried. Read-only owner
reconciliation verifies license identity and snapshotted share/uptime before
settling. Lease terms are snapshotted at reservation admission; pass edits do
not rewrite pending reservation terms or issued allocation history.

## Local-only migration 0016

`migrations/0016_license_pass_definitions.sql` is additive:

- Creates the per-pass definition table with separate widget/token uniqueness,
  revision, policy and validated lease settings.
- Copies legacy configs preserving IDs, hashes and settings, but pauses imports
  with a zero budget and empty origin allowlist for explicit review.
- Adds pass membership to existing pools and backfills by legacy tenant config.
  The existing tenant/license uniqueness remains the exclusive-pool lock.
- Adds reservation term snapshots and a pass-budget index; preserves encrypted
  code bytes, allocation history, jobs and existing single-pass config rows.

Before any separately approved remote application, review a database backup,
existing config validity (including marketplace/share combinations), unmatched
pool rows, unfinished reservations, token uniqueness, row counts and integrity.
Invalid legacy settings cause a migration failure instead of silently clamping
terms. The migration is a tracked one-time step, not an idempotent script to run
twice. Do not deploy this D1 adapter until 0016 has been separately approved,
applied and verified. Missing schema fails closed.

Rollback is an application rollback with all issuance gates off. Retain the
additive schema and historical records; no destructive down migration is
provided. The old config table stays frozen after V2 edits so the previous app
can still read its single-pass projection. New passes are hidden from that old
app. Its old pool view cannot distinguish multiple passes, so **never enable
old issuance after rollback**. Do not drop tables, delete claims, restore a
backup over issued history, rotate storage keys, or reassign issued/ambiguous
licenses as part of rollback. Reapplication and activation need separate review.

## Activation blockers and local review

Live issuing remains off. A later activation review must separately approve
0016 and deployment, choose the one pilot account and exact customer licenses,
approve each pass's terms/origins/budget, and verify the provider contract and
readback. Existing owner-session refresh/lifetime limits still block unattended
operation; no persistent grants or new secrets were introduced. The full BFF/CI verification is green after the authorized Windows compatibility
port; existing development dependency advisories remain in the validation report.

For a local review on Node 24: build, then run
`node scripts/license-pass-local-preview.mjs`. It binds only loopback port 8897,
uses an in-memory fixture store and rejects every provider transport call.
Restart it for a fresh fixture. Set `PLAYWRIGHT_MODULE_PATH` to the installed playwright-core entry module and
`BROWSER_EXECUTABLE_PATH` to a Chromium executable, then run `node scripts/license-pass-browser-check.mjs`.
The headless check blocks all non-loopback browser traffic, creates two fake passes/pools, exercises cancel/rotation/pause and
writes evidence at 375, 768, 1280 and 1440 px. It accepts no deployed target.

# Stale lease revocation proposal

**Status: implemented.** The exact endpoint contract is in
`docs/features/stale-leases/grok-stale-lease-revoke.md`. Read that document first; this one is kept
as the design record. Where the two differ, the implementation document wins:
the endpoints are `POST …/revoke/dry-run` and `POST …/revoke/execute` (not a
`mode` field), the input is `license_ids` (the server re-reads and binds each
`lease_ref`), the token lifetime is 15 minutes, the ledger is migration 0063,
and execute is behind `GROK_STALE_REVOKE_EXECUTE_ENABLED`. The stale rule is no longer
"`stale_confidence: "high"` only": it is lease start ≥ 90 days ago, no check-in
and no positive uptime in the window, with missing uptime counted as none. Claim
status now comes from CCV's signed claim-status endpoint.

Ending a lease has irreversible holder consequences that the captured contract
does not establish. The existing single-license command is `licenses.end-lease`
in `server/lease-actions.mjs`; it invokes `licenses_end_license_lease` with a
license ID. `server/license-pass-reissue-provider.mjs` shows owner-bound session
checks, a mutation fence, gating, and the single-license call. The bulk command
in `server/source-routes.mjs` is source-only; its presence does not establish
safe partial-failure or retry semantics.

## Scope

* Non-License-Pass leases only. **License Pass leases are excluded** and stay on
  the existing operator bulk-revoke path. Membership is checked against the
  License Pass allocation and pool records (`migrations/0006_license_pass.sql`,
  `migrations/0007_license_pass_operations.sql`) across their full lifecycle; an
  ambiguous or unreadable match is excluded (HOLD), never revoked.
* Input is a set of `lease_ref` values from the stale report. The server
  re-resolves each to a license and current lease; it never accepts a lease code
  from the caller.

## Proposed flow

1. **Gate.** Same signature, replay claim, and allowed tenant as the audience
   route, plus a separate environment gate that is off by default. Enabling the
   gate does not change the default mode.
2. **Dry run (default).** `POST …/stale-revoke` with `mode` omitted or
   `"dry_run"` returns a per-lease preview: `lease_ref`, `license_id`, masked
   code, the stale evidence (check-in, uptime counters, confidence), and one
   decision per lease: `revoke`, or `hold` with reasons (`license_pass`,
   `claim_status_unknown`, `claim_open`, `lease_changed`, `confidence_not_high`,
   `checkin_after_cutoff`, `positive_uptime`). Only `stale_confidence: "high"`
   candidates are proposed for revoke.
3. **Confirm token.** The preview returns a short-lived (≤10 min), single-use
   token: an HMAC over tenant, preview version, expiry, and the sorted exact set
   of `(license_id, lease_ref)` pairs proposed for revoke. Execution must present
   the token and the identical set. Any changed lease, added or removed item, or
   expired or reused token invalidates the whole confirmation.
4. **Execute.** `mode: "execute"` with the token. Per lease, immediately before
   dispatch: re-read ownership, current lease identity (must still match the
   `lease_ref`), License Pass membership, and claim status. Any change → `hold`.
5. **Batch cap and pacing.** At most 10 leases per execute call; concurrency 1;
   at least 1 s between provider writes; stop on `429` and return
   `retry_after_ms` with the remaining items untouched.
6. **Readback.** After each `licenses_end_license_lease`, read the license back.
   A confirmed end is `revoked`; anything else is `unconfirmed` and goes to
   reconciliation. It is never retried blindly.

## Idempotent audit log (proposed schema, not a migration)

A future migration would add the next numbered file in `migrations/`; it is
shown inline here only so it can be reviewed.

```sql
CREATE TABLE grok_lease_revoke_ledger (
  tenant_id TEXT NOT NULL,
  lease_ref TEXT NOT NULL,           -- lr_… only; never a lease code
  license_id TEXT NOT NULL,
  confirm_digest TEXT NOT NULL,      -- SHA-256 of the confirm token
  state TEXT NOT NULL CHECK (state IN ('claimed','dispatched','revoked','unconfirmed','held','failed')),
  hold_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, lease_ref)
);
CREATE INDEX grok_lease_revoke_ledger_confirm ON grok_lease_revoke_ledger (tenant_id, confirm_digest);
```

* Claim a row (`INSERT … ON CONFLICT DO NOTHING`) before any provider call. A
  conflicting row means the lease was already handled: return its state, do not
  dispatch again.
* Move to `dispatched` before the provider call and to `revoked` /
  `unconfirmed` / `failed` after readback. The request returns only after the
  ledger write it depends on has landed (`hydrate()`/`flush()` boundary in
  `server/bff.mjs`).
* Audit events carry `lease_ref`, `license_id`, state, and reason only; no
  credentials, emails, or full lease codes.

## Claim hold dependency

`server/early-match-verify.mjs` accepts claims in a request and projects
verification results. `migrations/0039_early_match_inventory.sql` stores
inventory and audience snapshots, not an authoritative list of open claims. The
claim-hold source of truth is missing, so **unknown claim status means HOLD**:
until an authoritative, current claim-status integration (or a synchronized hold
ledger with defined freshness and failure semantics) exists, every lease is held
for `claim_status_unknown` and the execute step revokes nothing. An inventory
snapshot cannot prove that no claim is open.

## Tests a future implementation needs

Disabled by default; dry run by default; token bound to the exact set (add,
remove, or swap one lease → rejected); lease replaced between preview and
execute → held; License Pass lease → held; unknown claim status → held;
ambiguous provider outcome → `unconfirmed`, not retried; replayed execute →
idempotent, no second dispatch; batch cap and 429 stop.

## Daily uptime evidence

See `docs/features/stale-leases/grok-stale-report.md`, "Can NodeHub see 90 days of uptime per
license?". In short: `statistics_license_daily` supports a 90-day per-license
range, but observations can be sparse or `null`; missing and `null` days are
unknown, never zero. No live call was made for this assessment.

The provider's `get_lease_id_by_license` response identifies the lease with
`leaseCode` (`docs/architecture/unetwork-api-map.md`); the inventory row's `leaseId` is the
same code. A report must not expose it under another name. The inventory schema
includes `leaseUserId` but does not establish that it is a wallet address
(`server/schemas.mjs`, `assertLicenseList`); an unverified user ID must not be
labeled as a wallet.

# Grok stale-lease revoke

Bulk revoke for stale leases that are **not** License Pass leases. License Pass
leases stay on `/api/operator/license-pass/bulk-revoke`, which this change does
not touch. The design came from `docs/grok-stale-lease-revoke-proposal.md`. The
candidate list comes from `GET /api/automation/grok-licenses/stale-report`
(`docs/grok-stale-report.md`).

Implementation: `server/grok-stale-lease-revoke.mjs`. Audit store:
`server/storage/d1-grok-stale-revoke-store.mjs`. Migration:
`migrations/0063_grok_stale_lease_revoke.sql`. Route wiring: `server/bff.mjs`.
Registry: `server/route-registry.mjs`.

**Today every lease is held.** NodeHub has no source of early-match claim status
(see "Claim holds"), so the dry run returns `claim_status_unknown` for every
lease. It issues no confirm token, and execute has nothing to revoke. Revokes
can only happen once a claim-status source is wired in.

## Endpoints

| Method | Path | Effect |
| --- | --- | --- |
| `POST` | `/api/automation/grok-licenses/revoke/dry-run` | Reads only. Returns the would-revoke and skipped lists plus a confirm token. |
| `POST` | `/api/automation/grok-licenses/revoke/execute` | Ends leases. Off unless `GROK_STALE_REVOKE_EXECUTE_ENABLED=1`. |

### Authentication

Both endpoints use the same signature as the other Grok automation routes:

| Header | Value |
| --- | --- |
| `content-type` | `application/json` |
| `x-grok-timestamp` | Unix epoch milliseconds, within 300 s of server time |
| `x-grok-signature` | lowercase hex `HMAC-SHA256(NODEHUB_GROK_BOT_HMAC_SECRET, "<timestamp>.POST.<path>.<raw body>")` |

* A query string is refused, and the body can be at most 8192 bytes.
* Each signature can be used once. It is recorded in the shared replay store (D1 `automation_hmac_replays`).
* `tenantId` must be the broadcast tenant (`NODEHUB_GROK_BROADCAST_TENANT_ID`, else `NODEHUB_COMMUNITY_DEFAULT_TENANT_ID`).
* `NODEHUB_GROK_BROADCAST_KILL_SWITCH=1` disables both endpoints with `503 GROK_BROADCAST_DISABLED`.
* Reads use the tenant's stored provider session (`requireTenantSession`, `account.read`).

### Dry run

Request:

```json
{ "tenantId": "acct_…", "license_ids": ["<license id>", "…"] }
```

* `license_ids`: 1–10 unique ids (`[A-Za-z0-9_-]{1,128}`). More than 10 returns `400 GROK_STALE_REVOKE_BATCH_TOO_LARGE`.
* Any other key returns `400 GROK_STALE_REVOKE_REQUEST_INVALID`. This is how a caller-supplied claim status is refused.

Reads made: one `licenses.ids` call, then three per license (`licenses.list` for
that license, `lease.id-by-license`, and `statistics_license_daily` for 90 days),
spaced at least 100 ms apart. It also runs one D1 query for License Pass
membership and one call to the claim resolver.

Response `200`:

```json
{
  "ok": true,
  "mode": "dry_run",
  "generated_at": "2026-11-17T12:00:00.000Z",
  "cutoff": "2026-08-20T00:00:00.000Z",
  "window_days": 90,
  "claim_status_source": "unavailable",
  "would_revoke": [
    {
      "license_id": "<license id>",
      "lease_ref": "lr_0123456789abcdef",
      "lease_code_masked": "****WXYZ",
      "lessee": { "user_id": "<lessee user id or null>" },
      "lease_start": "2026-01-01T00:00:00.000Z",
      "lease_end": "2027-01-01T00:00:00.000Z",
      "last_checkin": { "at": null },
      "uptime": { "window_start": "2026-08-20", "window_end": "2026-11-17", "days_requested": 90,
                  "days_with_positive_uptime": 0, "days_zero": 90, "days_unknown": 0 }
    }
  ],
  "skipped": [
    { "license_id": "<license id>", "lease_ref": "lr_…", "lease_code_masked": "****ABCD",
      "reason": "claim_status_unknown", "reasons": ["claim_status_unknown", "stale_evidence_insufficient"] }
  ],
  "confirm_token": "gsrc1.<payload>.<mac>",
  "confirm_expires_at": "2026-11-17T12:15:00.000Z",
  "execute_enabled": false,
  "rate_limited": false,
  "retry_after_ms": 0,
  "partial_reason": null
}
```

* `lease_ref` and `lease_code_masked` use the stale report's definitions: the same keyed reference and the same last-4 mask. The response never includes a full lease code.
* `confirm_token` is `null` when `would_revoke` is empty.
* A provider `429` or `401` stops the walk. The current license and every later one are skipped with `upstream_error`, and `partial_reason` is set to `rate_limited` or `session_unavailable`.

### Skip reason codes

`reason` is the first matching code in the order below. `reasons` lists every
code that applied.

| Code | Meaning |
| --- | --- |
| `not_found` | License is not in the tenant's `licenses.ids` |
| `not_leased` | No current lease (dry run), or `licenses.ids` reports `isLeased !== true` |
| `already_ended` | Lease end is in the past, or (execute) the lease is gone since the dry run |
| `upstream_error` | Inventory row, lease, or uptime read failed; or a `429` or `401` stopped the walk |
| `license_pass_lease` | License appears in `license_pass_pool`, `license_pass_reservations`, or `license_pass_ready_leases` for the tenant, in any state |
| `license_pass_status_unknown` | The License Pass membership query failed (for example, D1 unavailable) |
| `early_match_claim_open` / `early_match_claim_approved` / `early_match_claim_needs_review` | The claim resolver reports that claim state |
| `claim_status_unknown` | The resolver has no answer, returned anything other than `none`, or failed. **This is every lease today.** |
| `lease_changed` | (execute) The current lease's `lease_ref` differs from the one bound in the token |
| `prior_attempt_unresolved` | (execute) An earlier batch dispatched this lease and its outcome is `dispatching`, `revoked`, or `unconfirmed` |
| `recent_checkin` | `last_checkin.at` is at or after the cutoff (today − 89 days, 00:00 UTC) |
| `recent_uptime` | At least one day in the 90-day window has positive uptime |
| `stale_evidence_insufficient` | Not a stale-report candidate with `stale_confidence: "high"`. Any unknown or missing uptime day, an unparseable check-in, or a missing row counts. |

A lease is proposed for revoke only if none of these codes apply.

### Confirm token

The token has the form `gsrc1.<base64url(JSON)>.<base64url(HMAC-SHA256)>`. Its
key is derived from `NODEHUB_GROK_BOT_HMAC_SECRET` using a domain-separation
label (`nodehub/grok-stale-revoke/confirm/v1`). No new secret is needed.

* The payload binds the tenant, the sorted exact set of `[license_id, lease_ref]` pairs, a SHA-256 digest of that set, the expiry, and a 128-bit nonce.
* **Lifetime: 15 minutes.** A token is also refused if its expiry is more than 15 minutes in the future.
* The token is stateless. It is made **single-use** on execute: its SHA-256 is inserted as the primary key of `grok_stale_revoke_batches` before any provider call.
* Rotating the Grok secret invalidates every outstanding token and changes every `lease_ref`.

### Execute

Request:

```json
{ "tenantId": "acct_…", "confirm_token": "gsrc1.…", "license_ids": ["<license id>", "…"] }
```

Checks run in this order. Each failure stops the request before any provider
write:

| Status | Code | Cause |
| --- | --- | --- |
| 403 | `GROK_BROADCAST_TENANT_FORBIDDEN` | Not the allowed tenant |
| 503 | `GROK_BROADCAST_DISABLED` | Kill switch on |
| 403 | `GROK_STALE_REVOKE_FEATURE_DISABLED` | `GROK_STALE_REVOKE_EXECUTE_ENABLED` is not `1` (**the default**) |
| 503 | `GROK_STALE_REVOKE_WRITES_DISABLED` | `UNETWORK_LIVE_MUTATIONS` is not `1`, or `licenses.end-lease` is not `liveAccepted` |
| 400 | `GROK_STALE_REVOKE_TOKEN_INVALID` | Malformed, tampered, or other-tenant token |
| 409 | `GROK_STALE_REVOKE_TOKEN_EXPIRED` | Token past its 15-minute lifetime |
| 409 | `GROK_STALE_REVOKE_SET_MISMATCH` | `license_ids` is not exactly the token's set (extra, missing, or swapped ids). The token is **not** spent. |
| 503 | `GROK_STALE_REVOKE_AUDIT_UNAVAILABLE` | Batch row could not be written (missing table, missing binding, D1 error). The system fails closed. |
| 409 | `GROK_STALE_REVOKE_TOKEN_REPLAYED` | Token already used. Nothing is re-attempted. |

Then, for each license, one at a time in sorted order:

1. Re-run every rule live: License Pass membership (D1), claim resolver, inventory row, lease, and 90-day uptime. The current `lease_ref` must also equal the bound one. State that changed since the dry run is caught here.
2. If any rule fails, write an attempt row (`skipped` or `already_ended`) and move on. Already ended is a recorded no-op.
3. Otherwise, insert a `dispatching` attempt row. The partial unique index on `(tenant_id, lease_ref)` refuses it if an earlier batch has a live dispatch for that lease, and the lease is reported as `prior_attempt_unresolved`.
4. Wait until at least **1 s** has passed since the previous end-lease call (concurrency 1).
5. Send `licenses_end_license_lease` with `{ licenseId }`. This is the same `licenses.end-lease` command (`server/lease-actions.mjs`) and provider HTTP client the License Pass revoke uses.
6. Read back with the strict lease read the License Pass revoke uses (`readLicensePassLease`, literal-null JSON):
   * no lease → `revoked`
   * the provider call errored and the same lease is still present → `failed` (`provider_error`; a later reviewed batch may retry)
   * the provider call succeeded but the lease is still present → `unconfirmed` (`lease_still_present`)
   * the readback failed → `unconfirmed` (`readback_failed`)

   `unconfirmed` is never retried automatically.
7. Update the attempt row to the outcome. If that update fails, the row stays `dispatching`, which blocks any re-dispatch, and the rest of the batch is `not_attempted` (`audit_unavailable`).

A provider `429` on end-lease, or a `429`/`401` on a re-check read, stops the
batch. Every remaining license is `not_attempted`. Because the token is already
spent, run a new dry run for those licenses.

Response `200`:

```json
{
  "ok": true,
  "mode": "execute",
  "executed_at": "2026-11-17T12:05:00.000Z",
  "claim_status_source": "unavailable",
  "results": [
    { "license_id": "<id>", "lease_ref": "lr_…", "status": "revoked", "reason": null },
    { "license_id": "<id>", "lease_ref": "lr_…", "status": "skipped", "reason": "recent_checkin", "reasons": ["recent_checkin"] }
  ],
  "summary": { "revoked": 1, "unconfirmed": 0, "failed": 0, "already_ended": 0, "skipped": 1, "not_attempted": 0 },
  "rate_limited": false,
  "retry_after_ms": 0,
  "partial_reason": null
}
```

A batch of 10 makes up to about 51 provider calls and takes at least 9 s
because of the end-lease spacing.

### Other errors (both endpoints)

| Status | Code |
| --- | --- |
| 400 | `GROK_STALE_REVOKE_REQUEST_INVALID`, `GROK_STALE_REVOKE_BATCH_TOO_LARGE`, `ULO_REPLY_TENANT_INVALID` |
| 401 | `ULO_REPLY_GROK_AUTH_EXPIRED` / `ULO_REPLY_GROK_AUTH_INVALID`, or a session error / `UPSTREAM_SUBJECT_MISMATCH` |
| 405 | `METHOD_NOT_ALLOWED` |
| 409 | `ULO_REPLY_GROK_REPLAY` |
| 429 | `GROK_STALE_REVOKE_RATE_LIMITED` (the identity read was throttled on dry run) |
| 503 | `ULO_REPLY_GROK_AUTH_DISABLED`, `ULO_REPLY_GROK_REPLAY_UNAVAILABLE` |

## Audit ledger (migration 0063)

`migrations/0063_grok_stale_lease_revoke.sql` creates two tables:

* `grok_stale_revoke_batches`, keyed by the token's SHA-256. Stores tenant, set digest, count, `started`/`finished`.
* `grok_stale_revoke_attempts`, one row per license per batch. Stores `license_id`, `lease_ref`, `state` (`dispatching`, `revoked`, `unconfirmed`, `failed`, `already_ended`, `skipped`, `not_attempted`), `reason`, and timestamps.
* A partial unique index on `(tenant_id, lease_ref)` where state is `dispatching`/`revoked`/`unconfirmed` means a lease is dispatched at most once until someone reconciles it.

Writes go directly to D1 and are awaited. They do not go through the
`hydrate()`/`flush()` adapter, so no provider call is sent before its row has
landed. No lease code, token, email, or wallet is stored. A live deployment
without the `DB` binding uses a store that always fails, so execute returns
`503 GROK_STALE_REVOKE_AUDIT_UNAVAILABLE`.

**Apply 0063 before enabling execute.** If the table is missing, execute fails
closed. The dry run also queries the License Pass tables, which already exist.

## Claim holds

NodeHub cannot see early-match claim state:

* `server/early-match-verify.mjs` only receives claims inside a CCV verify request and returns projections. It stores nothing.
* `migrations/0039_early_match_inventory.sql` (`early_match_snapshots`, `early_match_license_rows`, `early_match_audience_rows`) stores license, lease, and lessee snapshots, not claims.
* The CCV calls NodeHub makes (`server/license-pass-admission.mjs`: `nodehub-admission`, `nodehub-revocation`) are License Pass proofs, not claim lists. NodeHub has no CCV Supabase sync.

So the only resolver wired in is `unknownClaimStatuses`
(`claim_status_source: "unavailable"`). It returns no answer, and every lease is
held as `claim_status_unknown`. That covers the leases that are not in CCV
Supabase (about 623 at the last count) as well as the ones that are. The
resolver interface is `claimStatuses.read({ tenantId, licenseIds }) →
Map<licenseId, "open" | "approved" | "needs_review" | "none" | "unknown">`. Only
an explicit `"none"` releases a lease. Anything else, a missing entry, or a
thrown error holds it.

Releasing the hold needs one of these:

1. **A signed CCV claim-status endpoint.** For example, `POST <CCV origin>/api/public/nodehub-early-match-claims` taking `{ accountId, licenseIds[] }` (at most 10). It returns per-license status `open|approved|needs_review|none` for every claim lifecycle, plus `as_of`. A license CCV has never seen must come back as `unknown`, not `none`. The response must be authenticated, either with an HMAC under a new shared secret stored as a Worker Secret or with the same proof scheme the admission endpoint uses. Freshness should be bounded (for example, `as_of` within 5 minutes), and execute should call it again for each license.
2. **A synchronized hold ledger in D1**, pushed by CCV. It needs a defined freshness limit, and a stale or missing sync must mean `unknown`.

Neither is part of this change. No secret or config was added.

## Flags

| Variable | Default | Effect |
| --- | --- | --- |
| `GROK_STALE_REVOKE_EXECUTE_ENABLED` | absent (off) | `1` makes execute reachable. Anything else returns `403 GROK_STALE_REVOKE_FEATURE_DISABLED`. |
| `UNETWORK_LIVE_MUTATIONS` | deployment | Must be `1`, the same deployment opt-in every provider write needs |
| `NODEHUB_GROK_BROADCAST_KILL_SWITCH` | off | `1` disables dry run and execute |

Do not add `GROK_STALE_REVOKE_EXECUTE_ENABLED` to `wrangler.jsonc` for
production. Set it as a Worker variable only for the execute window, then
remove it.

## Rollout

1. **Migration.** `npx wrangler d1 migrations apply <db> --remote` for 0063, as an operator step after review. Do not touch 0047.
2. **Deploy with execute off.** Merge, then run the `NodeHub production (manual)` Workers Builds trigger for the merged SHA and `cf:smoke`. Execute returns `403 feature_disabled`.
3. **Dry run.** Use stale-report candidates, 10 per call. Today every lease returns `claim_status_unknown`; stop here until a claim source exists (see "Claim holds").
4. **Serg approves the list.** He reviews `would_revoke` by `license_id`, `lease_ref`, and masked code.
5. **Enable execute.** Set `GROK_STALE_REVOKE_EXECUTE_ENABLED=1` as a Worker variable.
6. **Execute in batches of 10.** Use a fresh dry run and token for each batch, and run execute within 15 minutes. Review `unconfirmed` and `failed` results before the next batch. A `prior_attempt_unresolved` hold needs manual reconciliation.
7. **Disable execute** when finished.

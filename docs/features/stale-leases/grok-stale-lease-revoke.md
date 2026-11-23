# Grok stale-lease revoke

Bulk revoke for stale leases that are **not** License Pass leases. License Pass
leases stay on `/api/operator/license-pass/bulk-revoke`, which this change does
not touch. The design came from `docs/features/stale-leases/grok-stale-lease-revoke-proposal.md`. The
candidate list comes from `GET /api/automation/grok-licenses/stale-report`
(`docs/features/stale-leases/grok-stale-report.md`).

Implementation: `server/grok-stale-lease-revoke.mjs`. Audit store:
`server/storage/d1-grok-stale-revoke-store.mjs`. Migration:
`migrations/0063_grok_stale_lease_revoke.sql`. Route wiring: `server/bff.mjs`.
Registry: `server/route-registry.mjs`.

Claim status comes from CCV's signed, read-only claim-status endpoint (see
"Claim holds"), through `server/ccv-claim-status-client.mjs`. **Until
`CCV_NODEHUB_CLAIM_STATUS_SECRET` is set on both Workers, every lease is held**
as `claim_status_unknown`, the dry run issues no confirm token, and execute has
nothing to revoke.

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
membership and one signed CCV claim-status request for the batch.

Response `200`:

```json
{
  "ok": true,
  "mode": "dry_run",
  "generated_at": "2026-11-17T12:00:00.000Z",
  "cutoff": "2026-08-20T00:00:00.000Z",
  "window_days": 90,
  "claim_status_source": "ccv",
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
      "reason": "early_match_claim_paid_or_qualified", "reasons": ["early_match_claim_paid_or_qualified", "recent_checkin"] }
  ],
  "confirm_token": "gsrc1.<payload>.<mac>",
  "confirm_expires_at": "2026-11-17T12:15:00.000Z",
  "execute_enabled": false,
  "rate_limited": false,
  "retry_after_ms": 0,
  "partial_reason": null
}
```

* `claim_status_source` is `"ccv"` when the CCV secret is configured, else `"unavailable"`.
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
| `early_match_claim_paid_or_qualified` | CCV: some claim for the license was ever approved for payout or paid (`paid_or_qualified`) |
| `early_match_claim_open` | CCV: a claim is new and unreviewed (`open`) |
| `early_match_claim_needs_review` | CCV: a claim is waiting on review (`needs_review`) |
| `claim_status_unknown` | CCV answered `unknown` (license not in CCV, ambiguous linkage, CCV-side read error), returned an unrecognized value, or gave no answer (secret missing, timeout, non-200, bad response, stale `as_of`) |
| `lease_changed` | (execute) The current lease's `lease_ref` differs from the one bound in the token |
| `prior_attempt_unresolved` | (execute) An earlier batch dispatched this lease and its outcome is `dispatching`, `revoked`, or `unconfirmed` |
| `lease_start_unknown` | Neither the lease read (`startAt`) nor the inventory row (`leaseFrom`) gives a parseable lease start |
| `lease_too_recent` | The lease started after today − 90 days, 00:00 UTC |
| `recent_checkin` | `last_checkin.at` is at or after the cutoff (today − 89 days, 00:00 UTC) |
| `recent_uptime` | At least one day in the 90-day window has positive uptime |
| `stale_evidence_insufficient` | Only when stale evidence could not be read: the inventory row is missing, the check-in value is unparseable, or the uptime history read failed (each normally also gives `upstream_error`). Missing or `null` uptime days no longer produce it. |

A lease is proposed for revoke only if none of these codes apply.

### Stale rule

The dry run and execute use the stale report's `classifyStale`
(`docs/features/stale-leases/grok-stale-report.md`, "Stale rule"), so the report's `stale_candidate`
and the dry run agree. A lease is stale only when **all** hold:

1. `lease_start` is known and on or before today − 90 days (00:00 UTC). Unknown → `lease_start_unknown`.
2. No check-in at or after the cutoff (today − 89 days). Never checked in counts as no check-in. Otherwise → `recent_checkin`.
3. No day in the 90-day window with positive uptime. A missing or `null` day counts as no uptime. Otherwise → `recent_uptime`.

Execute re-checks all three live, per license, before the end-lease call.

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
  "claim_status_source": "ccv",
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

A dispatch row is inserted only when the NodeHub agent's ledger
(`agent_lease_attempts`, migration 0067) has no end in progress, unresolved, or
made in the last 24 hours for that license. **Apply 0067 too:** without the table
execute fails closed.

**Apply 0063 before enabling execute.** If the table is missing, execute fails
closed. The dry run also queries the License Pass tables, which already exist.

## Claim holds

Per license, CCV looks at **all** of its early-match claims, past and present,
and answers one bucket. NodeHub maps it to a hold:

| CCV claim state | CCV bucket | NodeHub |
| --- | --- | --- |
| `payout_status = paid`, `review_status = paid`, `review_status = approved_for_payout`, a non-failed payout attempt, or a paid-ledger row (ever, even if a later claim was rejected) | `paid_or_qualified` | hold `early_match_claim_paid_or_qualified` |
| `review_status = needs_review` | `needs_review` | hold `early_match_claim_needs_review` |
| `review_status = new` | `open` | hold `early_match_claim_open` |
| any other or future status; license not in CCV; ambiguous linkage; CCV read error | `unknown` | hold `claim_status_unknown` |
| only `rejected_below_threshold` / `rejected_duplicate` / `rejected_unclear` / `rejected_other` (unpaid) | `rejected_only` | **release** |
| no claims | `none` | **release** |
| (no answer: secret missing, timeout, non-200, bad signature, bad or stale response) | — | hold `claim_status_unknown` |

Precedence when a license has several claims: `paid_or_qualified`, then
`needs_review`, `open`, `unknown`, `rejected_only`, `none`. Only `none` and
`rejected_only` release a lease. Anything NodeHub does not recognize holds
(`claimHoldReason` in `server/grok-stale-lease-revoke.mjs`).

### Linkage (CCV side)

For each license L, compared case-insensitively:

1. **Direct:** claims (including archived and soft-deleted) whose `canonical_license_id`, `submitted_license_id`, or `ocr_license_id` is L, plus `early_match_paid_license_ids` rows for L.
2. **Lessee:** CCV's `licenses` rows for L (any status) give the lessee emails (`assigned_email`, and the emails of the owning lead and of leads linked to the row). A claim from one of those emails (`submitted_email` or `paypal_email`) that names **no** license could be L's: if it is not rejected, L is `unknown`. A lessee claim that names a different license is not L's.
3. **Not in CCV:** L with no `licenses` row, or no resolvable lessee email, is `unknown` unless a direct claim gives a more specific hold. This covers the ~623 leased licenses CCV never issued.
4. Any Supabase error, a truncated result (500 rows), or more than 20 lessee emails in a batch makes the whole batch `unknown`.

### CCV endpoint contract

`POST https://unetwork.crowncapitalventures.us/api/integrations/nodehub/early-match-claim-status`
(CCV repo: `docs/nodehub-claim-status.md`).

| Header | Value |
| --- | --- |
| `content-type` | `application/json` |
| `x-ccv-claim-status-timestamp` | Unix epoch milliseconds; CCV accepts ±5 minutes |
| `x-ccv-claim-status-signature` | lowercase hex `HMAC-SHA256(CCV_NODEHUB_CLAIM_STATUS_SECRET, "<timestamp>.POST./api/integrations/nodehub/early-match-claim-status.<raw body>")` |

* Request: `{"license_ids": [...]}`, 1–10 ids.
* Response `200`: `{"version":1,"as_of":"<ISO>","results":[{"license_id","claim_status","claim_count"}]}`. No emails, wallets, names, amounts, or claim ids.
* CCV answers `503` when its secret is unset, `401` for a missing, wrong, or out-of-window signature, `400` for a bad body or more than 10 ids, and `403` on staging (`CCV_STAGING=true`).
* CCV does only service-role Supabase reads: no writes, Slack, email, or webhooks.
* Shared test vector, pinned in both repos: secret `nodehub-claim-status-test-vector-secret-0001`, timestamp `1763467200000`, body `{"license_ids":["LicA_01","lic-b-02"]}` → `51c9bd64f55b131ce7fd6bdeec7a630d12f484a472b6f179d3052c5c1a2282aa`.

### NodeHub client

`server/ccv-claim-status-client.mjs`, wired in `server/bff.mjs`:

* Batches of at most 10 ids, one signed request each, 10 s timeout (a 3 s timeout aborted most production batches), no redirects, response capped at 4 KiB.
* `as_of` must be within 5 minutes of NodeHub's clock and `version` must be `1`. Ids NodeHub did not ask about are ignored; a duplicate entry or an unrecognized status becomes `unknown`.
* Any failure leaves the batch's licenses without an answer, which holds them as `claim_status_unknown`.
* Without `CCV_NODEHUB_CLAIM_STATUS_SECRET` (or with one under 32 characters), the client makes no request and reports `claim_status_source: "unavailable"`: every lease is held, as before.
* Execute calls CCV again for each license immediately before its end-lease.

## Flags

| Variable | Default | Effect |
| --- | --- | --- |
| `GROK_STALE_REVOKE_EXECUTE_ENABLED` | absent (off) | `1` makes execute reachable. Anything else returns `403 GROK_STALE_REVOKE_FEATURE_DISABLED`. |
| `UNETWORK_LIVE_MUTATIONS` | deployment | Must be `1`, the same deployment opt-in every provider write needs |
| `NODEHUB_GROK_BROADCAST_KILL_SWITCH` | off | `1` disables dry run and execute |
| `CCV_NODEHUB_CLAIM_STATUS_SECRET` | absent (every lease held) | **Worker Secret.** Shared HMAC key for the CCV claim-status endpoint. Must be the same value on **both** Workers, `ccv-unetwork` and NodeHub production `nodehub`, before anything is released. Never in `wrangler.jsonc`, `.env`, or the repository. |
| `CCV_CLAIM_STATUS_BASE_URL` | `https://unetwork.crowncapitalventures.us` (code default) | Optional, non-secret. A bare `https` origin; anything else disables the client (every lease held). Not set in `wrangler.jsonc`. |

Do not add `GROK_STALE_REVOKE_EXECUTE_ENABLED` to `wrangler.jsonc` for
production. Set it as a Worker variable only for the execute window, then
remove it.

## Rollout

1. **Set the secret on both Workers.** Generate one value (at least 32 characters) and set `CCV_NODEHUB_CLAIM_STATUS_SECRET` as a Worker Secret on `ccv-unetwork` and on NodeHub production `nodehub`. Nothing is released until both have it.
2. **Deploy CCV** with the claim-status endpoint. Without the secret it answers `503`; on staging it answers `403`.
3. **Apply 0063.** `npx wrangler d1 migrations apply <db> --remote`, as an operator step after review. Do not touch 0047.
4. **Deploy NodeHub with execute off.** Merge, then run the `NodeHub production (manual)` Workers Builds trigger for the merged SHA and `cf:smoke`. Execute returns `403 GROK_STALE_REVOKE_FEATURE_DISABLED`.
5. **Dry run.** Use stale-report candidates, 10 per call. Check that `claim_status_source` is `"ccv"`; if it is `"unavailable"`, the secret is missing and every lease is held.
6. **Serg approves the list.** He reviews `would_revoke` by `license_id`, `lease_ref`, and masked code.
7. **Enable execute.** Set `GROK_STALE_REVOKE_EXECUTE_ENABLED=1` as a Worker variable.
8. **Execute in batches of 10.** Use a fresh dry run and token for each batch, and run execute within 15 minutes. Review `unconfirmed` and `failed` results before the next batch. A `prior_attempt_unresolved` hold needs manual reconciliation.
9. **Disable execute** when finished.

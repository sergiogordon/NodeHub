# Grok stale-lease report

`GET /api/automation/grok-licenses/stale-report` lets the Grok automation caller
list stale ULO leases without a manual Licenses export. It is read-only: it
issues no provider writes, calls no new Unetwork endpoint, and persists nothing
except the HMAC replay claim every signed route already records.

Implementation: `server/grok-stale-lease-report.mjs`. Route wiring:
`server/bff.mjs` (next to the broadcast audience route). Registry entry:
`server/route-registry.mjs` (`method: "GET"`, `readOnly: true`,
`scope: "grok_hmac"`, `humanApprovalRequired: false`).

## Authentication and tenant scope

Identical to `GET /api/automation/grok-broadcast/audience`:

| Header | Value |
| --- | --- |
| `x-grok-timestamp` | Unix epoch milliseconds; must be within 300 s of server time |
| `x-grok-signature` | lowercase hex `HMAC-SHA256(NODEHUB_GROK_BOT_HMAC_SECRET, "<timestamp>.GET.<path+query>.")` |

* The signed path is the exact request path **including the query string**
  (`/api/automation/grok-licenses/stale-report?tenantId=…&limit=…`) and the
  body is empty (`server/ulo-reply-hmac.mjs`).
* Each signature is claimed once in the shared replay store
  (`server/storage/grok-hmac-replay-store.mjs`, D1 `automation_hmac_replays`).
  Live mode fails closed without the D1 binding.
* `tenantId` must be the broadcast tenant from `grokBroadcastGlobalConfig`
  (`NODEHUB_GROK_BROADCAST_TENANT_ID`, else `NODEHUB_COMMUNITY_DEFAULT_TENANT_ID`).
  `NODEHUB_GROK_BROADCAST_KILL_SWITCH=1` disables the report too. The broadcast
  master switch and broadcast preferences are **not** required, because this
  route sends nothing.
* Reads use the tenant's stored provider session (`requireTenantSession`) and
  require `account.read`.

Query shape (allowed keys, no duplicates, `tenantId` present) is checked before
the signature; value validation happens after it.

## Query parameters

| Name | Default | Rules |
| --- | --- | --- |
| `tenantId` | required | `acct_` id; must be the allowed tenant |
| `limit` | `25` | integer 1–50; number of leased licenses **scanned** this page |
| `since` | today (UTC) − 89 days | `YYYY-MM-DD`; not earlier than today − 89 days, not in the future |
| `include_daily` | `0` | `0` or `1`; adds a per-day `daily` array to each item |
| `stale_only` | `0` | `0` or `1`; return only `stale_candidate: true` items (scan is still `limit` licenses) |
| `cursor` | none | opaque `next_cursor` from a previous page |

The cursor is `base64url(JSON).base64url(mac)` where the MAC is a truncated
HMAC-SHA256 bound to the tenant, using a key derived from the Grok secret with a
domain-separation label. It carries the window start, the `stale_only` filter,
and the first license id still to process. A modified, forged, or other-tenant
cursor is `400 GROK_STALE_REPORT_CURSOR_INVALID`; passing a different `since` or
`stale_only` alongside a cursor is also rejected. A cursor whose window has
fallen outside the 90-day limit is `400 GROK_STALE_REPORT_CURSOR_EXPIRED`;
start a new walk. `limit` and `include_daily` may change between pages.

Licenses are walked in ascending `license_id` order, so a license added or
removed mid-walk does not shift later pages.

## Response (200)

```json
{
  "ok": true,
  "generated_at": "2026-11-17T12:00:00.000Z",
  "cutoff": "2026-08-20T00:00:00.000Z",
  "window_days": 90,
  "uptime_coverage": {
    "source": "statistics_license_daily",
    "max_days": 90,
    "note": "statistics_license_daily is requested per license for at most 90 UTC days. Rows can be sparse: a missing date or a null uptime is counted as unknown, never as zero."
  },
  "items": [
    {
      "license_id": "<license id>",
      "lease_ref": "lr_0123456789abcdef",
      "lease_code_masked": "****WXYZ",
      "lessee": { "user_id": "<lessee user id or null>", "wallet": null },
      "wallet_source": "unavailable",
      "lease_start": "2026-01-01T00:00:00.000Z",
      "lease_end": null,
      "lease_dates_note": "lease start/end are not present on this inventory row",
      "last_checkin": { "at": null, "source": "inventory.validationLastSuccessAt" },
      "uptime_history": {
        "window_start": "2026-08-20",
        "window_end": "2026-11-17",
        "days_requested": 90,
        "days_observed": 3,
        "days_with_positive_uptime": 0,
        "days_zero": 2,
        "days_unknown": 88,
        "source": "statistics_license_daily"
      },
      "stale_candidate": true,
      "stale_confidence": "partial",
      "stale_reasons": ["checkin_missing", "no_positive_uptime_in_window", "uptime_days_unknown"]
    }
  ],
  "next_cursor": "<opaque or null>",
  "page": { "limit": 25, "count": 1, "scanned": 25 },
  "rate_limited": false,
  "retry_after_ms": 0,
  "partial_reason": null
}
```

The response never includes the tenant session, the Grok secret, owner wallet,
or a full lease code.

### Item fields

* `lease_ref`: `"lr_"` + first 16 hex of HMAC-SHA256 over `tenantId + "\n" +
  leaseCode`, keyed by a key derived from `NODEHUB_GROK_BOT_HMAC_SECRET` with a
  domain-separation label. It is stable across requests and pages, cannot be
  reversed to a lease code by brute force without the secret, and differs per
  tenant. Rotating the Grok secret changes every `lease_ref`. Production
  `licenses_get_licenses` rows carry no `leaseId`, so when the row has no code
  the report reads `lease.id-by-license` for that license and uses its
  `leaseCode` (and its `startAt`/`endAt` for missing lease dates). `null` only
  when neither read yields a code.
* `lease_code_masked`: `****` + last 4 characters; just `****` for codes shorter
  than 8 characters.
* No native lease id is reported: the inventory row's `leaseId` **is** the lease
  code (`server/live-data.mjs`, `readOwnedMessagingTarget` compares
  `row.leaseId` with `lease.leaseCode`), so no distinct id exists.
* `lessee.user_id` is the inventory row's `leaseUserId`. The inventory does not
  expose a lessee wallet (`server/schemas.mjs`, `assertLicenseList` field list),
  so `wallet` is `null` and `wallet_source` is `"unavailable"`. No extra
  `lease.id-by-license` call is made to look one up. `"inventory"` is reserved
  for a future validated inventory field.
* `lease_start`/`lease_end` are the row's `leaseFrom`/`leaseTo`, else `null`
  with `lease_dates_note`.
* `last_checkin.at` is the row's `validationLastSuccessAt`, normalized to ISO, or
  `null`.
* `uptime_history`: `days_unknown = days_requested − days_with_positive_uptime −
  days_zero`, so a missing date and a `null` uptime both count as unknown.
  `days_observed` is the number of rows the provider returned (including rows
  with `null` uptime). If the history read fails, the counters are `null` and
  `unavailable: true`. With `include_daily=1`, `daily` lists every requested
  date as `{ date, uptime, state: "positive"|"zero"|"unknown", observed }`.

### Stale rule

`cutoff` is `since` at 00:00 UTC. This is the same rule the revoke dry run and
execute apply (`classifyStale` in `server/grok-stale-lease-report.mjs`), so a
`stale_candidate` here is what the dry run would not skip for staleness.

* `stale_candidate` is `true` only when all hold:
  1. `lease_start` is known and on or before `cutoff` − 1 day (today − 90 days,
     00:00 UTC): the lease was assigned at least 90 days ago. The start comes
     from the lease read (`startAt`), else the row's `leaseFrom`. An unknown or
     unparseable start is never a candidate.
  2. the inventory row was read and `last_checkin.at` is `null` (never checked
     in) or earlier than `cutoff`;
  3. the history read succeeded and `days_with_positive_uptime === 0`. A missing
     date or a `null` uptime counts as **no uptime**: a window with no known day
     at all is a candidate.
  4. the window is the full 90 days (`since` omitted or equal to the earliest
     allowed day). A shorter window cannot prove 90 days without activity.
* `stale_confidence` is informational: `"high"` when every window day was
  observed with a known uptime, `"partial"` when some were missing or null,
  `"insufficient"` only when evidence could not be read (no inventory row, an
  unparseable check-in, or the history read failed).
* `stale_reasons` (in order): `window_shorter_than_90_days` when it applies; one
  lease-start reason (`lease_start_before_cutoff`, `lease_start_after_cutoff`,
  `lease_start_unknown`); one check-in reason (`checkin_missing`,
  `checkin_before_cutoff`, `checkin_after_cutoff`, `checkin_unparseable`,
  `inventory_row_unavailable`); one uptime reason
  (`no_positive_uptime_in_window`, `positive_uptime_observed`,
  `uptime_history_unavailable`); and `uptime_days_unknown` when some days are
  unknown. `uptime_all_days_unknown` is no longer emitted.

A candidate is a report, not a decision; see
`docs/features/stale-leases/grok-stale-lease-revoke-proposal.md`.

## Pacing and partial pages

Per page: one `licenses.ids` read, then two or three reads per leased license
(`licenses.list` filtered to that license, `statistics_license_daily`, and
`lease.id-by-license` when the row has no lease code).

* Concurrency 3; at least 100 ms between upstream call starts.
* Call budget 90 per request. Three calls are reserved per license before it
  starts, so a page processes at most 29 licenses and returns a resumable
  `budget_exhausted` page beyond that.
* A provider `429` (`ProviderError` `PROVIDER_HTTP_429` with `retryAfterMs` from
  `Retry-After`, `server/provider-http.mjs`) stops new work.

When work stops early the response is still `200` with `rate_limited: true`,
`retry_after_ms` (the provider's `Retry-After`, minimum 1000 ms; `0` for budget
exhaustion), `partial_reason` (`"rate_limited"` or `"budget_exhausted"`), the
completed licenses in order, and `next_cursor` at the **first license not fully
processed**. Work that finished after a gap is discarded and repeated on the next
page, so no license is skipped. A `429` on the identity read returns no items and
a cursor that repeats the current page.

## Errors

Error body: `{ "error": { "code": "<CODE>" } }`.

| Status | Code | Cause |
| --- | --- | --- |
| 400 | `GROK_STALE_REPORT_REQUEST_INVALID` | unknown or duplicate query key, missing `tenantId` |
| 400 | `ULO_REPLY_TENANT_INVALID` | malformed `tenantId` |
| 400 | `GROK_STALE_REPORT_LIMIT_INVALID` | `limit` not an integer 1–50 |
| 400 | `GROK_STALE_REPORT_SINCE_INVALID` | `since` malformed, older than 90 days, or in the future |
| 400 | `GROK_STALE_REPORT_FLAG_INVALID` | `include_daily`/`stale_only` not `0` or `1` |
| 400 | `GROK_STALE_REPORT_CURSOR_INVALID` | malformed, tampered, or mismatched cursor |
| 400 | `GROK_STALE_REPORT_CURSOR_EXPIRED` | cursor window no longer within 90 days |
| 401 | `ULO_REPLY_GROK_AUTH_EXPIRED` / `ULO_REPLY_GROK_AUTH_INVALID` | missing, stale, or wrong signature |
| 401 | session error from `requireTenantSession`, or `UPSTREAM_SUBJECT_MISMATCH` | stored tenant session unusable or bound to another subject |
| 403 | `GROK_BROADCAST_TENANT_FORBIDDEN` | tenant is not the allowed tenant |
| 405 | `METHOD_NOT_ALLOWED` | not `GET` |
| 409 | `ULO_REPLY_GROK_REPLAY` | signature already used |
| 503 | `ULO_REPLY_GROK_AUTH_DISABLED` | Grok secret not configured |
| 503 | `ULO_REPLY_GROK_REPLAY_UNAVAILABLE` | replay store unavailable |
| 503 | `GROK_BROADCAST_DISABLED` | kill switch on |

## Can NodeHub see 90 days of uptime per license?

Yes, as a request; not as a guarantee of complete data.

* `statistics_license_daily` takes `{ licenseId, startDate, endDate }` and returns
  `{ date, uptime | null, sumMicros, allocationCount, buckets[] }` per UTC day
  (`docs/architecture/unetwork-api-map.md`, `statistics.license-daily` row).
* `validateLicenseHistoryRange` accepts any range shorter than 365 UTC days, and
  the existing history route offers a 90-day selection
  (`server/license-history.mjs`, `parseLicenseHistoryQuery` and
  `validateLicenseHistoryRange`).
* `readLicenseDailyHistory` reads it only for a license in the verified
  membership list and normalizes rows (`server/live-data.mjs`,
  `readLicenseDailyHistory`; `server/license-history.mjs`,
  `normalizeLicenseHistory`).
* The schema keeps `uptime: null` as unknown and never coerces it to zero
  (`server/schemas.mjs`, `assertStatisticsLicenseDaily`).
* Rows can be sparse: the provider may omit dates or report `null` uptime, and the
  earlier comparison never loaded populated real history through NodeHub
  (`docs/unetwork-api/native-dashboard-progress.md`, "Per-license history
  implementation"). The report therefore counts missing and null days as unknown
  and lowers confidence instead of inferring zero.

No live call was made to establish this; it follows from the captured contract
and the code above.

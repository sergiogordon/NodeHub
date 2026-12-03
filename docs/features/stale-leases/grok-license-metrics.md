# Grok per-license metrics

`GET /api/automation/grok-licenses/metrics` returns one license's recent uptime,
last check-in, bound/leased status and daily earnings so an ops agent can answer
a ULO's "why no incentives" in one call. It is read-only: no provider writes, no
writes to leases or the reply queue, and nothing persisted except the HMAC replay
claim every signed route records.

Implementation: `server/grok-license-metrics.mjs`. Route wiring: `server/bff.mjs`
(next to the stale report). Registry entry: `server/route-registry.mjs`
(`method: "GET"`, `readOnly: true`, `scope: "grok_hmac"`,
`humanApprovalRequired: false`). Delta: `docs/context72-production/grok-license-metrics-delta.json`.

## Authentication and tenant scope

Identical to [`stale-report`](grok-stale-report.md): `x-grok-timestamp` (epoch ms,
within 300 s) and `x-grok-signature` = hex `HMAC-SHA256(secret, "<timestamp>.GET.<path+query>.")`
over the exact path **including the query string**; each signature is claimed
once; `tenantId` must be the broadcast tenant; `NODEHUB_GROK_BROADCAST_KILL_SWITCH=1`
disables it; reads use the tenant's stored provider session with `account.read`.

## Query parameters

| Name | Default | Rules |
| --- | --- | --- |
| `tenantId` | required | `acct_` id; must be the allowed tenant |
| `licenseId` / `conversationId` / `queueId` | exactly one required | `[A-Za-z0-9_-]{1,128}` |
| `days` | `7` | integer 1–30; length of the `daily` array and of `window_summary` |
| `fresh` | `0` | `1` skips the cache |

* `licenseId`: must be on the tenant's account (`404 LICENSE_NOT_AVAILABLE` otherwise).
* `queueId`: the reply-queue row's `licenseId` (`404 ULO_REPLY_QUEUE_NOT_FOUND`).
  The row is only read; its state is not changed.
* `conversationId`: resolved through the provider's conversation summary and
  bound to the session's UNO user (`404 ULO_REPLY_CONVERSATION_NOT_FOUND`,
  `401 UPSTREAM_SUBJECT_MISMATCH`). A conversation maps to exactly one license, so
  `items` always has one entry.

## Response (200)

```json
{
  "ok": true,
  "as_of": "2026-11-28T12:00:00.000Z",
  "generated_at": "2026-11-28T12:00:20.000Z",
  "cached": true,
  "cache_ttl_ms": 60000,
  "resolved_from": "licenseId",
  "window": { "days": 7, "start_date": "2026-11-22", "end_date": "2026-11-28", "timezone": "UTC", "current_day_partial": true },
  "uptime_coverage": { "source": "statistics_license_daily", "max_days": 30, "note": "…" },
  "items": [{
    "license_id": "0x…",
    "status": { "bound": true, "leased": true, "alias": null },
    "lease_start": "2026-01-01T00:00:00.000Z",
    "lease_end": null,
    "last_checkin": { "at": "2026-11-27T08:30:00.000Z", "source": "inventory.validationLastSuccessAt", "inventory_row_available": true },
    "last_positive_uptime_date": "2026-11-28",
    "uptime": {
      "d7":  { "days": 7,  "uptime_pct": 50, "days_observed": 3, "days_with_positive_uptime": 2, "days_unknown": 4, "earnings_micros": "2000015" },
      "d30": { "days": 30, "uptime_pct": 50, "days_observed": 5, "days_with_positive_uptime": 3, "days_unknown": 25, "earnings_micros": "2000015" }
    },
    "window_summary": { "…same shape, for the requested days…" },
    "daily": [{ "date": "2026-11-28", "uptime": 0.5, "uptime_pct": 50, "state": "positive", "earnings_micros": "10", "observed": true }]
  }]
}
```

* `uptime_pct` is the mean of the daily uptime fractions the provider reported
  (0–100, one decimal). A missing date or null uptime is `unknown` and **excluded**,
  never counted as zero; `days_observed` says how many days the figure rests on.
  `uptime_pct: null` means no data at all. Always read it with `days_observed`.
* `earnings_micros` is the sum of `statistics_license_daily` reward micros
  (strings, 1,000,000 micros = $1). Days with no row count as 0 earnings.
* The current UTC day is partial. `as_of` is when NodeHub read the provider,
  not when the device was last seen. `last_checkin` is the provider's last
  successful validation.
* The figure is derived from daily rows, so it can differ slightly from the
  provider's own `uptime7d` that the ULO reply drafts quote (`statistics.license-performance`).
  That source can't be filtered to one license without paging the fleet, so it is
  not used here.

## Cost and caching

Two provider reads per request, run in parallel: `licenses.list` with the
`licenseId` (a point read: ownership proof, bound/leased flags, alias, lease
dates, last check-in) and `statistics.license-daily` for 30 days. The account-wide
`licenses.ids` read is made only when the point row omits `isBound` or `isLeased`
(then one extra read, matched by exact license id). `queueId` adds one local
D1/store read, `conversationId` one provider read. The history read starts before
ownership is confirmed; its result is used only after the point row has proven
ownership, and an unowned license returns 404 with no data.

A failed `licenses.list` read is an error response, never a silent
`last_checkin: null`: `401` and `429` keep their meaning, a missing license is `404`,
and every other inventory failure (timeout, provider refusal, bad schema) is
`502 GROK_LICENSE_METRICS_INVENTORY_UNAVAILABLE`. A failed history read passes the
provider status through. The wallet-ownership check lives only in the provider
adapter (`UPSTREAM_SUBJECT_MISMATCH` 401); this module adds only the exact
license-id match. `inventory_row_available`
is therefore always `true` on success.

The provider-read result is cached per tenant+license for 60 s per server
instance (best effort; serverless instances don't share it), so repeated calls
with different `days` are free. `fresh=1` bypasses it. A cached entry is used only
while the UTC date still equals the date it was built for, so the window never
ends on yesterday after midnight UTC. Earnings micros are signed: negative
daily values and totals are reported as-is, never as zero. There is no pagination or
retry loop.

The response carries `Cache-Control: no-store`: it is per-license ops data on a
signed route whose requests are unique (timestamp + signature), so shared or
browser caches would add nothing and risk retaining it. Caching is server-side only.

## Errors

`400 GROK_LICENSE_METRICS_REQUEST_INVALID` (unknown/duplicate key, checked before
the signature), `GROK_LICENSE_METRICS_SELECTOR_INVALID`, `…_DAYS_INVALID`,
`…_FLAG_INVALID`, `404 …_LICENSE_UNRESOLVED`, `403 GROK_BROADCAST_TENANT_FORBIDDEN`,
`503 GROK_BROADCAST_DISABLED`, plus the signature errors of the other signed routes.

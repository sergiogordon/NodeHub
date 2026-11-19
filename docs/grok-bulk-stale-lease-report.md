# Grok bulk stale-lease report

The report reads live NodeHub lease evidence and CCV Early Match claim status.
It writes only NodeHub D1 audit and Grok replay records. It has no lease
mutation, confirm-token, or scheduled entry point.

## API

All paths below start with `/api/automation/grok-licenses/bulk-stale-report`.
Every request uses the existing Grok HMAC and broadcast tenant scope and
honors the broadcast kill switch.

| Method and path suffix | Input | Response |
| --- | --- | --- |
| `POST` with no suffix | JSON `{"tenantId":"acct_…","run_id":"<UUIDv4>"}` | Creates the run or advances its saved cursor. HTTP 202 with `status: "pending"` or 200 with `status: "complete"`. |
| `GET /status` | Query `tenantId` and `run_id` | HTTP 200 with cursor and summary for a pending or complete run. |
| `GET /results` | Query `tenantId`, `run_id`, and optional `format=json\|csv` | HTTP 200 with the complete JSON report by default, or a CSV attachment. HTTP 409 while the run is pending. |

Status and JSON export return HTTP 404 for an unknown run. A fresh signature is
required for every call, including retries. Replaying the same signature returns
HTTP 409. A request for another tenant returns HTTP 403.

The first POST freezes `as_of`. Each POST takes a short step and saves its
progress before responding. NodeHub loads the leased identity list once,
reads live inventory 100 at a time, and checks up to 20 leases per step with
three workers sharing a 100 ms provider start interval. The cursor reports
`next_inventory_offset`, `inventory_complete`, and `next_page_index` when a page
still has work. A concurrent step or provider pause can return HTTP 202
with `retry_after_ms`. A provider 429 pauses the cursor using its
`Retry-After` when available. The crash-recovery lock expires after 90 seconds.
Resume by POSTing the same run ID. POSTing a completed run ID returns its
completed status. Missing leased IDs from a shifted inventory page are
included with `inventory_row_unavailable`.

The cutoff is exactly `as_of - 90 × 24 hours`. A lease can start at the cutoff.
A check-in at or after the cutoff holds it, including a newer live check-in
that prevents verifying what the last check-in was at `as_of`. A lease with no recorded check-in passes the check-in gate. Daily uptime is read from the cutoff UTC day through the
`as_of` UTC day, inclusive. Any positive bucket holds the license.
`cutoff_day_positive` identifies positive evidence on the cutoff day, where
the provider supplies a date without the activity time. Missing days and
null uptime count as no positive uptime. An unavailable history read holds
a lease that otherwise passes the filters.

A single signed CCV request covers the leased IDs on each nonempty page.
Only `none` and `rejected_only` pass the claim gate. Current, historical and
ambiguous claims are evaluated at page-read time. License Pass membership
also holds a license.

Each result has `license_id`, `lease_start`, `last_checkin`, `uptime`,
`claim_status`, `eligible`, and `hold_reason`. Early holds may have
`uptime: null` because they need no history read. A missing or unavailable
timestamp is null. JSON status and export include `summary.leased`,
`summary.reported`, `summary.eligible`, and exclusive `summary.by_reason`
counts, including `eligible`. CSV expands the uptime summary into columns.
The report uses live evidence collected over the run. CCV claims, inventory,
and uptime reads do not form a single cross-system snapshot.

## Trigger and fetch

Use Bash, Python 3, curl and jq. Use one new UUID per monthly run and retain it
in the scheduler's run state before the first POST. To resume, set `run_id`
to the retained value through `BULK_STALE_RUN_ID` and run the same loop. The example stores exports in
files with owner-only permissions.

```bash
set -euo pipefail
umask 077
export NODEHUB_GROK_BOT_HMAC_SECRET='<existing Grok HMAC secret>'
nodehub='https://manage.unetworknodes.io'
tenant_id='<allowed acct_ tenant ID>'
base='/api/automation/grok-licenses/bulk-stale-report'
run_id="${BULK_STALE_RUN_ID:-$(python3 -c 'import uuid; print(uuid.uuid4())')}"
printf '%s\n' "$run_id" > "bulk-stale-${run_id}.run-id"
body="$(jq -cn --arg tenant "$tenant_id" --arg run "$run_id" '{tenantId:$tenant,run_id:$run}')"
query="tenantId=${tenant_id}&run_id=${run_id}"

signed_request() {
  local method="$1" target="$2" raw_body="${3-}"
  local -a args=()
  if [[ "$method" == POST ]]; then
    args=(--header 'Content-Type: application/json' --data-binary "$raw_body")
  fi
  python3 - "$method" "$target" "$raw_body" <<'PY' | curl --silent --show-error --fail-with-body --max-time 60 --header @- --request "$method" "${args[@]}" "${nodehub}${target}"
import hashlib, hmac, os, sys, time
method, path, body = sys.argv[1:]
timestamp = str(time.time_ns() // 1_000_000)
message = f"{timestamp}.{method}.{path}.{body}".encode()
signature = hmac.new(os.environ["NODEHUB_GROK_BOT_HMAC_SECRET"].encode(), message, hashlib.sha256).hexdigest()
print(f"x-grok-timestamp: {timestamp}")
print(f"x-grok-signature: {signature}")
PY
}

while true; do
  step="$(signed_request POST "$base" "$body")"
  [[ "$(jq -er '.status' <<<"$step")" == complete ]] && break
  if [[ "$(jq -r '.pause_reason // empty' <<<"$step")" == provider_session_unavailable ]]; then
    printf 'Tenant session unavailable. Retain run ID %s and resume after recovery.\n' "$run_id" >&2
    exit 1
  fi
  sleep "$(jq -r '(.retry_after_ms // 0) / 1000 | [., 0.2] | max' <<<"$step")"
done

signed_request GET "$base/status?$query" > "bulk-stale-${run_id}-status.json"
signed_request GET "$base/results?$query&format=json" > "bulk-stale-${run_id}.json"
signed_request GET "$base/results?$query&format=csv" > "bulk-stale-${run_id}.csv"
```

The signature covers the exact path and query in the URL and the exact raw
POST body. GET uses an empty body, leaving the final dot in the HMAC message.
The two headers are passed directly to curl. For scripts, inject the
existing secret from the scheduler's secret store instead of keeping it in a file.

## Rollout

The CCV bulk claim endpoint and its read-only Supabase function are dependencies.
After approval, apply the CCV migration and deploy CCV first. Apply NodeHub D1
migration `0064_grok_bulk_stale_lease_report.sql` before deploying NodeHub.
The existing `CCV_NODEHUB_CLAIM_STATUS_SECRET` and
`NODEHUB_GROK_BOT_HMAC_SECRET` are reused.

# Storage key rotation (re-key inside the Worker)

The production Worker's `NODEHUB_STORAGE_KEY` was never saved anywhere, and
Worker Secrets are write-only, so the encrypted D1 columns cannot be decrypted
anywhere except inside that Worker. Before D1 data can move to another host,
the Worker must re-encrypt every envelope under a new key that the operator
does hold. The new host only ever receives the new key.

This runbook does not deploy anything by itself. Every step that touches the
production Worker (setting a secret, deploying, calling the route) needs Serg's
explicit OK in the conversation, as AGENTS.md and CLAUDE.md require.

## How it works

| Mode | Secrets set | Writes | Reads |
| --- | --- | --- | --- |
| legacy | `NODEHUB_STORAGE_KEY` | `v1` | `v1` (`v2` rejected). Exactly the behaviour before rotation existed. |
| rotating | `NODEHUB_STORAGE_KEY` + `NODEHUB_STORAGE_KEY_NEXT` (different) | `v2` | `v1` and `v2` |
| next-only | `NODEHUB_STORAGE_KEY_NEXT` | `v2` | `v2`; a `v1` row fails closed with `STORAGE_V1_KEY_UNAVAILABLE` |

- `v2` envelopes use per-purpose keys derived by HKDF from
  `NODEHUB_STORAGE_KEY_NEXT` with the salt `nodehub-storage-v2`. The record
  identity (AAD) of every row is unchanged, so a ciphertext still cannot be
  moved to another row.
- A new key equal to the old one, or a malformed key, is refused at startup
  (`assertProductionConfig` reports `PRODUCTION_ENCRYPTED_STORAGE_REQUIRED`).
- HMAC pseudonyms (wallet-login lockout subjects, License Pass admission
  windows and bulk response fingerprints) are lookup keys, not envelopes, and
  cannot be re-keyed. They keep using the old key while it is set; in
  next-only mode they start over under the new key. All of them are
  short-lived rate-limit or in-flight values.
- Once `NODEHUB_STORAGE_KEY_NEXT` is set, never remove it again: rows written
  after that point are `v2` and only the new key opens them.

### What gets re-keyed

`POST /api/operator/storage/rekey` walks these tables, in this order:

| Target | Store | Encrypted columns |
| --- | --- | --- |
| `auth_challenges` | wallet sessions | `message` |
| `sessions` | wallet sessions | `encrypted_access_token`, `encrypted_refresh_token` |
| `license_pass_reservations` | License Pass | `lease_code` |
| `license_pass_ready_leases` | License Pass | `lease_code` |
| `lease_extension_actions` | lease extension | `selection_`, `before_`, `proposed_`, `result_ciphertext` |
| `support_ai_settings` | Luna settings | `payload` |
| `support_runs` | support runs (incl. owner-manual) | `payload` |
| `support_runs.community_budget` | community generation budget | `payload` (`scope_id LIKE 'community-budget-%'`) |
| `messaging_outbox` | hosted messaging | `payload` |
| `community_records`, `community_jobs` | broadcast community | `payload` |
| `luna_knowledge` | Luna knowledge | `payload` (chunked) |
| `luna_guide_jobs`, `_files`, `_pages`, `_sections` | Luna guides | `payload` (chunked) |

Tenants, audit events, fleet scans, license index, earning history and
message scans hold no envelopes. A table the deployment does not have yet is
reported as `missing` and skipped.

Each page selects rows that still hold a `v1` envelope (`ORDER BY rowid`),
opens each value with the old key and that row's own AAD, seals it as `v2`
under the same AAD, and writes it back with a compare-and-set on the old
ciphertext. Nothing else in the row changes. Rows that will not open are left
untouched and counted as `unreadable`; rows a request rewrote in between are
counted as `raced` (the request already wrote `v2`). A support run that is
still `RUN_IN_PROGRESS` and was updated in the last 15 minutes is `deferred`,
because its completion is a compare-and-set on the stored envelope; run the
re-key again later for those.

## Runbook

### 1. Generate the new key and save it first

On a trusted machine:

```bash
openssl rand -hex 32
```

Save the 64-hex value in the password manager (item name such as
`NodeHub storage key v2 (NODEHUB_STORAGE_KEY_NEXT)`) **before** it goes
anywhere else, and confirm the saved copy reads back. This value is the only
way to decrypt the data after the move. Do not paste it into chat, tickets,
docs, shell history files or the repository.

Generate the operator token the same way (a separate value, also saved in the
password manager) and compute its SHA-256 for the Worker:

```bash
openssl rand -hex 32                      # the bearer token, keep it private
printf '%s' '<token>' | shasum -a 256     # the value for the Worker secret
```

### 2. Set the Worker secrets (needs Serg's OK)

From a clean checkout, with the production account selected:

```bash
npx wrangler secret put NODEHUB_STORAGE_KEY_NEXT --env production          # paste the new key
npx wrangler secret put NODEHUB_OPERATOR_REKEY_TOKEN_SHA256 --env production  # paste the SHA-256 hex
```

Do not touch `NODEHUB_STORAGE_KEY`. A secret change takes effect for new
isolates immediately; the Worker is now in rotating mode and writes `v2`.
The code must already be released (Worker half of the release path in
AGENTS.md) for `NODEHUB_STORAGE_KEY_NEXT` to be understood; on an older
version the secret is ignored.

### 3. Run and monitor the re-key

Check the starting point (names and counts only):

```bash
curl -sS https://manage.unetworknodes.io/api/operator/storage/rekey \
  -H "authorization: Bearer $REKEY_TOKEN"
```

`mode` must be `rotating`. `remaining` is the number of rows that still hold a
`v1` envelope, with a per-table breakdown.

Then call the step until `cursor` is `null`. Each call does at most `maxPages`
pages of `pageSize` rows (defaults 8 and 10; caps 20 and 100). One page costs
two D1 calls, so the defaults stay well inside the Free plan's ~50
subrequests per invocation. Lower them if a call hits the CPU limit.

```bash
cursor=null
while :; do
  body=$(jq -cn --argjson cursor "$cursor" '{cursor: $cursor, pageSize: 10, maxPages: 8} | if .cursor == null then del(.cursor) else . end')
  response=$(curl -sS -X POST https://manage.unetworknodes.io/api/operator/storage/rekey \
    -H "authorization: Bearer $REKEY_TOKEN" -H 'content-type: application/json' -d "$body")
  echo "$response" | jq -c '{done, pages, tables: (.tables | map_values({rewritten, unreadable, deferred, raced, remaining}))}'
  cursor=$(echo "$response" | jq -c '.cursor')
  [ "$cursor" = "null" ] && break
  sleep 1
done
```

The cursor is only a table name and a rowid. The step is idempotent and safe
to stop and restart at any point, including from no cursor.

Responses that are not `200`:

| Code | Meaning |
| --- | --- |
| `STORAGE_REKEY_DISABLED` (503) | `NODEHUB_OPERATOR_REKEY_TOKEN_SHA256` is not set |
| `STORAGE_REKEY_UNAUTHORIZED` (401) | wrong or missing bearer token |
| `STORAGE_REKEY_REQUIRES_BOTH_KEYS` (409) | not in rotating mode |
| `STORAGE_KEY_ROTATION_INVALID` (503) | new key malformed or equal to the old key |
| `STORAGE_REKEY_CURSOR_INVALID` (400) | a cursor this deployment did not issue |

### 4. Confirm zero v1 rows

Run the `GET` again. The target is `"remaining": 0`. If some rows remain:

- `deferred` support runs: wait 15 minutes and run the loop again.
- `unreadable` rows: they did not open with the old key and their own AAD,
  so they were already unreadable to the application. They are left exactly as
  they were. Look at which table reports them before deciding anything; they
  cannot be moved in readable form.

Only when `remaining` is 0 (or every remaining row is understood) export D1.
The export now contains only `v2` envelopes, readable with the key in the
password manager.

### 5. On the new host

Configure only `NODEHUB_STORAGE_KEY_NEXT` (the value from the password
manager); never the old key. The application runs in next-only mode, and the
same `GET` (with the operator token configured there) reports `mode:
"next-only"` and should still show `"remaining": 0`. Any `v1` row it reports is
data the new host cannot read.

After the cutover, remove `NODEHUB_OPERATOR_REKEY_TOKEN_SHA256` from the
Worker to disable the route.

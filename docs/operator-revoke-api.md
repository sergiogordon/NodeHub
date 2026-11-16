# Operator revoke API

`POST /api/operator/license-pass/revoke` is a server-to-server endpoint. Send `Authorization: Bearer <token>` and a JSON object with exactly one of `licenseId` or `leadId`, a `reason` (`TEST_LEAD`, `REFUND`, `FRAUD`, or `ADMIN`), and optionally `allocationId`, `dryRun`, and `idempotencyKey`. The allocation identifier is the reservation ID. The endpoint does not grant browser CORS access. A missing or invalid token returns 401; an unset or blank `NODEHUB_OPERATOR_REVOKE_TOKEN_SHA256` disables the route with 503.

Dry-run is the default. It returns `status: "dry_run"`, `wouldRevoke`, a masked license ID, pool and allocation state, whether the lease read found a live lease, and its start and end times. It never returns the lease code. Set `dryRun` to `false` to request execution; the client also sends `execute: true` when `--execute` is supplied.

Execution requires all three flags: `NODEHUB_LICENSE_PASS_OPERATOR_REVOKE_ENABLED=1`, `NODEHUB_LICENSE_PASS_REVOKE_ENABLED=1`, and `UNETWORK_LIVE_MUTATIONS=1`. They default off. Operator execution always uses the safe readback path, regardless of `NODEHUB_LICENSE_PASS_REVOKE_SAFE_READBACK`; that separate flag enables the same safety path for the existing public revoke route.

Responses use these statuses:

- `dry_run`: preview only.
- `revoked`: confirmation completed; `alreadyRevoked: true` identifies a replay or previously settled allocation.
- `unknown_retry`: the outcome is uncertain or confirmation is pending. Retry with the same idempotency key; do not issue a new provider end call.
- `refused`: no revoke was performed; `reasonCode` explains the refusal.

Every response includes `old_code_rejection: "unverified"`. Rejection of an old code has not been verified.

Supply an `idempotencyKey` of 16–128 letters, digits, underscores or hyphens to bind retries to the original target and allocation. Without one, NodeHub hashes `targetType:target:reason:UTC-day` as the key. The same key replays the stored result; a dry-run therefore consumes its key, so use a different key for execution. Reusing a key for a different target or reason returns `IDEMPOTENCY_KEY_CONFLICT`.

Before ending a lease, NodeHub attributes it to the pass by its code hash where available, with the recorded end time as a secondary check. The end dispatch is durably fenced before the call. Confirmation requires two completed 200/JSON-null lease reads at least `NODEHUB_LICENSE_PASS_REVOKE_CONFIRM_DELAY_MS` apart (default 30000 ms), plus a complete unleased and unbound list row. Confirmed rows enter cooldown for `NODEHUB_LICENSE_PASS_REVOKE_COOLDOWN_MINUTES` (default 15); uncertain rows stay quarantined until a later retry obtains the required confirmation. Cooldown promotion belongs to the later reconciliation job.

CCV currently sends NodeHub a request key and email for admission, while the lead ID remains in CCV; NodeHub stores only a digest of the request key and email. Historical lead IDs therefore cannot be resolved, and an unknown lead returns `LEAD_NOT_RESOLVABLE`. Going forward, CCV must include its canonical lead UUID as `leadId` in the **pinned admission callback response** alongside the existing `version`, `admitted` and `widgetTokenHash` fields. NodeHub binds that attested ID to the reservation when the operator flag is enabled. Merely adding an untrusted lead ID to the caller's allocation request is insufficient. If the mapping cannot be persisted, issuance remains valid but lead lookup fails closed; use the license ID until the mapping is available.

## Token setup

The following is a procedure for Serg to run locally only after approval. It creates a random hexadecimal token in a new mode-0600 file, then pipes its SHA-256 digest to the Worker secret command without printing either value. The token file must not already exist.

```sh
install -d -m 700 /home/box/.secrets
umask 077
node -e 'const {randomBytes}=require("node:crypto"); const {writeFileSync}=require("node:fs"); writeFileSync(process.argv[1], randomBytes(32).toString("hex"), {mode:0o600,flag:"wx"})' /home/box/.secrets/nodehub-operator-revoke-token
node -e 'const {createHash}=require("node:crypto"); const {readFileSync}=require("node:fs"); process.stdout.write(createHash("sha256").update(readFileSync(process.argv[1],"utf8").trim()).digest("hex"))' /home/box/.secrets/nodehub-operator-revoke-token | env -u CLOUDFLARE_API_TOKEN wrangler secret put NODEHUB_OPERATOR_REVOKE_TOKEN_SHA256
```

Alternatively, compute the hexadecimal SHA-256 locally and enter it as the Worker secret through the Cloudflare dashboard. Store only the digest as the Worker secret; keep the raw token in the private file. Do not put either value in the repository, command history, or logs. No token or secret is created by this change.

## Client

The client reads `/home/box/.secrets/nodehub-operator-revoke-token`, or the path named by `NODEHUB_OPERATOR_TOKEN_FILE`, and refuses a file with permissions broader than 0600. For example, run `node scripts/operator-revoke.mjs --lead <id> --reason ADMIN` (or use `--license <id>`). Add `--execute` to request execution; `--idempotency-key` and `--base-url` are optional. The default base URL is `https://manage.unetworknodes.io`.

The client prints the JSON result and returns distinct exit codes: `0` for `revoked`, `2` for `dry_run`, `3` for `unknown_retry`, `4` for `refused`, and `5` for a client, transport, or unrecognized-response error. Because a preview is not execution, its exit code is intentionally distinct from a confirmed revoke.

Migrations `0057_license_pass_safe_revoke.sql` and `0057_operator_revoke.sql` are additive files and have not been applied. Operator requests, including rejected credentials when the route is configured, write an audit row with a hashed license ID or attested lead ID, status, and whether the provider end call was dispatched; it never records credentials, email, or lease codes. A completely disabled route with both the token secret unset and operator flag off returns before auditing. Do not merge or deploy without owner approval.

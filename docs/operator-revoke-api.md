# Operator revoke API (under construction)

**The server endpoint and its safeguards are not implemented yet. Do not use the client to perform revocations.** The existing public License Pass revoke route has a different authorization model and must not be treated as this API.

The intended endpoint is `POST /api/operator/license-pass/revoke`. It will accept exactly one of `licenseId` or `leadId`, a reason (`TEST_LEAD`, `REFUND`, `FRAUD`, or `ADMIN`), and an optional idempotency key. Dry-run is the default; execution is intended to require `dryRun: false`, `execute: true`, `NODEHUB_LICENSE_PASS_OPERATOR_REVOKE_ENABLED=1`, and the existing revoke and live-mutation flags. Results will carry `old_code_rejection: "unverified"`: rejection of an old code has not been verified.

The planned statuses are `dry_run`, `revoked`, `unknown_retry`, and `refused`. An uncertain provider outcome must never trigger a second end call on retry; the durable implementation and delayed confirmation are still outstanding. A revoked license must enter cooldown and must not be allocated until a later reconciliation process promotes it.

The existing CCV admission stores a digest of the request key and email, not a lead identifier. A future mapping must bind the CCV lead identifier to the verified admission and reservation. Sending a caller-supplied lead identifier without a matching CCV attestation would not establish that binding. Until both sides support it, a lead cannot be resolved safely.

Once the endpoint is implemented and approved, Serg can generate a random token locally, place the raw value in `/home/box/.secrets/nodehub-operator-revoke-token` with mode `0600`, compute its SHA-256 digest locally, and store only the digest as the Worker secret `NODEHUB_OPERATOR_REVOKE_TOKEN_SHA256` using the Cloudflare dashboard or `wrangler secret put`. Do not put either value in a repository, command history, or logs. The token must be dedicated to this route. No token or secret has been created by this change.

The client reads the token from that file, or from the path named by `NODEHUB_OPERATOR_TOKEN_FILE`. Its intended invocation is `node scripts/operator-revoke.mjs --lead <id> --reason ADMIN` (or `--license <id>`). Add `--execute` only when execution is explicitly intended; `--idempotency-key` and `--base-url` are optional. The client is provided for review only until the server implementation is complete.

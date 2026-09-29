# CCV Early Match verification boundary

NodeHub exposes one server-to-server endpoint for CCV:

`POST /api/integrations/ccv/early-match/verify`

The endpoint is intentionally absent from the browser app read registry. It is
available only in live mode, accepts requests without a browser `Origin`, and
requires a server-held bearer token. A deployment must also configure
`CCV_EARLY_MATCH_TENANT_IDS` as a comma-separated allowlist of NodeHub account
IDs. The account ID in a request is checked against that allowlist before
NodeHub resolves the account's already owner-authorized session. Caller-supplied
wallets and node IDs are rejected. The service token grants no access to
NodeHub's mutation routes.

The input is bounded to 25 claims per account batch. Each claim carries a
correlation UUID and either an exact license ID, a visible truncated screenshot
identifier, or both so NodeHub can validate the visible characters against the
customer-supplied ID. A truncated identifier must show at least three leading
characters and four trailing characters. Send separate calls for separate
allowlisted accounts. The request body must be JSON and no larger than 16 KiB.

```json
{
  "version": 2,
  "accountId": "acct_<configured-account-id>",
  "claims": [
    { "claimId": "00000000-0000-4000-8000-000000000001", "visibleIdentifier": "lic…nse-1" }
  ]
}
```

NodeHub resolves truncated selectors only against a complete, fresh,
account-scoped license directory. The response reports the candidate count and
match method, and returns a canonical license only for a unique match or an
exact selector. Exact ownership is then checked against authenticated license
identity/list reads. Multiple candidates, incomplete/stale inventory, or
visible-character mismatch never select a license. A unique truncated match
does not establish claimant identity and remains review required.

The endpoint reuses license settings and lease reads and one complete fleet
performance snapshot for the entire account batch, including duplicate license
selectors. The service never forwards provider access or refresh tokens. If the
stored provider session is expired or revoked, the request fails as unavailable;
it does not return zero earnings.

## Current evidence limits

The response is contract version 2. It returns the existing
`statistics.license-performance.upsAllMicros` value after exact license
ownership checks. Its provider perspective, allocation rounding, earnings
cutoff, and attribution to an individual ULO across previous assignments have
not been validated. Current lease/default split values are included only as
current configuration evidence. Provider capture time and earnings-through
time remain `null` because the source does not supply those timestamps.

For those reasons every returned claim remains `review_required`; the response
sets perspective, claimant binding, historical split applicability, earnings
coverage, freshness, and threshold comparison to `unknown`, and
`derivedUloMicros` to `null`. A complete fleet performance scan is reported
separately as `sourceSnapshot.coverage`; it does not imply complete earnings
coverage. This boundary must not be interpreted as an eligibility result. It
cannot approve, reject, archive, email, or pay a CCV claim.

## Deployment configuration

- Set `CCV_EARLY_MATCH_TENANT_IDS` only to the NodeHub accounts CCV is permitted
  to query. Keep the list in deployment configuration and review changes to it.
- Store `CCV_EARLY_MATCH_SERVICE_TOKEN` as a revocable secret in the runtime's
  secret manager. Rotate it by updating the CCV server and NodeHub together.
- Confirm each allowed account has a valid, owner-authorized NodeHub session.
  NodeHub does not refresh an expired provider session in this route.
- Configure the matching URL and token only on the CCV server. Never put either
  provider credentials or the service token in browser code.
- Leave verified eligibility disabled until live provider perspective,
  allocation rounding, historical assignment attribution, and earnings
  freshness have been checked against representative live records.

The endpoint does not implement a generic upstream proxy and adds no Unetwork
RPCs. Its source list is enforced in `SERVICE_INTEGRATION_ROUTES` and audited as
read-only in `npm run audit:contracts`.

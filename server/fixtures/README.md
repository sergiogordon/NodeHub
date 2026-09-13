# BFF fixtures

Fixtures in this directory are structural, redacted examples only. They must
never contain a wallet address, token, cookie, signature, KYC value, message
body, or account-specific balance.

Each fixture must correspond to a route whose `method`, response shape, and
subject boundary have been captured. A fixture does not enable a route by
itself; the route must also be explicitly marked verified in
`server/route-registry.mjs` and covered by a schema test. Synthetic fixture
identifiers and the literal `REDACTED` are allowed to describe structure; live
wallets, tokens, cookies, signatures, PII, message bodies, and balances must
not be copied into this directory.

Currently enabled public fixtures:

- `bridge-config.redacted.json` — `GET /bridge/config`;
- `kyc-countries.redacted.json` — `GET /functions/v1/kyc_countries`.
- `authenticated-reads.redacted.json` — synthetic structural examples for the
  signed-in Rewards, Statistics, License, License Details, KYC, Wallet,
  Messaging, and Bridge reads. These routes remain disabled.

Authenticated route fixtures are intentionally synthetic until each route has
complete redacted response coverage, error behavior, and subject-isolation
evidence. Adding this file does not authorize a live authenticated call.

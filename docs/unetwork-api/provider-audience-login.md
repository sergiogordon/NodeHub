# Native NodeHub authentication — live findings, 2026-09-13 UTC

This supersedes the earlier conclusion that NodeHub required an administrator
to approve its localhost URI before any native integration could work.

## Discovered protocol and implemented behavior

U-Dash's public login bundle builds a message with the authentication audience
`unitynodes.io`, URI `https://unitynodes.io`, and its own application statement.
It lowercases the wallet address before signing and directly submits the
Ethereum Web3 grant to `https://api.unityedge.io/auth/v1/token?grant_type=web3`.
Public source: https://www.udash.xyz/_next/static/chunks/0mao6d95ucv6a.js
(deployment observed: dpl_H9rJYRoAFjwuBuqpM5Y8RVFjhidB).

NodeHub now uses this provider audience with its own statement identifying the
exact NodeHub origin, an origin resource, a cryptographic random nonce,
issued-at/not-before timestamps and five-minute expiration. Browser-side
validation checks the expected audience AND the current NodeHub origin.
The request remains bound to a NodeHub HttpOnly challenge cookie and is
consumed before the upstream exchange. The UI explains the audience difference;
wallet safety warnings are not disabled. This is provider-audience SIWE, not
a claim that Unetwork now accepts a literal NodeHub-domain SIWE audience.

Unetwork's verified `/auth/v1/user` response identifies the signer using
`identities[].id` and `identity_data.sub`, both
`web3:ethereum:<lowercase wallet>`. Both must match, the provider must be Web3,
and `identity.user_id` must equal the authenticated user ID. Neither editable
user metadata nor a client-supplied user ID authorizes access.

**Address casing matters upstream.** A controlled same-key test produced
different Unetwork user IDs for checksum-case and lowercase signed addresses.
The checksum account showed inventory but empty rewards in the initial Comet
test. NodeHub now explicitly canonicalizes the address line after viem's
SIWE formatter (which otherwise restores EIP-55). Identity verification rejects
noncanonical subjects. This prevents silently signing in to that alternate
identity; it does not merge or delete upstream accounts.

## Verified live

- Provider-audience NodeHub message accepted, including nonce, expiry and
  NodeHub resource, with chain 1. No chain switch or transaction was needed.
- Coinbase Wallet in Comet signed from localhost and NodeHub established its
  own server-held Unetwork session. No portal redirect or token import.
- Test-wallet HTTP canary passed sign-in, exact wallet binding, NodeHub replay
  rejection, all seven aggregate account-read routes with `state: ok`, unknown
  license rejection (404), owner substitution rejection (400), and logout.
- Provider refresh succeeded and the rotated session passed identity checking.
- An already-expired message with not-before present was rejected upstream.
- **Upstream accepts replay of a still-valid signed message.** NodeHub rejects
  replay locally, but cannot make the public provider endpoint consume its nonce.
  Treat signatures as short-lived credentials: never log/persist them, require
  HTTPS before hosting, and retain the five-minute expiry. Local nonce checks
  must not be advertised as provider-wide replay protection.

No keys, signatures, session cookies, provider tokens, or raw auth payloads were
saved as evidence. Disposable wallet keys existed only in process memory.
Test sign-ins create actual upstream authentication accounts; they do not fund
wallets or create license inventory. Their sessions were revoked after tests.

## Newly captured empty-account contracts

- `licenses_get_all_ids` returns JSON null for no licenses; this source alone
  normalizes null to an empty membership list and cannot authorize history.
- Withdrawal summary can have null last-withdrawal amount/time.
- Fleet summary can have null average/best/worst uptime with zero licenses.
  Missing uptime remains unavailable, not 0%.

Run explicitly with the localhost frontend and live BFF running:

```sh
NODEHUB_LIVE_WALLET_TEST=1 node server/live-wallet-canary.mjs
```

The canary creates a new unfunded wallet and upstream auth account each run.
It does not use the user's wallet or inject synthetic dashboard data.

## Acceptance still in progress

The canonical Coinbase account now renders nonzero available/pending/recorded
rewards, an earnings chart, dated payout history, and the 5,005-license inventory
inside NodeHub. The initial false-zero diagnosis is resolved. No values were
filled in from the design reference or U-Dash dashboard.

Live license diagnostics captured nullable `alias` and `attested` in identity
rows. Inventory rows carry node/device/activation/lease/validation fields but
not the `isBound`/`isLeased` flags. The adapter now joins those two flags from
the account's validated identity list by exact license ID, and projects the
captured operational fields without forwarding owner or lessee identifiers.
Explicit owner-wallet columns are checked against the authenticated wallet.
An opt-in field-type diagnostic prints only schema field names and types.

The user subsequently completed the fresh Coinbase sign-in. The corrected
inventory now renders real lease dates, device names, nullable attestation,
bound/leased flags and uptime in Comet. Per-license history was verified with
both a genuinely empty 30-day history and a populated history containing daily
uptime, reward amounts, and allocation counts. These checks occurred after the
schema/projection update, not against the earlier build.

Populated-account rewards, license identity shapes/history, all page navigation,
and comparison of periods/units are being verified in Comet. A successful login
and empty-account canary are not proof that every populated view is complete.
External deployment remains separate; the current backend is loopback-only
with process-local sessions by default. A single-process deployment may opt
into the encrypted file adapter; multi-instance hosting still requires an
encrypted transactional session store with atomic refresh and logout.

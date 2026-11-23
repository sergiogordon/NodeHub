# Authentication evidence

> Historical notes below include superseded origin restrictions. For current
> verified login behavior use [provider-audience login](provider-audience-login.md)
> and the [hosted release status](../operations/production-release.md).

Status: local real-exchange integration implemented; production acceptance
incomplete. A fresh Coinbase/Comet test now confirms that Unetwork rejects
`http://localhost:5173/` at its Web3 exchange. See
[live connection status](live-connection-status.md) for the evidence, exact
provider configuration required, and distinction between implemented controls
and live verification. The historical captures below remain useful context.

## Controlled live capture

- On 2026-09-12, an unfunded disposable wallet in an isolated Chrome profile
  connected to `manage.unetwork.io` and approved one authentication signature.
  No transaction or transfer was submitted.
- MetaMask displayed the request as coming from `manage.unetwork.io`, on
  World Mobile Chain (`chainId: 869`).
- The exact redacted message template shown by MetaMask was:

  ```text
  unitynodes.io wants you to sign in with your Ethereum account:
  [redacted test wallet address]

  I accept the Unetwork Terms of Service: https://unitynodes.io/terms
  URI: https://unitynodes.io
  Version: 1
  Chain ID: 869
  Issued At: [captured; exact timestamp redacted]
  ```

- The live message contained no `Nonce`, `Expiration Time`, `Not Before`,
  `Request ID`, or `Resources` field. The request origin shown by MetaMask was
  `manage.unetwork.io`, while the SIWE domain and URI were `unitynodes.io`.
  This domain/origin mismatch is a production security blocker until the
  canonical host and binding rule are confirmed by the service owner.
- After the signature, the portal redirected to `/wizard/step-1` and showed
  empty-account marketplace defaults. The authorized test continued through
  the review step and saved the displayed defaults: 50%/50% share, six-month
  lease duration, 99% minimum uptime, and marketplace visibility enabled.
  The portal then opened `/home`. The live dashboard reported `0.00` total
  network incentives, `0.00` today, `0.00` for the last seven days, and zero
  total/leased/bound licenses. The Network Incentives page reported zero
  available, pending, and earned values; no populated bridge or statistics
  data was exposed. This is real empty-account behavior, not fixture data.
- The portal asked MetaMask to add World Mobile Chain with the public RPC
  `https://worldmobilechain-mainnet.g.alchemy.com/public`; this was accepted
  only in the disposable test profile. No funds were present.
- The live session emitted a realtime warning that no session was initially
  available for the personal channel, then reported the messaging channel as
  subscribed. This is operational evidence only; the realtime contract is
  still unverified.

## Observed without signing

- A fresh isolated signed-out check of `/auth/wallet-connect?role=uno` on
  2026-09-12 rendered `Sign In`, `No wallet connected`, and `CONNECT WALLET`.
  No challenge/nonce response or exact wallet transcript was exposed before
  the wallet connection step.
- The signed-out portal routes a Node Operator to
  `/auth/wallet-connect?role=uno` and presents `CONNECT WALLET`.
- The bundle identifies the Web3 exchange as
  `POST /auth/v1/token?grant_type=web3` with a chain, signed message, and
  signature, with an optional Turnstile metadata field.
- The bundled Supabase auth client constructs Ethereum Web3 input from the
  current URL and wallet: `domain` is the URL host, `uri` is the full URL,
  `address` is the first `eth_requestAccounts` result, and `chainId` is either
  caller-supplied or read with `eth_chainId`. It can serialize optional
  `nonce`, `issuedAt`, `expirationTime`, `notBefore`, `requestId`, and
  `resources` fields, then calls `personal_sign` with the encoded message and
  normalized address.
- The exchange body is source-observed as `{ chain: "ethereum", message,
  signature }`, with `gotrue_meta_security.captcha_token` added only when a
  caller provides a CAPTCHA token. This confirms client construction, not that
  the portal obtains or that the service enforces a nonce.
- The bundle also references refresh-token exchange at
  `POST /auth/v1/token?grant_type=refresh_token` and logout at
  `POST /auth/v1/logout?scope={scope}`.
- A signed-in read-only network capture showed the refresh response envelope
  contains `access_token`, `refresh_token`, `expires_in`, `expires_at`,
  `token_type: "bearer"`, and `user`; the observed `expires_in` was 3600
  seconds. Token values and identity data were not retained.
- `GET /auth/v1/user` is observed in a signed-in browser session, but raw
  identity data was not retained.

## Current signed-in Comet read trace

The authorized Comet session was rechecked without signing, logging out, or
invoking any state-changing control. The trace confirms the following host
split and completed reads, with credentials and identity values deliberately
redacted:

- `https://api.unityedge.io/auth/v1/user` returned `200`.
- `https://api.unityedge.io/auth/v1/token?grant_type=refresh_token` returned
  `200` for both the preflight and refresh fetch. This proves that the
  existing browser session can refresh; it does not prove rotation, replay
  protection, revocation, or expiry handling.
- Authenticated RPC reads on `api.unityedge.io` returned `200` for KYC status,
  wallet settings, messaging summaries, rewards balance/allocations, license
  reads, and daily statistics.
- Bridge reads used the separate `https://unityedge.io/api/v1` origin:
  `/bridge/config` and `/bridge/requests?owner=<redacted>` returned `200`.
  The owner selector is supplied in the browser request, so this is not proof
  of safe subject binding; a future BFF must derive it from the authenticated
  subject.
- An ordinary authenticated page reload did not issue a Web3 exchange. That
  is expected for an already-authenticated session and cannot establish what
  happens during a fresh sign-in.

This confirms the live API host names and read-route reachability, but it does
not remove the SIWE domain/URI mismatch or prove nonce, replay, token-lifecycle,
or subject-binding behavior.

## Historical local Coinbase Wallet smoke test

The earlier dashboard provided an explicit development-only mode for testing the
wallet flow without attempting to bypass the production origin policy:

```text
npm run dev:bff:local-auth
npm run dev
```

In that earlier UI, `Test local sign-in` requested a BFF challenge,
asks the injected Coinbase Wallet provider to sign a message whose domain and
URI are the local origin, and verifies the recovered address server-side. The
broker enforces an expiring one-time nonce, exact domain/URI binding, chain
binding, timestamp checks, wrong-signer rejection, and an opaque in-memory
HttpOnly development session. The local session is not an Unetwork session,
does not call `api.unityedge.io`, and is cleared when the BFF restarts.

That test proved local wallet/session mechanics only. It did not make
`localhost` acceptable to Unetwork and must not be changed to claim the
production `unitynodes.io` domain while running on localhost. Production
enablement still requires an approved staging/canonical origin and the live
nonce, token-lifecycle, CAPTCHA, and subject-binding evidence listed below.

The current product UI instead uses `npm run dev:bff:live` and `/api/auth/*`.
It exchanges the real signature with Unetwork, validates `/auth/v1/user`, and
requires cookie readback before displaying account authentication. The old
local-auth harness remains separate and cannot unlock account reads.

## Still unknown

The following remains necessary for production acceptance. The loopback-only
broker implements the documented exchange and local controls so these can be
tested; its implementation is not proof of upstream behavior:

- upstream nonce/replay policy; the documented exchange accepts a client
  message, and NodeHub issues its own browser-bound one-time challenge, so a
  separate upstream nonce endpoint is not a prerequisite;
- whether the live exchange accepts the captured domain/URI mismatch or
  normalizes it server-side;
- nonce uniqueness, replay rejection, expiration, and timestamp rules;
- EOA and contract-wallet signature behavior;
- the complete live exchange request/response fields, access-token scheme,
  and token TTL beyond the observed refresh envelope;
- refresh rotation, failure, logout scope, revocation, and session invalidation;
- immutable mapping from authenticated subject to wallet/owner;
- CAPTCHA requirements and verification location; and
- the bridge's own access policy; NodeHub deliberately does not forward the
  primary API bearer to the separate bridge host.

The controlled capture proves only that one disposable EOA can complete one
portal login, save the empty-account wizard defaults, and reach the dashboard.
It does not prove replay resistance, subject isolation, refresh/logout
behavior, or safe use of the authenticated reads.

No endpoint is added to the live registry for the unknown challenge route.

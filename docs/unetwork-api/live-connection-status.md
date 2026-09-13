# Live connection status — 2026-09-13 UTC

> Superseded authentication conclusion: the provider-audience login now works
> from NodeHub without changing Unetwork origin configuration. See
> [current live findings](provider-audience-login.md), including the address-case
> identity issue, real Coinbase sign-in, and upstream replay limitation.
> The prior localhost-domain attempts below remain historical evidence only;
> administrator approval is not the only available integration path.

## Historical outcome of localhost-audience tests

Comet + Coinbase Wallet successfully signed NodeHub's localhost authentication
message. The real Unetwork exchange rejected the message URI. No Unetwork
session was established and no account metrics were fetched through that
failed session. No transfer, spending approval, or financial write occurred.

The previous local-auth success verified local wallet ownership only. It was
not a Unetwork login. The UI now makes this distinction explicit.

## Direct evidence

- Portal public config identifies `https://api.unityedge.io` and a public
  `sb_publishable_` key. It is not a service-role key; it confers no user session.
  The live backend uses this public configuration, not copied browser tokens.
- DNS for `api.unityedge.io` resolves through Supabase project
  `vtllpagtmncbkywsqccd.supabase.co`. Auth health reported GoTrue `v2.196.0`.
- A correctly signed, unfunded test-wallet message for localhost received HTTP
  400 `invalid_grant` at `POST /auth/v1/token?grant_type=web3`, with the
  specific URI-not-allowed / signed-for-another-app category.
- The actual product flow was then tested in Comet with Coinbase Wallet.
  The reviewed message used domain `localhost:5173`, URI
  `http://localhost:5173/`, chain 1, a random nonce, issued-at and not-before
  timestamps, and a five-minute expiration. The user-authorized signature was
  submitted by NodeHub's backend. The same rejection appeared in NodeHub as
  `UNETWORK_ORIGIN_NOT_ALLOWED`; no successful session cookie was minted.
- The same localhost BFF returned real public bridge configuration (WMC and
  Ethereum). Public reference availability is not account authentication.
- The connected Supabase integration does not expose the above project. An
  unrelated connected project was not modified.

No wallet address, signature, token, private key, or raw auth response is
retained in this evidence document.

## Alternative for literal NodeHub-domain SIWE (not required for provider-audience login)

For a message whose SIWE audience is localhost itself, an administrator of
**the actual Unetwork auth project** would need to add the exact
local SIWE URI `http://localhost:5173/` to **Authentication → URL Configuration
→ Redirect URLs**, preserving existing entries. The development-only pattern
`http://localhost:5173/**` is an alternative if multiple local paths are needed.
Do not change the production Site URL just to run this test.

That is a provider configuration alternative, not a frontend CORS workaround.
It is not a prerequisite for the now-verified provider-audience approach.
NodeHub explicitly discloses `unitynodes.io` as the authentication audience and
signs its own origin in the statement/resources. No wallet warning is suppressed
and no unrelated browser session is imported. Hosting still needs a separate
HTTPS/session-storage/security review.

Supabase documents that Web3 messages are checked against the configured
redirect URLs, including the trailing-slash detail. See [Web3 authentication](https://supabase.com/docs/guides/auth/auth-web3)
and [redirect URL configuration](https://supabase.com/docs/guides/auth/redirect-urls).
The version-matched [GoTrue Web3 implementation](https://github.com/supabase/auth/blob/v2.196.0/internal/api/web3.go)
also supplies the URI validation and identity-field contract used here.
The provider-audience path was subsequently accepted with a fresh live sign-in;
that acceptance is not a guarantee that no later authorization issue exists.

## Implemented locally

- Five-minute, cryptographically random, browser-cookie-bound challenge;
  exact message and recovered-wallet comparison; consume before exchange.
- Documented Ethereum Web3 exchange followed by authenticated `/auth/v1/user`.
  Authorization uses the provider-verified Web3 identity, not editable
  `user_metadata`. The signed wallet must match the returned identity.
- Opaque HttpOnly/SameSite=Strict session cookie; access/refresh tokens only in
  server memory. Refresh is single-flight and rechecks the same wallet/subject.
  Logout removes the BFF handle immediately and attempts provider-local revoke.
- Fixed provider hosts, strict origin/Host checks, response-size/time bounds,
  redacted errors, and a separate 23-route account-read allowlist. Client owner
  selectors are rejected. Bridge bearer forwarding is forbidden.
- Overview/Rewards, fleet performance, license inventory, bridge history, and
  account/settings views backed by those reads. Partial failures retain valid
  results; unavailable numeric values are not replaced with fake balances.
- Production/external origins are refused in live mode pending deployment
  review. Sessions are in-memory, bounded to eight hours, and lost on restart.

The initial real-session implementation passed 74 tests, including a synthetic full HTTP sign-in
and all seven account-read routes, wrong signer/URI, replay, expiration,
metadata spoofing, refresh rotation/concurrency, logout races, subject changes,
origin rejection, response isolation, and partial data. These tests validate
our implementation, **not** Unetwork's live enforcement of those properties.

## Follow-up integration work

On the same day, a new valid disposable-wallet localhost signature was tested
at 23:19 UTC. The provider again returned `UNETWORK_ORIGIN_NOT_ALLOWED`; the
connected Supabase account still did not expose Unetwork's actual auth project.

Bounded page navigation is now wired through the server and browser for license
inventory (20/page), fleet performance (25/page), payout history (20/page), and
reward allocations (20/page). Only a single positive `page` query is accepted;
unknown/duplicate filters and owner overrides are rejected, and offsets are
capped. Default role, scope, and sort remain the captured values. A returned
count is shown only when present and consistent; an empty later page does not
fabricate an account total of zero. Failed histories and charts display explicit
unavailability rather than "no activity".

Additional HTTP, query-boundary, browser-reader, and rendered-component tests
cover these changes. Render tests compile the actual TSX in memory and use
synthetic inputs only inside tests. They do not create a mock login or feed
fabricated data to the running product. The full latest suite is 88 tests.
Populated-account paging and authenticated visual acceptance remain unverified.

Historical connection-state UI was subsequently verified in Comet: the header and sidebar
share one status, and the main card separates completed wallet connection from
required Unetwork sign-in. Only one normal sign-in action is shown. The earlier
URI rejection has a distinct blocked state with site-approval guidance; a
connected wallet is never presented as a verified account session. The current
provider-audience path is documented separately above.

## Acceptance still required

The subsequent [full page acceptance audit](product-acceptance-audit.md) rechecked
all seven pages in Comet, reproduced the provider URL rejection at 23:51 UTC,
and expanded the suite to 95 tests. It also fixed stale sign-in presentation on
account-read 401s, account-source failure labels, and chart tooltip rendering.
Authenticated page acceptance remains blocked; the test suite is not live proof.

1. Repeat populated-account Coinbase acceptance after each backend restart;
   require a real session exchange, `/user` identity match, and successful
   session-cookie readback.
2. Load each account section against real empty and populated owned accounts;
   verify source schemas, counts, units, pagination, and partial-error behavior.
3. Test nonce replay/expiry against the upstream, refresh rotation/failure,
   provider logout revocation, and wallet/account switching. Our nonce tests do
   not establish upstream replay resistance. No separate upstream nonce API is
   necessary for the documented exchange; the required control is challenge
   issuance and replay handling, wherever it is implemented. Live evidence
   already shows that the provider accepts a still-valid signed message more
   than once; NodeHub's local one-use challenge is the available replay control.
4. Confirm CAPTCHA policy, supported wallet types (current local recovery is
   EOA-only), allowed chains, and subject isolation with two controlled wallets.
5. Before external hosting: approved HTTPS domain, durable encrypted session
   store, multi-instance rate limits, deployment headers/TLS, monitoring,
   dependency review, and live operational acceptance.
6. Native withdrawals, bridge transactions, license/account mutations, KYC,
   messaging and realtime require their own verified implementation. Current
   action links open the official portal; they are not native NodeHub writes.

The fully functioning product goal is not complete. The provider-audience
integration path is implemented and accepted in loopback mode; populated-page
coverage, historical earning-license series, lease writes, and external
hosting hardening remain separate acceptance work.

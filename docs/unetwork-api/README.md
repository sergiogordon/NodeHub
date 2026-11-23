# Unetwork API evidence register

Clean-room observations from the owner's authorized Unetwork session and
public provider documentation. This is not a generic proxy design.

- Never retain tokens, signatures, session cookies, seed phrases, private keys,
  or raw personal/account traces.
- The general research registry keeps unknown methods, payloads, and writes
  disabled. Local live integration uses a separate explicit read allowlist.
- NodeHub issues its own browser-bound challenge using the documented Web3
  exchange. No upstream nonce endpoint is assumed or invented.
- The provider-audience SIWE message may retain the provider's accepted
  authentication domain while running on localhost, but must also bind the
  NodeHub origin, server challenge, signer, and returned provider identity;
  this acceptance does not authorize a generic cross-origin proxy.
- Transfers, withdrawals, account writes, and external deployment require
  their remaining contracts and acceptance work.

## Current status — 2026-09-13 UTC

| Surface | Evidence / state |
| --- | --- |
| Portal | `https://manage.unetwork.io` |
| Primary API / Auth | `https://api.unityedge.io` |
| Bridge API | `https://unityedge.io/api/v1` |
| Public references | Bridge config and KYC countries schema-checked |
| Local Coinbase signature | Verified in Comet against the real localhost challenge |
| Real Web3 exchange | Provider-audience SIWE accepted from NodeHub localhost; upstream nonce replay remains a caveat |
| Account reads | 23 routes wired behind the real session broker in loopback-only mode; populated page acceptance remains in progress |
| Session/owner controls | Implemented and tested locally; live refresh/logout/isolation evidence recorded, external lifecycle acceptance still pending |
| License management read | Selected-license lease/settings read is account-scoped, lease-code redacted, and partial-safe; no lease writes enabled |
| Mutations / realtime | Not enabled |

Start with [provider-audience findings](provider-audience-login.md) for the
current authentication evidence and remaining acceptance sequence. Historical
captures remain in [auth.md](auth.md), [live connection status](live-connection-status.md),
and [backend requirements](../architecture/backend-requirements.md).
The raw sign-in trace must not be committed or pasted into this repository.

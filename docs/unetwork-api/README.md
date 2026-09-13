# Unetwork API evidence register

Clean-room observations from the owner's authorized Unetwork session and
public provider documentation. This is not a generic proxy design.

- Never retain tokens, signatures, session cookies, seed phrases, private keys,
  or raw personal/account traces.
- The general research registry keeps unknown methods, payloads, and writes
  disabled. Local live integration uses a separate explicit read allowlist.
- NodeHub issues its own browser-bound challenge using the documented Web3
  exchange. No upstream nonce endpoint is assumed or invented.
- Never claim the production SIWE domain while running on localhost.
- Transfers, withdrawals, account writes, and external deployment require
  their remaining contracts and acceptance work.

## Current status — 2026-09-12

| Surface | Evidence / state |
| --- | --- |
| Portal | `https://manage.unetwork.io` |
| Primary API / Auth | `https://api.unityedge.io` |
| Bridge API | `https://unityedge.io/api/v1` |
| Public references | Bridge config and KYC countries schema-checked |
| Local Coinbase signature | Verified in Comet against the real localhost challenge |
| Real Web3 exchange | Attempted; provider rejects localhost URI |
| Account reads | 20 routes wired behind the real session broker in loopback-only mode; not yet live-verified through NodeHub |
| Session/owner controls | Implemented and tested locally; complete upstream lifecycle/authorization acceptance still pending |
| Mutations / realtime | Not enabled |

Start with [live connection status](live-connection-status.md) for the exact
blocking configuration and the next acceptance sequence. Historical captures
remain in [auth.md](auth.md) and [backend requirements](../backend-requirements.md).
The raw sign-in trace must not be committed or pasted into this repository.

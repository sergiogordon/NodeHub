# Hosted release status — 2026-09-14

The first hosted profile is a single Node process behind a TLS reverse proxy,
with persistent encrypted sessions, tenant/account bindings, and earning-history
storage. It supports account reads and context-based drafts. Lease mutations and
message sending remain disabled in this hosted profile; do not advertise them as
available.

## Authentication evidence

The earlier claim that Unetwork must authorize NodeHub's localhost origin is
superseded by `unetwork-api/provider-audience-login.md`. Native provider-audience
sign-in, canonical wallet binding, refresh and logout were observed. A fresh
2026-09-14 disposable-wallet canary verified authentication, seven account read
routes, empty-fleet counts, NodeHub replay rejection, owner substitution
rejection and upstream logout. This validates local integration, not the future
public host's TLS, cookies or browser behavior.

The provider accepts replay of a signature within its five-minute validity
window. NodeHub consumes its own browser-bound challenge durably before exchange.
HTTPS and avoiding signature logging are required. EOA signing is supported;
contract wallets and CAPTCHA-required accounts have not been accepted. The
historical evidence register must not be changed to claim provider nonce
consumption. A production profile does not turn that upstream limitation into
a verified protection.

## Deployment artifacts

- `npm start` serves the built frontend and same-origin API on loopback port 8787.
- `deploy/nodehub.service` runs one process as an unprivileged Linux user with
  writable state limited to `/var/lib/nodehub`.
- `deploy/Caddyfile` terminates HTTPS and proxies to that loopback listener.
  Set `NODEHUB_HOSTNAME` to the actual public hostname in Caddy's environment.
- Fill `/etc/nodehub.env` from `deploy/production.env.example`, using three
  independently generated 32-byte keys encoded as hex. Restrict file access.
  Keep key backups separate from encrypted data backups. Never put keys in Vite
  environment variables or repository files.
- Build with `npm ci && npm run verify` using Node 24 or newer. Install the build
  and server under `/opt/nodehub`, with `nodehub` user/group and persistent state.
  Verify the actual Node binary path in the supplied service before installing.
- Configure DNS, start Caddy and the service, and confirm hostname routing,
  HTTPS redirect, certificate validity, health, session-cookie security, sign-in,
  refresh, logout, and restart recovery through the public origin.
- Back up encrypted state and test restoration with the correct keys. Deploy
  versioned releases and retain the previous build for rollback. Do not run
  overlapping processes or replicas sharing these files.

The tenant directory is the third encrypted state file. It stores the NodeHub
account and organization binding created after a verified upstream wallet
identity, subscription status, plan identifier, and bounded usage counters. It
never stores upstream access or refresh tokens. The current release is still a
single-process profile; the tenant file must move to an encrypted transactional
database before multiple replicas or a serverless BFF are introduced. That move
is the Cloudflare Worker profile: the session, tenant, earning-history, audit,
fleet-scan and license-index adapters are D1-backed, and the deployment refuses
to start without them ([migration record](../architecture/cloudflare-migration.md)). The Node
profile described here remains the single-process rollback.

The auth limiter currently uses the backend socket address. Behind this local
proxy it is a conservative shared limit (15 auth operations per minute),
appropriate for an owner-operated pilot. Multi-user rollout requires a reviewed
proxy-client identity contract and per-client limits; untrusted forwarding
headers are deliberately not used as identity.

## Remaining acceptance

The hosting provider/server and exact public hostname have not been selected.
No deployment or public-origin acceptance is claimed. Confirm a populated owner
account on that host, read reconciliation and later-page behavior, browser checks,
backup recovery, and failure monitoring before declaring it launched. Automated
drafts remain deterministic policy-based responses, with at most 12 targets per
page; they are not a durable fleet-wide AI queue.

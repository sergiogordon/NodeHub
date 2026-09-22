# PR #21: Approve the alias rename and lease-settings provider writes

## Objective

Make the two license-workspace edits an operator already expects to work
actually reach the provider, while keeping every other mutation fail-closed:

- Rename a license alias (`licenses.update-alias`).
- Change future lease defaults and marketplace visibility
  (`licenses.save-settings`).

Until now both routes failed closed with `LIVE_MUTATION_NOT_ACCEPTED`, so the
workspace showed a preview and then told the operator the change was never sent.

## Scope

Exactly two commands are approved for live submission:

| Command | Registry | Approved |
| --- | --- | --- |
| `licenses.update-alias` | `server/license-alias.mjs` | yes |
| `licenses.save-settings` | `server/lease-actions.mjs` | yes |
| `licenses.end-lease` | `server/lease-actions.mjs` | no |
| `lease.extension.extend` / `request` / `approve` / `decline` / `cancel` | `server/lease-actions.mjs` | no |
| `licenses.delete-settings` | `server/lease-actions.mjs` | no |
| `licenses.create-lease` | `server/license-pass-provider.mjs` | no |

The License Pass generate-lease sequence shares the `licenses.save-settings` id
but stays behind its own `LICENSE_PASS_WRITE_APPROVED` gate; the id-level
approval in the contract audit does not open that flow.

## What changed

- `server/license-alias.mjs` and `server/lease-actions.mjs` mark only those two
  commands `liveAccepted: true`.
- `server/bff.mjs` no longer derives write acceptance from a single
  `LIVE_MUTATION_CONTRACT_APPROVED` constant. `UNETWORK_LIVE_MUTATIONS=1` is now
  only deployment intent (`providerWritesOptedIn`); the per-command approval is
  the second, required gate, and the alias path requires both.
- `server/lease-action-preview.mjs` gates confirmation on the deployment opt-in
  **and** the per-command approval, and reports `liveAccepted` per action, so
  `end`/`extend`/`request` stay `false` even when the deployment opts in.
- `server/production-config.mjs` stops refusing the approved write opt-in in
  production while still forbidding demo mode, local auth, and messaging sends.
- `wrangler.jsonc` sets `UNETWORK_LIVE_MUTATIONS=1` for the staging and
  production Workers.
- `server/contract-audit.mjs` pins the allowlist and fails if any other command
  becomes live.
- The workspace copy and badges stop saying "Review only" for the two approved
  surfaces and describe the save-then-verify behavior.

## Safety invariants that did not change

- Preview -> explicit action-time confirmation -> exactly one upstream request
  -> fresh owned readback. A rename or settings change is `verified` only when
  the account-scoped read proves it; otherwise it is `unconfirmed` and the
  browser is told not to retry.
- Ownership is re-derived from the server session on every preview and every
  confirmation; the browser never submits an owner, provider token, RPC name, or
  replacement payload.
- One-use confirmations bound to session, target, and current record; expired,
  replayed, changed-record, and cross-session confirmations cannot write.
- The settings surface is labeled future lease defaults and marketplace
  visibility, never as a change to an already-active lease's agreed terms.

## Verification

- `npm run verify` green (lint, build, 1064 BFF tests, CI tests, contract audit,
  secret scan, client audit, bundle audit, public canary).
- Contract audit reports `licenses.update-alias` and `licenses.save-settings` as
  `liveAccepted: true` and every other write command `false`.

## Live acceptance

Fill in with the real signed-in account checks before this PR is considered
accepted:

- [ ] Alias rename on a chosen license, confirmed by readback.
- [ ] Lease-settings change on a chosen license, confirmed by readback.

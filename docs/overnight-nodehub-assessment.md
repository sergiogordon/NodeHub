# Bounded overnight NodeHub assessment, October 3, 2026

## PR47 staging acceptance

Current main is `a106a4945c65defd327a54935f608ef02d611598`, the merged PR47
Settings change. The earlier readiness report was last modified at 03:12:52 UTC.
The newer staging log was modified at 03:19:22 UTC and supersedes its statement
that the explicit live preference check had not run:
[staging acceptance receipt](https://drive.google.com/file/d/1a0qCgdAZd43TjVwzT4Vf75zz5rSQTFgB/view).
It reports 43/44 passing checks, with `ACCOUNT_SETTINGS_REQUEST_INVALID` in
the live lease-default check. It also confirms the deployed reward review and
reward opt-in gates remained closed.

The acceptance helper parses complete original preferences before recording
the authenticated-empty-wallet prerequisite and before setting `attempted` or
sending a save. The receipt contains neither that prerequisite record nor a
restoration record. Its error therefore occurred while validating original
preferences, before any save/restore by this helper. This does not establish a
production outage or a changed preference.

A fresh provider wallet with an empty settings result or partial preference
fields reproduces that path through the real local BFF. Complete original
values remain required: do not invent defaults or weaken the four-field command
validator. The helper now reports `LEASE_PREFERENCES_UNAVAILABLE`; regressions
assert zero saves and zero restoration attempts for both missing-data cases.
The exact live provider row is not in the receipt, so uninitialized preferences
are a supported explanation, not a claim about its unseen content.

Direct anonymous staging inspection was blocked by this executor's network
proxy (HTTP tunnel 403). GitHub CLI Actions reads are also denied; the connected
Actions read returns no push/deploy runs for this main SHA. Consequently this
run cannot establish a newer exact deployed revision or a later acceptance
receipt. No authenticated remote session, signing wallet or provider write was
used. Before claiming live success, obtain the deployment receipt for both
environments and a separately authorized staging preference acceptance using a
fresh empty wallet whose original preferences are complete and provider-bound.

## Trial/pricing source and limits

The authorized source is the delta from
`4e9f61e202fb98e59e646012dd851863a7c78a21` to
`99034146d4f9e68616e51751cc93fa4c8b8691c9`, owned by the separate local trial
writer. The handoff names `nodehub-trial-foundation-99034146-source-handoff.zip`
and expected SHA-256
`3273032d9f5d91751e5b4e48f0d4096fbad64a260eea70321418cdbe71293caa`.
The prescribed Library materialization failed twice. No readable bytes or hash
were verified and no trial code was imported. That old branch is not available
in this repository's remote refs. An authorized readable handoff or a temporary
Git source branch containing the same exact delta is needed for a selective
port. Never merge the obsolete base or include its unrelated reply changes.

The approved product rules to reconcile against that source are:

- A server-durable 30-day trial for any node count, with capped AI.
- After expiry, at most two actual commercial node NFTs can qualify for free
  access only with fresh, complete, all-chain and bridge-aware ownership proof.
  A fresh verified lower bound above two is enough to require an explicit paid
  choice. Incomplete proof at or below two cannot qualify an account for free.
- The monthly formula is `max(5, min(20, 0.05 * max(0, R - 20)))`, with the Luna
  allowance included. It replaces the old additional two-percentage-point AI
  surcharge. `R` requires complete final owner-only monthly rewards evidence.
- Server API, job and AI gates enforce the durable clock. Expiry preserves
  records and provides read-only recovery. No automatic charge or destructive
  expiry is permitted.
- The target is test-mode preview and immutable monthly preview/mock-invoice
  reconciliation. Live billing and production collection remain disabled.

Twenty-two observed WMC nodes support an above-two lower bound, not a complete
commercial NFT count. September's 344.366505 UP across all roles is not owner
`R`. The separately verified one-UP-to-one-dollar conversion does not establish
reward attribution or coverage. All-chain counting, complete final owner
rewards, the existing pilot admission policy and billing configuration remain
activation prerequisites. Do not replace existing pilot access while porting.

## CCV PR31 source assessment

PR31 remains an open conflicting draft at
`37da17844852bca7daac97875ded60892cc68bca`. Its ten-file delta adds a fixed
server-to-server read-only evidence endpoint, a tenant allowlist, a server-held
token and owner-session resolution. It returns lifetime UPS and current splits
with unknown earnings perspective, period, attribution, claimant binding and
threshold comparison; every claim remains review required. That distinction
matches the current evidence limits and must be preserved.

It has not been merged or imported into PR39. Its older live-data scan and
ownership helpers need a selective reconciliation against current main, with
exact tenant/session authorization, complete/fresh inventory, ambiguous visible
identifier handling and provider-unavailable recovery tests. The route cannot
be activated without separately reviewed service configuration and ownership
evidence. The parent owns the CCV website in another repository; this checkout
does not edit that site or send CCV messages. The NodeHub evidence route cannot
approve, reject, pay or email a claim.

## Preserved holds

Real License Pass issuance remains source-disabled. No live billing, provider
writes, new credentials, production migration, deployment or customer message
was performed. The nightly digest investigation remains paused and the reward
review provider-semantic gate remains closed. Parent-owned W18 email automation
and the separate CCV website are outside this writer's scope.

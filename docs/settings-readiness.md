# Settings and authenticated data readiness

## Failure cases to verify before implementation

- A signed-out, expired, revoked, cross-origin, demo, or unentitled session must never save real account preferences.
- The browser cannot select another wallet, token, owner, RPC, or account. Only four complete, typed preference values may reach the provider.
- Missing preferences must stay unknown. Invalid percentages, durations, booleans, partial objects, and extra fields must fail before writing.
- A changed provider value between review and save must reject the stale review. An unchanged submission must not make a provider write.
- A save makes one attempt; network loss cannot cause an automatic retry. Success requires all four values from a new authenticated, wallet-bound provider read.
- Failed, mismatched, partial, or unauthorized readback cannot show a saved success. Unconfirmed writes require refresh before another submission.
- Rapid double clicks, leaving the page, account changes, refreshes, and validation errors must not overwrite a newer draft or leave controls stuck.
- Terminal message-scan history at exactly the retention limit must make room for new scans. Running work and deduplication items must survive retention and D1 rehydration.
- Authenticated pages must never silently use synthetic data, fabricated zeroes, example rows, or local placeholder charts after a failed provider read.
- Settings must remain usable at 375, 768, 1280, and 1440px, with keyboard labels, visible save/error states, and no horizontal overflow.

## Provider contract evidence

The public Unetwork client at `https://manage.unetwork.io/assets/index-BGqiL0r9.js`,
inspected on October 2, 2026, submits `wallet_settings_save` with exactly:
`licenseLeaseDefaultSharePercentage`, `licenseLeaseDefaultDurationMonths`,
`licenseLeaseDefaultMinUptimePercentage`, and `licenseMarketplaceOn`.
Its wallet view labels the stored percentage as UNO share and the complement as ULO share.
The request carries no wallet selector; account identity comes from authenticated authorization.
The client invalidates its wallet query after saving and does not return an authoritative changed record.
NodeHub therefore requires fresh wallet-bound readback. The narrow
`NODEHUB_ACCOUNT_SETTINGS_ENABLED=1` rollout enables only this typed wallet
command; existing mutation registries and loopback-only gates remain unchanged.

## Evidence and remaining checks

Implementation, browser evidence, signed-in page audit, and provider-dependent limitations
are recorded here as they are verified. Local provider simulation is not production proof.

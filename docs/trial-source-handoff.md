# Trial foundation source handoff

Consumer environment: saved UNO cloud workspace, 2026-10-03. Target main: `a106a4945c65defd327a54935f608ef02d611598`. Isolated branch: `feat/trial-paid-foundation-current-main`. PR39 is independently held; no CCV website changes are included.

## Materialization and integrity

The prescribed Library materialization helper was attempted twice using the prepared transfer object for Library file `libfile_ca367f1a5bfc8191b6494ccb8b2de71f` and backing file `file_000000006b8c81f586194cae3e38f738`. Both calls to `library_file_transfer.py materialize` failed with exactly `library file transfer failed: download failed`. Neither produced readable bytes.

After the parent explicitly authorized the supported consumer-local fallback, `download_file` with that backing ID succeeded. The archive is 132,362 bytes and its SHA-256 is `3273032d9f5d91751e5b4e48f0d4096fbad64a260eea70321418cdbe71293caa`, matching the parent-provided value. Extraction validated relative paths; the contained artifacts match their manifest sizes and hashes:

| Artifact | Bytes | SHA-256 |
| --- | ---: | --- |
| Full patch | 217,104 | `4f95c7b979338b3ce0237b4e06706981a326888552dba1fcfbd84b0310c96892` |
| Git bundle | 72,227 | `606f63dc317e055062f3cbdb96847bd83571d80f1a1006bb4317a0cfb6db2b74` |

Manifest source head: `99034146d4f9e68616e51751cc93fa4c8b8691c9`. Original base: `4e9f61e202fb98e59e646012dd851863a7c78a21`. The bundle names the expected head, but `git bundle verify` cannot validate its history in this consumer because that unpublished prerequisite base is absent. The port therefore uses the independently verified full patch and manual current-main reconciliation, not a merge or assertion that the unavailable history was verified. No parent-local path was assumed.

## PR47 diagnostic status

PR47 is merged in main. Its supplied staging receipt recorded 43/44 checks and `ACCOUNT_SETTINGS_REQUEST_INVALID`. The local helper parsed the original provider preferences before recording the first prerequisite check or any save attempt. Empty or partial provider preferences reproduce that local failure; the exact staging provider row was not observed here.

The separate held PR39 changes the helper to report `LEASE_PREFERENCES_UNAVAILABLE` for an unparseable original row, without defaulting fields or weakening the validator. Its empty/partial-settings fixtures assert zero saves and zero restores; valid fixtures still change and restore settings, reconcile lost responses and refuse stale writes. That diagnoses and fixes the local reporting path. It does **not** resolve or certify live acceptance. No provider write, wallet signing or production mutation was used to investigate it. The helper change is not duplicated into this trial branch.

## Delivery boundary

This branch contains the local trial ledger, mock billing/meter reconciliation, synthetic ownership reader integration and Settings preview. It preserves current live Luna, remembered sessions, reply fixes and PR47. Archive integrity, code tests, browser simulation and CI are distinct from live acceptance. Trial activation, live issuance, real billing, provider keys, remote migration and production publication remain off/held. Nightly digest investigation remains paused.

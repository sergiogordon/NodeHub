# Withdrawal foundation: implementation and validation receipt

Recorded 2026-10-04. This branch adds a local withdrawal workspace and a protected synthetic saved-destination foundation. It does not implement a functioning live payout integration. Continue with the [local-agent handoff](withdrawals-local-agent-handoff.md).

## Revision and scope

- Repository: `sergiogordon/unetwork-uno-dashboard`.
- Branch: `codex/nodehub-withdrawals-local-20261004`.
- Verified starting `main`: `072d17efa426de2de72962aceab39f2e162be71c`.
- Foundation commit: `3ac43433270ee87317d92e4cdb6f4ee9761d61c2`.
- Latest tested local implementation checkpoint: `7f549263186288935696fef4391f42f91d05b75e`.
- Publication packages the unchanged implementation and repository-facing documentation into a clean commit from the verified base. Local checkpoint hashes are validation references, not required remote ancestors. The PR's actual current head is the authoritative delivery revision.
- Publishing this feature branch and opening a **draft** PR are authorized. Merge, deployment, schema activation and real financial operations are not authorized.

## Implemented behavior and deliberate boundaries

| Area | Implemented | Still disabled or unverified |
| --- | --- | --- |
| Workspace | Withdrawals in left navigation; lazy route; responsive existing components | Live financial submission |
| Amounts | Exact integer micro-unit draft; returned reward balance shown separately from eligibility | Provider amount precision, spendable balance/Max semantics, conversion, fees, limits and net receive |
| Options | Labeled, display-only user-reported inspection snapshot | Authoritative account-specific payout methods; snapshot never enables a method |
| Destinations | Synthetic opt-in, add, rename and reuse; immutable asset/network/address/memo tuple | Real network/checksum/memo validators and live destination storage |
| Security/storage | Server-derived tenant/user scope, origin controls, encryption with scoped/revision-bound authenticated data, durable CAS, stale-write rejection | Production adapter wiring, schema/retention/key review and activation |
| Recovery | One in-flight address-book save; no automatic retry; uncertain result blocks changes until refresh; same-command replay for saved preferences | Financial transaction idempotency and durable attempt reconciliation |
| History | Existing bounded read-only history, UTC dates, returned status, pagination and unavailable state | New-payout receipt contract and authoritative settlement semantics |
| Quotes/confirmation | Fees/net shown as **Not quoted**; final payout controls disabled | Owner-bound quote/expiry, OTP and final-confirmation contract |

The BFF's synthetic destination seam requires a loopback-only, non-production fixture configuration. A live session receives unsupported payout capabilities; real destination storage is unavailable. Quote and submission requests are rejected. The SQL file [withdrawal-destination-schema.sql](withdrawal-destination-schema.sql) is an inert draft outside `migrations/`, exercised only in disposable SQLite tests.

## User-reported upstream inspection

Snapshot supplied on **2026-10-04**, from a successful signed-in desktop Computer Use inspection of [Unetwork withdrawals](https://manage.unetwork.io/withdrawals/allocation). This implementation task did not independently verify the UI or provider API contracts. The exact observation time and account eligibility are not independently established.

| Visible label | Assets/currencies reported | Qualification |
| --- | --- | --- |
| Ethereum | ETH, USDT, USDC, SHIB | Canonical chain/token identifiers unknown |
| Binance Chain | BNB, USDT | Exact network must be verified; do not infer BEP variants |
| Solana | SOL | Validation and memo rules unknown |
| Ripple XRP | XRP | Destination tag requirement unknown |
| Cardano | ADA | Address variants and quote rules unknown |
| Bank transfer | USD, EUR, GBP | Advertised currencies; bank form/provider contract unknown |
| PayPal | Temporarily unavailable | Inspected state, not permanent eligibility |

The screen displayed **1 UPS = 1 USD** and a crypto **Max** control. Fees and fixed minimum/maximum/daily limits were not displayed in that inspected view. Their absence from the view does not establish zero fees or unlimited payouts. No destination was saved and no withdrawal was submitted. The snapshot in `src/lib/withdrawal-observations.ts` is used only for display, never as a capability, validator or quote calculation.

## Prior validation, tied to implementation revisions

These are previously executed results; they are not new test runs for the documentation packaging commit.

- The implementation at `7f549263186288935696fef4391f42f91d05b75e` passed `npm run verify`: lint, type checking/build, existing tests and mandatory contract/security/client/bundle guards. Its anonymous public canary checked KYC countries and bridge configuration only, not payouts.
- Three focused integration declarations were added in the foundation for actual BFF authentication/origin/owner boundaries, encrypted SQL isolation/ciphertext identity, and CAS/replay/write-failure/session-revocation behavior. Existing browser coverage cannot inspect ciphertext or SQL concurrency. No parser, grammar or speculative unit-test matrix was added.
- The existing-pattern local withdrawal E2E passed six groups: observation snapshot separated from disabled runtime methods; refresh during an already-committed pending save; opt-in/add/rename/reuse with exact draft and blocked payout; containment/screenshots at 375/768/1280/1440; lost-response reconciliation; expired-session clearing. It made four synthetic address-book POSTs, with no browser errors or payout requests.
- The existing messaging browser suite passed once after the original shared navigation/BFF change. The later withdrawal-only snapshot change did not repeat it. Product/live-acceptance route inventories were extended, but those runners were not executed as proof of live withdrawals.
- Mobile/desktop light and dark renders were inspected. Synthetic captures/reports are generated under ignored `artifacts/withdrawals/`; private upstream screenshots, balances, addresses and logs are not part of this PR.

Reruns had concrete causes: correcting an integration fixture revision, adapting local Node startup flags, a sandbox build-access failure, browser-harness lint references, a pending-save busy-state recovery bug, and accessible/text locator mistakes. Failing focused checks were retried; full verification was repeated only after runtime changes required it. The final snapshot continuation ran one full pipeline; its locator-only correction reran the focused E2E and lint, not the full pipeline. No optional OCR scan or manual GitHub Actions dispatch was run.

For the documentation packaging, targeted checks passed for relative links/anchors, balanced code fences, publication hygiene and `git diff --check`. Application, schema-draft, dependency and workflow files were checked against the tested local checkpoint and remained unchanged. Full application suites were not rerun for documentation-only changes. Remote SHA, draft state and normal PR CI must be verified against the published candidate rather than inferred from these prior local results.

## Review and release status

Author static review checked the fixture-only BFF boundary, server-derived scope, encryption/AAD and CAS behavior, immutable destination rename, stale/session/uncertain UI handling, observation/capability separation, and disabled payout routes. No runtime changes are made by the handoff packaging.

Independent code/security review remains outstanding. In particular, real validators, authenticated quote ownership, financial idempotency/receipt reconciliation, production address-book authorization/key lifecycle and schema activation are unimplemented release blockers, not completed review findings. Address-book same-command replay is not a financial idempotency guarantee. No live quote/OTP/submit/settlement behavior has been tested. This draft is not ready to merge.

# Withdrawal local continuation — 2026-10-04

PR #59 remains draft. Live payouts, real destination storage and schema activation remain disabled. No merge, deployment, OTP, signing or real financial action was performed.

## Starting state and applicable instructions

- Clean local checkout started on `codex/settings-readiness-20261002` at `d903c29bafba8e15de55423a000c066b167d4beb`; that branch remains preserved.
- Fetched and checked out PR branch `codex/nodehub-withdrawals-local-20261004` at `99041d28587523e8109be152e26b2dd5aa98173f`. Remote branch and PR head matched.
- `origin/main` still equals `072d17efa426de2de72962aceab39f2e162be71c`. The other withdrawal chat was idle; one implementation writer was used.
- Read repository `AGENTS.md`, `docs/withdrawals-local-agent-handoff.md` and `docs/withdrawals-local-plan.md` completely. No ancestor/nested AGENTS files were found in the checked paths.
- Existing verification flow chosen before implementation: `server/withdrawal-destinations.test.mjs` and `scripts/withdrawals-browser-check.mjs`, then `npm run verify` for the runtime fix.
- Used the installed Computer Use skill and its complete guidance/API/confirmation documents, supported persistent JavaScript with `@oai/sky`, returned Comet windows and observation/action/observation. No private API probing or authentication-data inspection.

## Sanitized evidence ledger

Direct signed-in Comet observations in this local chat on 2026-10-04 came from `https://manage.unetwork.io/withdrawals/allocation`. This continuation reselected the currently returned Unetwork window and confirmed the route. Earlier form inspections in the same chat are direct UI evidence, not a backend contract. No private screenshots or account values are included here.

| Area | Direct UI observation | Remaining unknown |
| --- | --- | --- |
| Crypto labels | Ethereum: ETH/USDT/USDC/SHIB; Binance Chain: BNB/USDT; Solana: SOL; Ripple XRP: XRP; Cardano: ADA | Canonical method/network/token IDs, chain variants, token contracts and metadata version |
| Crypto fields | Payout type, asset, amount, wallet address, personal-wallet acknowledgement | Authoritative required-field schema, network/address/checksum validation and provider errors |
| XRP tag | Optional destination tag. Help says some receiving wallets/platforms require it; leave blank if the destination does not | Accepted numeric range/format, provider validation and other assets' memo rules |
| Ownership | Only withdraw to a wallet personally controlled. Acknowledgement excludes deposit addresses from exchange/banking apps, with Revolut and Binance as examples | Provider ownership enforcement and accepted address variants |
| Bank fields | Required indicators for first/last name, account type, business name in the displayed Business configuration, bank name/address, account number and BIC/SWIFT. Tax/registration ID and ABA routing number marked optional. Amount and destination currency fields present | Personal-account variant, other regions' fields/IBAN, provider field identifiers and validation |
| Bank currencies | Dropdown displayed USD/EUR/GBP | Eligibility and bank/country restrictions for each currency |
| Verification | Names must exactly match bank account. Country and residential address locked to verified details; contact support to change | Full KYC eligibility contract, restrictions and failure reasons |
| PayPal | Disabled, temporarily unavailable | Future availability and eligibility |
| Amount | Numeric fields; reward reference displayed as 1 UPS = 1 USD | Input/output precision, rounding, spendable/reserved balance, rates and provider minor units |
| Max | Clicking crypto Max changed the draft numeric field; it was cleared without continuing. The captured value did not match the compared displayed redeemable figure | Calculation, units, rounding and fee adjustment. No Max semantics are implemented from this ambiguous observation |
| Pricing/limits | No fee or fixed min/max/daily limit displayed in the inspected incomplete forms | Current account-specific limits, fee amount/currency and gross/net quote |
| Actions | Crypto: CONTINUE WITHDRAW; bank: REQUEST WITHDRAWAL. Both disabled when incomplete. Bank offers Save my details for future withdrawals | Review/OTP sequence, final confirmation text, challenge binding and cancellation behavior |
| Preview | No clearly read-only preview accessible without completing sensitive destination fields | Quote transport/schema, owner/input binding, expiry, invalidation, authoritative result lookup and financial idempotency |

The public official FAQ at `https://unetwork.io/faq` was checked. Its visible currencies/networks concern license purchases; they do not establish payout capabilities. Official linked user-guide PDFs could not be read by the web reader because its content-length limit was exceeded. Search excerpts and third-party discussions are not promoted to current payout limits or API contracts.

No official payout schema/authorized transport was established. Handoff implementation phases for live capabilities, quotes, validators, bank storage, owner challenges, attempts and receipts remain blocked at their contract prerequisites. Existing unsupported adapters stay in place. The UI observations must not enable runtime methods.

## Independent review and resolved regression

An independent read-only reviewer examined the foundation against `origin/main` and found one P2: a malformed provider history timestamp could throw from `toISOString()` and blank the withdrawal page. Existing upstream normalization permits nonempty timestamp strings, so this is a concrete user-visible regression.

Before changing runtime code, added one representative case to the existing browser harness, substituting a synthetic malformed history timestamp. It failed before the fix. Replaced direct conversion in `src/components/withdrawals-workspace.tsx` with the existing safe `formatTimestampUtc` convention; invalid dates display an unavailable dash and valid dates remain UTC. The case passed after the fix. No new unit tests or speculative parser matrix were added.

The reviewer found no other actionable foundation security defect within the disabled-live scope. Static re-review confirmed the timestamp fix resolves the P2 and found no remaining actionable issue in the changed formatter/harness area. The reviewer did not duplicate the implementation agent's executed checks. Missing live contracts remain release prerequisites, not evidence of reviewed live integration.

## Executed checks and scope

Using bundled Node 24.19.0 and existing dependencies, without a dependency/browser installation:

- At original head `99041d28587523e8109be152e26b2dd5aa98173f`: all three existing withdrawal HTTP/storage integration declarations passed; original six-group browser flow passed.
- Runtime candidate is that head plus the safe timestamp formatter change; browser harness adds one regression. `npm run verify` passed, including lint, TypeScript/build, existing suites, contract/security/client/bundle guards and anonymous public KYC/bridge canary. The canary is not payout proof.
- Updated seven-group actual BFF/Vite/browser synthetic flow passed. Four synthetic address-book POSTs, zero payout requests and zero browser errors. Captures and containment checks passed at 375/768/1280/1440; light captures inspected directly. Broader dark-theme/keyboard/a11y checks were not freshly executed in this continuation.
- Browser reruns had concrete reasons: the intentional pre-fix failure; then a persisted synthetic fixture from the original successful run prevented the opt-in journey from starting again. Restarted the fixture server to reset its in-memory book and reran successfully. Fixture server stopped afterward.
- Existing messaging browser suite was not repeated: no shared BFF, routing or messaging runtime was changed.
- Normal PR CI Verify run `37239867295` passed for head `99041d28587523e8109be152e26b2dd5aa98173f`; checkout log establishes tested synthetic merge `6d5e7bcb4cce1f430f20d77c840a921ea0b6ac69`, with base/head above. This result does not cover a later published candidate.

No optional paid OCR/full scan, manual Actions dispatch, migration activation or production test was run. Synthetic artifacts remain ignored under `artifacts/withdrawals/`. Tests added: one scenario in the existing browser harness; no new test declarations/files.

## Remaining gates

The subsequent [public-source evidence and portal handoff](withdrawal-provider-source-evidence.md) records additional client observations and the supported immediate path, with fresh light/dark responsive verification. Backend contract prerequisites below remain unresolved.

Establish authoritative provider contracts before live implementation; obtain review of those implementations and schema/key lifecycle; verify fresh responsive/dark/keyboard/accessibility behavior for material UI changes; pass exact-candidate CI; obtain explicit release authorization and rollout/rollback plan. Financial confirmation remains owner-controlled. The PR is not ready to merge.

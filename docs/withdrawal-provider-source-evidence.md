# Current public portal source evidence — 2026-10-04

## Scope and verification plan

Continues PR #59 from clean head `9c269566b4884fbad84c2bc610a88ebf30d3af52`. Applicable repository instructions: `AGENTS.md`; continuation constraints: `docs/withdrawals-local-agent-handoff.md`. Existing actual BFF/Vite/browser harness chosen before implementation. Its unsupported-capability scenario was extended before the UI change to check the official portal link, absence of destination/amount controls and light/dark containment at required widths; failed before implementation and passed afterward. No new unit test declarations.

The frontend-app-builder and web-design-guidelines skills were not present in the available catalog/checked skill directories. Existing NodeHub components/tokens and browser harness were used under the authorized fallback. Current Vercel Web Interface Guidelines were fetched from `https://raw.githubusercontent.com/vercel-labs/web-interface-guidelines/main/command.md` for the changed UI review. The agent-browser executable was unavailable; the handoff's existing Playwright harness used the already installed bundled module and Chrome without installing software.

## Source and confidence

Public portal HTML at `https://manage.unetwork.io/withdrawals/allocation` references `https://manage.unetwork.io/assets/index-BGqiL0r9.js`. Read that public bundle without credentials, API calls or session access. SHA-256: `9560f2c5719b8d9d8ba7dfe906c276c20eeb30a956f540d673629310dc0a76f0`. Full public source is an ignored local research artifact, not published evidence. Facts below are **official public client source observations**, not independently verified backend contracts or live account eligibility. No account data is present in these facts.

## Resolved client-side details

| Area | Observed source behavior | Qualification |
| --- | --- | --- |
| Chain keys | Ethereum `eth`; Binance Chain `bsc`; Solana `sol`; Ripple XRP `xrp`; Cardano `ada` | Client request keys, not on-chain IDs or token contracts |
| Asset keys | Native ETH `eth`, BNB `bnb`, SOL `sol`, XRP `xrp`, ADA `ada`; stablecoins `usdt`/`usdc`; SHIB `shib` | Client serialization only; no runtime allowlist enabled |
| Options | Calls `rewards_withdrawal_options`; consumes `options[]` with `chain`, `asset`, `available`, `minAmountMicros`, optional `feeMicros`; client cache 60 seconds | Response schema/version, ownership and errors not network-verified |
| Reward denomination | Converts micro units with 1,000,000 per UP. Crypto displayed available amount is floored to cents | Not the withdrawal input precision guarantee |
| Crypto Max | Sets `min(displayed available amount, 150)`; same client maximum check | Explains earlier Max mismatch. Not a verified backend limit or daily allowance |
| Crypto minimum | Uses returned option `minAmountMicros`, otherwise fallback 5 UP | Unknown current returned values; fallback is not authoritative pricing |
| Crypto quote request | `chain`, normalized `walletAddress`, asset key, `amountMicros`; local timestamp added for query refresh | `rewards_request_withdrawal_quote` existence and payload are source-observed; no request executed |
| Crypto quote consumption | `expiresAt` interpreted as seconds or milliseconds; `originalAmountMicros`, `exchangeFeeMicros`, `asset`, `assetAmount` | No documented quote identity, signature or owner/destination binding |
| Crypto review | Confirm Withdrawal; Amount/Fee/Asset/Asset Amount; countdown; expired quote refresh; invoice preview; invoice-correct acknowledgement; Turnstile; final CONFIRM | Source-observed only; no review opened with sensitive destination data |
| Crypto submission | `type: crypto`, chain, wallet address, asset key, asset amount, full quote, `invoiceAgreed`; CAPTCHA passed as `x-turnstile-token` to `rewards_request_withdrawal` | No call executed. No provider idempotency key is visible in this path |
| XRP tag | Decimal digits, safe integer 0 through 4294967295. Classic mainnet address plus supplied tag converted to mainnet X-address. Tagged X-address plus separate tag rejected. Testnet X-address rejected | Client validation; server acceptance and canonical persistence still unverified |
| EVM addresses | Uses checksum validator, rejects zero/dead burn addresses; warns for all-lowercase checksum-free address | Client behavior alone is insufficient to wire real saved destinations |
| Solana | Base58 decoding must yield 32 bytes | No server acceptance/ownership proof |
| Cardano | Bech32 prefix `addr`, or legacy Ae2/DdzFF base58 path | Client legacy path does not demonstrate full server checksum validation |
| Eligibility gates | Detected region restriction; confirmed account email plus account verification read; KYC identity and address verification | Actual restrictions/reasons remain account-specific. No OTP requested or verification performed |
| Bank minimum/cap | Client minimum 200 UP; available maximum is minimum of reward balance, 1000 UP, and returned `rewards_compute_available_bank_withdrawal` | Not a backend maximum/daily limit guarantee; computed availability contract unknown |
| Bank regional fields | Verified residence country/address; account type personal/business; account number changes to IBAN for a country set; routing label varies among ABA, sort code, BSB, IFSC, transit/institution and other bank codes | Regional client form structure; no private bank read performed |
| Bank quote request | `withdrawal_quote_bank` body: method defaults to bank, `amountMicros`, `destinationCurrency`, `bankCountry` | No destination needed in this client quote body, but server side effects not documented; not probed |
| Bank quote consumption | `amountMicros`, `destinationCurrency`, `feeMicros`, `netMicros`, `destinationAmountMicros`, `fxRate`, `fxBase`, `fxQuote`, `corridorType` | No quote ID/expiry is evident in this consumed bank object |
| Bank submission | `rewards_request_withdrawal_bank`; bank details, currency, amount, consumed quote fields and invoice acknowledgement; optional bank save happens before submission | No requests made or bank details stored |
| PayPal | Method selection disabled in client. Source contains GBP payout/email fields and separate request route | Dormant source does not establish current availability |

Client source does not establish server idempotency, duplicate behavior, durable attempt lookup, uncertain-result reconciliation, quote integrity or session-revocation semantics. Those gaps prevent enabling embedded real financial transport. A client can omit a header while the backend uses another mechanism; absence here is **unknown**, not proof that the provider lacks protection.

## Implemented immediate path

When embedded capabilities are unsupported, NodeHub now displays a primary **Open Unetwork withdrawals** link with a clear external-portal handoff. It includes no account/amount/destination parameters, opens a new tab with `noopener noreferrer` and no referrer, and replaces unusable local amount/address-book inputs. Only the explicitly synthetic fixture shows the local draft and saved-destination editor. Existing read-only history remains available.

This lets the owner reach the existing provider flow; it does **not** implement embedded live withdrawals. Provider-owned eligibility, pricing, challenges, invoice acknowledgement and confirmation remain in the official portal. No live call, destination save, OTP, CAPTCHA, signature, financial submission, schema activation, merge or deployment was performed.

## Remaining integration input

Requested current official withdrawal API documentation or access to provider backend source. Required: versioned capability/error schema; authenticated quote semantics and owner/input/expiry validation; authorized transport and Turnstile purpose/origin handling; idempotency scope/retention and same-key retries; transaction lookup after uncertain outcomes; receipt/status transitions; server address/network/memo validators; bank data protection/retention and production storage lifecycle. Do not implement guessed endpoints or copy the public client into the BFF as proof of these guarantees.

## Validation

The updated existing seven-group browser flow passed, including unsupported-portal privacy/navigation assertions, malformed history timestamps, committed-save interruption, synthetic opt-in/add/rename/reuse, uncertain-save refresh, session clearing and responsive containment. Four synthetic preference POSTs; no payout requests or browser errors. Portal captures generated and visually inspected in both light and dark at 375/768/1280/1440. Link focusability was checked; this is not a complete keyboard or accessibility audit.

`npm run verify` passed on this runtime candidate, including lint, typecheck/build, integration/security/contract guards and the existing public read-only canary. No new test files or declarations were added; the existing unsupported-capability scenario was extended for the changed behavior. The intentional pre-implementation failure and subsequent successful run establish the regression check.

Independent read-only review found no actionable safety, privacy or UX defects. It checked fixed-link protections, hidden synthetic controls and documentation scope; it did not reproduce the bundle research or execute suites. Exact published-head CI remains a separate gate. No merge or deployment was performed.

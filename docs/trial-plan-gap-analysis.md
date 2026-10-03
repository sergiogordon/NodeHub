# Trial plan: focused gap analysis and safe completion

The first two sections preserve supplied 2026-10-01 evidence from the verified source handoff. They are historical source findings, not live verification by this consumer. The current-main port and remaining release decisions are recorded below.

## 1. Verified public sources and remaining accounting facts

Updated 2026-10-01 after authorized read-only native Comet verification and public contract reads. Private wallet addresses, NFT IDs, account reward totals, allocation counts and CSV captures remain outside committed documentation. No further live browser investigation is needed for this handoff.

**The commercial inventory source is established.** The official [2026 litepaper](https://storage.googleapis.com/unetwork-io/UNETWORK_LITEPAPER_2026_V1.pdf), pp. 8-10, distinguishes UNSL node NFTs from Operator Software Licenses. The current [official portal bundle](https://manage.unetwork.io/assets/index-BGqiL0r9.js) and [bridge configuration](https://unityedge.io/api/v1/bridge/config) publish the UNSL contract `0x0297ADB0934D6356dBdEb5E313B12e0b69d327ec` on World Mobile Chain (869) and Ethereum (1). The portal uses `balanceOf`, `tokenOfOwnerByIndex` and `licenseCount`; its Nodes view includes zero-license NFTs. It binds its connected wallet to its signed-in wallet. Do not count licenses, wallets, performance node IDs or divide license totals by 200.

The portal can omit failed individual contract reads and does not pin the inventory to one block, so its displayed total alone cannot certify completeness. Public read-only RPC verification did establish a complete WMC ownership enumeration at finalized block 33,779,243, timestamp 2026-10-01 18:50 UTC: unique token enumeration and every `ownerOf` result matched the wallet rendered by NodeHub. The verified single-chain minimum exceeds the approved threshold of two. Account-specific quantities/identities are redacted here. Ethereum's published RPC reset the connection through two HTTP clients; no wallet network switch/signature/grant was initiated. The portal showed an empty current-wallet bridge request view; that is not a full escrow/canonical asset reconciliation.

**Threshold logic is asymmetric.** A trusted, fresh minimum greater than two proves upgrade eligibility even when another chain is unavailable. Missing chains do not negate that proof. A minimum of zero, one or two cannot prove free eligibility. Free requires a complete exact count. Never sum independent chain counts before establishing canonical bridge identity and escrow/transfer treatment.

`server/unsl-node-evidence.mjs` now implements the actual read-only contract enumerator, with fixed published chains/contracts, finalized-block pinning, chain/code checks, unique enumeration, owner verification, block-hash recheck, freshness, bounded requests and sanitized failures. It reads no license counts and therefore includes zero-license NFTs. It validates the session against the fresh tenant owner before any RPC. Its evidence supplies the largest verified single-chain inventory as a minimum and deliberately leaves the global exact count unavailable until canonical cross-chain/bridge policy is reviewed. Large inventories scan three NFTs to establish a bounded minimum and explicitly mark chain coverage incomplete.

The enumerator is integrated into `POST /api/account/plan/refresh-evidence` through `planTest.nodeOwnership` in the local, signed-session test BFF. It is off by default, has no default/global fetch, and the BFF requires an explicitly injected mock RPC transport. Production remains legacy/off and rejects activation. Deterministic tests exercise the actual parser/encoder and signed HTTP path against synthetic contract responses; the integrated adapter was not run against the owner's account. The earlier manual public contract verification is evidence of the source, not production acceptance.

**USD denomination and an aggregate export are established.** The official [2026 ULO user guide](https://storage.googleapis.com/unetwork-io/ULO%20UNETWORK%20USER%20GUIDE%202026.pdf), page 16, explicitly states `1 UP = $1.00 USD`. UP is a dollar-linked reward unit; UNO denotes the owner role, not a token symbol. The foundation's synthetic `asset: UNO` remains a fixture marker, not a provider asset contract. Withdrawal fees and UNT payout conversions are separate accounting concepts.

The already authenticated official Statistics page exported a client-side `90D` CSV with `date,task,ups,allocations`, covering every date from 2026-09-01 through 2026-09-30, with no duplicate date/task rows. It reports daily task amounts and allocation counts. Neither those private totals nor lifetime/available balances are committed or consumed by billing. The portal offers rolling 24H/7D/30D/90D/All ranges; its 30D range on October 1 omits September 1. `statistics_incentives_daily` defaults to `scope: all`; task buckets do not identify the owner/operator/referral beneficiary, completion/availability, reversals or immutable snapshot/finality. This is useful September aggregate evidence, not a certified owner-only monthly meter.

Existing `rewards_get_allocations` remains an authenticated read with recipient subject checks. Selected-license owner allocations verify current ownership and type `license_owner`; see [license-earnings-perspective.md](license-earnings-perspective.md). Account pages and selected-license projections are not substitutes for complete historical owner attribution. The account guide's deletion policy removes reward history, so indefinite retained provider history cannot be assumed.

Remaining external facts/policies before production:

- Canonical cross-chain UNSL identity, bridge escrow/in-transit semantics and complete coverage needed to certify at most two; supported/finalized RPC availability and source-change validation.
- A complete owner-only closed-month ledger/snapshot, with stable allocation IDs, coverage/count reconciliation and corrections/reversals, including rewards after license transfer or account deletion.
- Recognition date (earned/credited/completed/available), pending treatment, close/finality and late adjustment rules; owner share versus gross and referral exclusions.
- Approved cent rounding at the monthly conversion boundary, treatment of withdrawal fees and historical lease-share changes. Published UP/USD parity is established; no guessed token market price is needed.

These facts block real monthly prices and production activation. They do not block a verified minimum above two or local mocked checkout/settlement/UI testing.

## 2. Payment reconciliation and recurring meter

At f7b841f, signed raw-body verification, explicit intent, price binding, event replay/order handling, failed/canceled subscription behavior and paid-through were implemented. An active synthetic subscription could grant test paid access without invoice settlement. No recurring meter existed. No Stripe API credentials, products or real checkout calls existed.

Deferring real payment operations was correct; deferring the purely mocked reconciler and monthly preview was broader than necessary. This follow-up adds them within the approved local scope:

- An immutable consent-bound meter per intent/UTC service month, priced from the latest complete closed-month synthetic reward snapshot. Concurrent calls converge. Missing new-month evidence blocks renewal; a meter never extends access or creates an invoice.
- Signed test invoice.paid / invoice.payment_failed wake-ups use an injected **mock-only current-state reader**, not the event label or creation time as settlement truth. The normalized mock contract binds account, customer, subscription, intent, meter, latest invoice, amount/currency, service period and paid-through; its observation expires after 60 seconds.
- Paid test access requires a reconciled paid invoice and active subscription. Invoice-first delivery returns awaiting_subscription without a grant or completed-event marker, permitting retry after binding.
- Superseded invoice events cannot revoke a newer receipt. Replays are idempotent; mismatched/partial/stale evidence fails closed. Cancellation racing the read wins via compare-and-swap and cannot acquire an unconfirmed renewal.

This normalized mock contract is **not a claimed Stripe wire schema**. [Stripe subscriptions](https://docs.stripe.com/billing/subscriptions/webhooks) ties provisioning to paid invoices plus active subscriptions; its [webhook guidance](https://docs.stripe.com/webhooks) explains unordered delivery and retrieving current objects. Real integration still needs a reviewed API-version adapter, authorized current invoice/subscription reads, settlement/refund/dispute policy, variable-price configuration, retry/reconciliation execution and a production schedule. No transport or credentials are added and no live objects are created.

Local tests cover invoice-first retry, duplicate/conflicting wake-ups, misleading event labels, superseded failures, amount/currency/account binding, stale/partial evidence, month rollover without rewards, formula re-pricing, concurrent meter creation, exact expiry and cancellation during reconciliation. Signed HTTP fixtures dispatch invoice wake-ups through the existing signature boundary.

## 3. Current-main port and local preview

The consumer verified the handoff archive and full patch hashes, then reconciled the bounded delta with main `a106a4945c65defd327a54935f608ef02d611598`. It did not merge the obsolete base, repeat live account investigation or overlap the CCV website writer. See [provenance and PR47 diagnostic status](trial-source-handoff.md).

Build with `npm run build`, then run `node server/trial-plan-preview.mjs`. Open the printed loopback controls and Settings links. This tool uses one disposable synthetic owner and cannot authenticate a real wallet, send messages, contact billing/model providers or alter a real trial. Restart resets only the preview. Scenario controls cover exact expiry, incomplete minimums, free eligibility, unknown/stale proof, immutable monthly pricing, mock paid invoices, failed payments and cancellation. Synthetic Luna evaluation reserves its allowance and retains human review.

## 4. Exact activation prerequisites

- Review canonical cross-chain UNSL identity, bridge escrow/in-transit treatment and complete coverage for free eligibility. A fresh minimum above two is enough for an upgrade decision.
- Supply a complete, final owner-only monthly reward ledger. The established September aggregate and UP/USD parity do not certify owner R. Review period recognition, late adjustments/reversals, cent rounding and owner attribution after transfers/deletion.
- Approve cohort admission/start dates, existing paid commitments and legitimate wallet-change handling. Default production preserves pilot access and never starts a trial.
- Approve evaluation allowance sizes, evidence freshness, paid feature surface and failure/cancellation semantics before converting them into commercial terms. Trial duration, two-node threshold and approved formula stay fixed.
- Review additive `0019_trial_plans.sql` separately. It is not remotely applied by this port. No production store reads the new table while trial activation is off. If PR39 lands separately, validate the combined migration ledger; never renumber or rewrite an applied migration.
- Real billing still needs an approved API-version adapter, variable pricing, current-state invoice/subscription reconciliation, refunds/disputes, retry execution and explicit owner opt-in. No provider credentials or transport are added here.
- Trial-included live Luna needs separate integration with existing encrypted Settings and its consent/spending controls. The local evaluation lane cannot call a model provider. This port does not disable or rebuild existing live Luna.
- Run separately approved authenticated staging acceptance against the exact release and reviewed schemas before any activation. Code review and CI do not prove live behavior.

`NODEHUB_PLAN_ACTIVATION` other than `off` throws. Local test mode requires non-production, loopback origins and injected upstream mocks; the mock billing reader explicitly declares `testOnly:true`. No live billing, issuance, credentials, paid billing, nightly digest, release flags, remote migration, merge or deploy is authorized by this handoff. PR39 remains independently held for its configuration freeze and staging gate.

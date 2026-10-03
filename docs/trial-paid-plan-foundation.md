# NodeHub trial and paid-plan foundation

Selectively ported from the verified 2026-10-01 source handoff onto current main `a106a4945c65defd327a54935f608ef02d611598` on 2026-10-03. **Production activation is off and explicitly rejected.** No production migration, billing product, checkout session, invoice, payment, credential, provider grant, customer message or live model call was created.

This is a working, gated foundation with an off-by-default official UNSL ownership enumerator, synthetic integrated RPC tests and test billing events. Read-only verification on 2026-10-01 established a trusted owner-bound WMC minimum above two, official UP/USD parity and a September aggregate export. Complete canonical cross-chain coverage and certified owner-only monthly accounting remain unresolved. See [the updated gap analysis and manual preview instructions](trial-plan-gap-analysis.md). Private account captures remain outside committed documentation.

## Approved commercial policy

- New owners receive 30 free days regardless of node count, with bounded included AI.
- At the exact server timestamp `trialStartedAt + 30 * 24 hours`, the trial ends. The deadline is exclusive, including milliseconds; browser time does not decide access.
- Afterward, at most **2** verified actual provider-owned nodes qualifies for free. More than 2 requires an explicit paid choice to retain paid features. Unknown, partial, stale or mismatched evidence cannot qualify for free. A fresh verified minimum greater than two establishes upgrade eligibility without claiming a complete exact total.
- Monthly paid price in USD is `max($5, min($20, 5% * max(0, attributable monthly owner rewards (UP) valued in USD - $20)))`.
- The paid plan includes a small Luna allowance. The earlier separate AI add-on is not implemented.
- Trial expiry creates no checkout, payment or invoice. Nodes, rewards, history, inbox context and saved work remain available to read.

## Local assumptions requiring review before activation

These are explicit evaluation settings, not additional approved commercial terms:

| Item | Local foundation behavior |
| --- | --- |
| Node evidence freshness | Less than 6 hours old, with no future timestamp; refresh remains independently accessible after expiry. |
| Node evidence contract | Trusted server adapter supplies detailed, confirmed NFT ownership bound to subject/wallet. Exact complete counts can qualify for free; a verified minimum above two establishes upgrade eligibility. The UNSL adapter keeps canonical all-chain completeness pending and never sums potentially bridged representations. License indexes are insufficient. |
| Reward period | Latest fully closed UTC calendar month; complete verified UNO owner benefit and a documented USD valuation. |
| Rounding | Integer USD cents, 5% rounded half up before the $5 minimum/$20 maximum. |
| Trial AI | 100 units and $0.25 cost cap for the entire trial, across calendar months. |
| Free AI | 10 units and $0.05 cost cap each UTC calendar month. |
| Paid AI | 100 units and $0.50 cost cap each UTC calendar month. |
| Reservations | Each check reserves one unit and $0.01 before work. Both ceilings apply, yielding at most 25 trial, 5 free or 50 paid checks with these settings. Failed, refused or interrupted work conservatively retains its reservation. |
| Failure/cancellation | No payment grace period. Paid test access requires both an active subscription and a reconciled paid test invoice. Remaining trial/free eligibility can still apply. Local cancellation retains only confirmed paid access through its exclusive deadline and cannot extend it via a delayed event. |
| Proposed paid surface | New AI generation, scans/automation execution and license/messaging mutation paths. Account, evidence, node/reward/history/inbox/saved-draft reads remain available; existing mutation approvals and reviewed-send rules still apply. |
| Equal-time webhook events | Different events with the same provider creation time pause paid access for reconciliation rather than grant access based on delivery order. |

Examples: $0, $20 and $120 monthly rewards all produce a $5 preview; $220 produces $10; $420 or more produces $20. Missing evidence produces an unavailable price, never a guessed $5 charge.

## Identity, durability and enforcement

`migrations/0019_trial_plans.sql` adds a separate admission ledger without backfilling accounts or modifying the existing subscription tables. Unique owner subject and canonical signed wallet prevent reconnects or recreated identities sharing that wallet from receiving another trial. Immutable identity/trial columns and retained ledger rows preserve this decision across account removal. The start derives from server-created, verified tenant provisioning and is durable before the local test sign-in response succeeds. A changed account/subject/wallet binding fails for review instead of starting again.

This cannot prove that a new wallet and new provider identity are the same human. A stable provider owner identity and the policy for legitimate wallet changes are still required; no claim of complete anti-Sybil protection is made.

The D1 plan adapter reads fresh on every decision and uses a revision compare-and-swap update for every state mutation and AI reservation. SQL uniqueness binds customer and subscription IDs to one account. Two independent SQLite connections exercise competing reservations and cross-connection revocations. The plan lane also resolves fresh tenant membership/status from D1 without overwriting an isolate's dirty working set. The explicit memory adapter exists only for local tests; production Node storage is not activated.

HTTP routes resolve the signed wallet session and reject client-supplied owner IDs, counts, timestamps, amounts and query parameters. Central API gates run before paid adapters. Jobs await authorization again at execution; each admitted AI path reserves its own budget. A commercial cap or expiry ends queued work with an actionable state instead of retrying as an upstream rate limit. Stored work remains intact.

The account panel uses existing UI components and tokens. It shows the server deadline, exact count, explicitly labeled verified minimum or unknown state, included allowance/cost cap, pricing formula, consent and cancellation state. It refreshes from the server every 15 seconds, on focus and at the server deadline. A browser timer triggers a read, never a grant. Synchronous action guards prevent double-click duplicate requests; errors retain the signed-in session.

## Existing customers and proposed pilot admission

The default-off rollout preserves existing pilot and paid account authorization, billing and usage behavior. No existing account is automatically admitted, expired, downgraded or charged. Default production sessions do not acquire a trial panel; the existing Account & plan and live Luna Settings UI is preserved. The local test lane can show an existing-account preservation message. New-plan production activation is also blocked for newly provisioned accounts until provider contracts and rollout approval are complete.

For the test lane only, a required fixed server admission cutoff admits newly provisioned owners and leaves earlier accounts as `legacy_pilot`. No production cohort migration or operator admission endpoint is included.

Proposed production handling: review the existing account cohort and existing paid commitments, notify eligible pilots of the approved terms, record an explicit operator-approved admission/start date, and give admitted pilots a complete 30-day window from that approved start. Existing paid customers need an explicit transition preserving their current commitments. Preserve the admission ledger and recorded consent; do not derive a retroactive trial deadline from an old creation date. This policy and migration require separate approval and implementation.

## Billing lane

The existing raw-body signed webhook boundary is reused. Events for `nodehub_paid_v1` cannot fall through to legacy metadata-based entitlements. New-plan live-mode events are rejected even if signed.

Local checkout is a consent-bound immutable **preview**, with no provider checkout URL or payment operation. Consent covers the approved monthly formula and its $5-$20 bounds. The existing signed webhook route accepts synthetic test events only when the local lane is enabled. Subscription notifications require a matching intent, account, plan, fixed test price ID, amount, currency, monthly interval, customer/subscription binding and a valid future paid-through timestamp. An active notification alone cannot grant access. Exact replay is idempotent; payload reuse conflicts, older subscription notifications are ignored, ambiguous timestamps pause access, and failed/canceled events revoke paid grants. A canceled intent cannot create a new subscription. Replay retention has a bounded fail-closed capacity.

Signed test invoice wake-ups use an injected mock-only current-state reader. Its normalized contract binds the owner account, explicit intent, meter, customer, subscription, latest invoice, amount/currency, UTC service month and future paid-through. Observations expire after 60 seconds. Invoice-first delivery cannot grant access and remains retryable. Superseded invoice wake-ups cannot override a newer receipt. A current paid invoice plus active subscription is required to grant paid test access; the event label itself is not settlement truth. This is an internal mock contract, not a claimed Stripe wire schema or real payment acceptance.

The local recurring meter is an immutable preview per intent and UTC service month, priced from the latest complete closed-month reward snapshot. Concurrent requests converge to one meter. Missing new-month evidence blocks preparation; preparing a meter creates no invoice and extends no access. Provider-confirmed cancellation is terminal for that subscription; a later active event cannot revive it. Resubscribing requires a new explicit owner intent. Cancellation racing a current-state read cannot acquire an unconfirmed renewal.

The real provider API-version adapter, current-object read transport, retry/reconciliation worker, production schedule, variable-price configuration, settlement/refund/dispute policy, tax handling and customer transition remain pending. No real billing operation is activated or performed.

## Luna lane

`server/owner-luna.mjs` prepares the owner-scoped mock integration. It is off by default and has **no HTTP transport, provider endpoint, credential or live-enable path**. Enabling the mock requires both an injected mock responder and meter. Tenant mismatch rejects before generation. Admitted Support Brain routes use deterministic review instead of configured external judges whose bounded cost contract is unverified.

The official [GPT-6 Luna model documentation](https://developers.openai.com/api/docs/models/gpt-6-luna) and [Structured Outputs guide](https://developers.openai.com/api/docs/guides/structured-outputs) were checked on 2026-10-01. The prepared payload uses `gpt-6-luna`, Responses `text.format` with a strict nullable-draft JSON schema, `store: false`, no tools, and bounded input/output. Malformed/refused/sensitive/unsafe outputs yield no draft. Drafts still pass existing policy and decision layers; preview, explicit confirmation and reviewed-send protections are unchanged. Deterministic synthetic evaluations passed. **Luna was not tested live.**

## Running the local lane

Ordinary starts keep activation off. `NODEHUB_PLAN_ACTIVATION` other than `off` throws `PRODUCTION_PLAN_ACTIVATION_UNAPPROVED`.

`NODEHUB_PLANS_TEST_MODE=1` requires non-production mode, loopback-only allowed origins and an explicitly injected mocked upstream fetch. Its `planTest` constructor options provide the server clock, cutoff, trusted evidence reader (including `nodeOwnership: { enabled: true, rpcFetch: mock }` for the real UNSL enumerator against mocked RPC), mock-only current billing reader and storage. The UNSL option requires the fresh signed tenant binding; no browser can supply its chain, contract or wallet. It is not a CLI live activation flag. With a D1 binding, use the D1 adapter and the new local schema. The signed HTTP fixtures construct the lane without real provider credentials or customer data.

For manual testing, `node server/trial-plan-preview.mjs` starts a separate disposable synthetic preview bound to `127.0.0.1:5294`. Open `/__trial_preview` and its Settings link. Scenario controls exercise exact trial expiry, two/three nodes, missing/stale evidence, explicit paid consent, mock invoice settlement, failed payment and Luna readiness/evaluation. The tool refuses production mode and blocks real authentication, billing and sends. It never imports into production runtime. See the gap analysis for local commands and scenario steps.

Account routes:

- `GET /api/account/plan`: current server decision, with no query parameters.
- `POST /api/account/plan/refresh-evidence`: empty JSON; unavailable provider contract stays unknown.
- `POST /api/account/plan/checkout-preview`: only `{ "consent": true }` in the local lane.
- `POST /api/account/plan/cancel`: empty JSON; local test cancellation only.
- `POST /api/account/plan/renewal-preview`: empty JSON; immutable test monthly meter only, with no invoice or access extension.

Evidence is accepted through trusted internal adapter methods, never a browser count/reward upload route. Synthetic reward snapshots are immutable per month.

## Outstanding facts and rollout gates

1. The UNSL commercial unit, published contracts and owner enumeration source are established. Review canonical bridge identity, all-chain completeness and reliable RPC finality/availability before certifying free eligibility. Verified minimums above two already support the threshold decision.
2. Published UP/USD parity and a full-September daily aggregate export are established. Confirm owner-only monthly attribution, historical retention, recognition/finality, corrections and rounding before using any aggregate for billing.
3. Approve allowance values, evidence freshness, paid feature surface, monthly period/valuation and failure/cancellation policy.
4. Approve stable owner identity/wallet-change handling and an explicit pilot/paid-customer admission plan.
5. Review and implement the real payment API-version adapter, settlement/reconciliation execution, recurring schedule and authorized production configuration. The UNSL ownership enumerator is implemented and integrated in the signed local mock lane; production transport/admission remain off. Mock invoice reconciliation and monthly preview are implemented locally; they are not actual provider acceptance. No live products, prices or secrets were configured here.
6. Separately approve live model processing, its credentials, bounded spend contract and model evaluations. Mock evaluations are not live-provider verification.
7. Review/apply the migration in an approved environment and complete staging acceptance before any production activation. This task performed no remote schema changes.

## Current-main reconciliation and validation

The original source predates native live Luna Settings, remembered sessions and PR47. Those current-main implementations are retained. Only admitted local test owners use deterministic Support Brain generation; native model generation and model-key setup are denied in that lane before a provider call. Existing pilots and production Luna continue through their reviewed implementation. The historical owner-Luna module is an isolated mock used by the loopback preview, never a production transport.

The current Support Brain identifier minimization is preserved, with tenant identity passed separately to the local owner-bound mock. No global Luna enable/disable flag replaces live Settings. Trial plan status is added to sessions only in local test mode.

Duplicate node identities invalidate exact and minimum evidence instead of certifying a smaller inventory. The HTTP boundary rejects null, array and primitive bodies. Interrupted committed checkout previews require a status read before another UI decision and converge on the original intent. The admission cutoff is fixed explicitly so a restart after tenant persistence still retries trial admission. A paid invoice keeps its original settlement deadline through payment revocation and cannot acquire a later deadline under another event ID. Account-settings saves are checked by the trial gate before their existing provider-write controls.

See [source provenance](trial-source-handoff.md), [activation gaps](trial-plan-gap-analysis.md), [failure modes](trial-plan-failure-modes.md) and [validation receipts](evidence/trial-plans/verification.json). Official review and exact-head CI are recorded on the PR. This document is not evidence of staging or production activation.

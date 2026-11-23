# NodeHub tiers and Stripe billing readiness

**Status as of 2026-10-19:** The tier and billing foundation is merged to main at `5e80839fe2b0cd863d76fae606b95371f5b9a6c5`. A follow-up source change adds an explicit live activation gate and production observability settings; it does not turn on billing or deploy. Production billing remains disabled pending secure Stripe setup, exact-head review and CI, and the approved production release. No production migration, subscription change, or customer charge has been made for this work.

Owner-provided read-only Mac Comet evidence reports that `https://manage.unetworknodes.io/api/health` rendered `status: ok`, `mode: live`, and `upstream: session-required`, with request ID `1290024e-b768-44da-adec-63098df4f34a`; `/#/overview` displayed an existing signed-in session. The browser UI did not expose HTTP status or headers. No new sign-in was performed, and anonymous/auth-boundary checks remain unverified. Treat this as partial owner-reported evidence; it is not an independent health, billing, or authorization acceptance check.

## Product and entitlement decisions

The owner delegated tier limits and approved the intended public prices and positioning:

| Plan | Price | Recommended fit | Included platform AI runs |
|---|---:|---|---:|
| Free | $0 ongoing | 1–2 nodes | 10 per UTC calendar month |
| Starter | $9/month USD | 3–7 nodes | 50 per UTC calendar month |
| Pro | $19/month USD | 8+ nodes or larger active ULO operations | 125 per UTC calendar month |

All plans retain current dashboard features. AI usage is included and capped, with no overage billing. An atomic per-tenant reservation happens before OpenAI egress; each platform-funded run holds a conservative $0.10 envelope, while BYOK runs hold $0 platform cost and still use the tier's run allowance. A second atomic D1 predicate limits all platform-funded OpenAI reservations across the production database to $25 per UTC month; BYOK does not consume that deployment-wide ceiling. At most 250 full $0.10 platform reservations can be admitted. Failed or uncertain dispatched attempts remain counted, and a dispatch-write ambiguity is retained conservatively. Reservations that fail before any dispatch attempt can be released. The Account view shows included use, remaining runs, and the UTC period. The `message.assist` success counter remains distinct from real model-run cost accounting.

Legacy stored `operator` IDs resolve to Starter entitlements without changing the stored ID. Existing Owner pilot and Trial identities/data remain intact. Missing or `not_configured` subscription state preserves a legacy stored entitlement. Nonactive paid subscription states, including canceled, unpaid, past-due, incomplete, or expired setup, fall back to Free; a paid plan with `cancel_at_period_end` remains active until Stripe reports it ended. No earnings or rewards are promised by these plans.

The OpenAI catalog model is `gpt-6-luna`. The current official Standard text rates are $0.10 per million input tokens, $0.01 cached input, $0.125 cache writes, and $0.50 output. The implementation uses at most 128,000 input and 2,200 output tokens per support generation phase, and 8,000 output tokens for visual extraction. Even pricing the full input as cache writes and adding the documented 10% regional premium, one support run with two maximum generation phases is bounded at $0.03762; one visual extraction phase is bounded at $0.022. Both fit the $0.10 reservation. This bounds only the controlled run, not unrelated API-project traffic, taxes, or external account spend. Self-service BYOK and platform-funded BFF/ULO assistance fail closed when the shared rate window expires on 2026-11-01; a reviewed price update is required before those model calls resume. Review the [current model pricing](https://developers.openai.com/api/docs/models/gpt-6-luna) before that date.

## Implemented behavior

- Server-owned Free/Starter/Pro catalog and effective-plan mapping used by Account, checkout, webhook reconciliation, support assistance, and monthly AI limits.
- Durable D1 reservation and settlement ledger keyed by tenant, UTC month, and caller idempotency key. The reservation is created before the first OpenAI request; both the tenant plan quota and the $25 shared platform budget apply under concurrent isolates. Dispatched or ambiguous attempts remain counted.
- Metered OpenAI paths include support runs and BFF drafts, scheduled ULO drafts, OpenAI visual guide/image extraction, and community generation. Jev remains unavailable on customer-funded paths because it has no reviewed per-run price. The legacy Owner pilot remains under its original bounded cumulative allowance.
- Google Cloud Vision remains a separately consented pilot with its existing 100-unit and $0.15 tenant/global ceilings through 2026-11-05. It is not included in the OpenAI run price or silently enabled for plans.
- Account shows actual AI usage and the UTC reset. Reaching a tenant cap blocks provider egress with a reset/upgrade explanation. If the deployment-wide platform cap is reached first, platform-funded AI pauses for the rest of that UTC month without consuming the tenant's run allowance. A visual guide paused at either cap remains private and resumable after the monthly reset or a plan change.
- Account-scoped Stripe Checkout, signed webhook handling, event replay/idempotency, current-Subscription reconciliation, invoice history, customer portal, upgrade/downgrade, payment failure/recovery, period-end cancellation, and deleted-subscription fallback are covered by synthetic end-to-end acceptance.
- `scripts/cloudflare-local-acceptance.mjs` runs the real Worker against an ephemeral migrated D1, explicit loopback origin, synthetic auth/Stripe responses, and deny-by-default provider egress. `cf:accept` never writes to production or staging.

## Stripe live setup and release gates

Sandbox Starter and Pro Price records were previously identified as `price_1US3tmFBpaLc9xqGcL9CUAK1` ($9/month) and `price_1US3uFFBpaLc9xqGeHJyjT53` ($19/month). These are sandbox IDs and must never be used in live mode. Live Price IDs, Stripe's active live webhook, live portal configuration, and live credentials remain unverified. The last account onboarding view showed business type incomplete. Test-mode Checkout and webhook/portal configuration also need a real sandbox session before hosted Stripe testing can be claimed.

The production webhook endpoint is `https://manage.unetworknodes.io/api/billing/webhook`. Subscribe only to `customer.subscription.created`, `customer.subscription.updated`, and `customer.subscription.deleted`; reconciliation fetches the current Subscription before committing the event. The portal policy is price-only plan changes, no proration, payment method and invoice history, and cancellation at period end. Do not alter an existing live endpoint until its dependent subscriptions and current configuration are confirmed.

The source live gate requires both explicit acknowledgment flags, the production Cloudflare deployment context and canonical allowed origin, live secret formats, a live webhook endpoint ID, and both configured live Prices plus the portal ID. Before status advertises paid choices or Checkout, portal, or invoice operations proceed, the Worker performs read-only Stripe GET checks for an onboarded account with charges and payouts enabled, the enabled exact-URL webhook with exactly the three subscription events, active monthly USD live Prices at $9/$19, and the active live portal policy above. Any mismatch or Stripe read error fails closed. Live Checkout and portal use a separate idempotency namespace; test-mode Checkout and portal retain their original keys so in-flight retries remain idempotent. A retained sandbox Checkout reservation is locally discarded when a properly configured live runtime first handles that account; test and live session IDs still cannot cross modes. Signed live subscription reconciliation remains a separate GET-only path so cancellation and payment-state updates can continue during a billing rollback.

Required secure Worker inputs (names only; never place values in chat, source, or logs):

- `STRIPE_BILLING_MODE` — remains `disabled` until all gates pass.
- `STRIPE_LIVE_SETUP_VERIFIED` — remains `0`; set to `1` only after onboarding, live prices, webhook/signing secret, portal, and public billing/legal/support terms are verified.
- `STRIPE_LIVE_BILLING_ACCEPTED` — remains `0` until the owner explicitly accepts live billing.
- `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`.
- `STRIPE_WEBHOOK_ENDPOINT_ID` — non-secret ID of the exact production webhook endpoint.
- `STRIPE_PRICE_STARTER` and `STRIPE_PRICE_PRO`; optional `STRIPE_PRICE_OPERATOR` only if an explicitly supported legacy mapping is needed.
- `STRIPE_PORTAL_CONFIGURATION_ID`.

The external handoff must complete Stripe business onboarding, create/verify live Products and monthly USD Prices, configure the portal, register the exact webhook/events, and enter required secret values through the approved Cloudflare secret input. Do not share secret values in chat. Confirm public billing, cancellation, payment-failure, tax, refund/dispute, support, privacy, and retention terms before accepting real payments. The source gate and production Worker mode remain closed until configuration and live reconciliation are verified. Production Wrangler config explicitly keeps `STRIPE_BILLING_MODE=disabled` and both acknowledgment flags at `0`.

Production Worker Observability is configured for persisted logs, full sampling, query-string redaction, and real-time Issues. Read-only account metadata showed Cloudflare logs were being ingested, but no Logpush jobs or Worker issue automations were configured at the time of inspection; no external notification destination was added. Cloudflare documents Workers Logs retention as up to 7 days (3 days on Free, 7 on Paid); the account's exact tier-specific retention was not checked ([Workers Logs limits](https://developers.cloudflare.com/workers/observability/logs/workers-logs/)). D1 Time Travel returned an available recovery point approximately 29 days old, but no restore was run. Cloudflare documents 30-day Time Travel on Paid and 7-day on Free ([D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/)). The application audit table has no automatic retention policy and must not be purged until an owner-approved retention period and export/recovery policy exist.

Migrations `0046_ai_run_reservations.sql` and `0047_stripe_live_checkout_reservations.sql` are additive and required respectively for metered provider paths and live Checkout reservations. Neither has been applied remotely. The reservation store checks for the new live-session column before advertising or creating Checkout. Preserve existing D1 rows and applied migration history. Deployment must follow local isolated acceptance and exact-head CI, merge normally, then request the existing `NodeHub production (manual)` Workers Builds publisher for that exact merged SHA. Finish with GET-only `cf:smoke` against `https://manage.unetworknodes.io`. Keep `staging.unetworknodes.io` blocked; do not bypass its WAF or use a substitute host. The GitHub workflow is a read-only readiness report, not a deployer.

The public pricing page still describes the old Owner pilot and says the new tiers are planned. Do not make it claim that paid billing is live until the production Price mapping, webhook reconciliation, portal, and end-to-end live acceptance are verified. No sandbox IDs or live secrets belong in frontend code.

## Stripe references

- [Create a Checkout Session](https://docs.stripe.com/api/checkout/sessions/create)
- [Customer portal configuration](https://docs.stripe.com/customer-management/configure-portal)
- [Retrieve a portal configuration](https://docs.stripe.com/api/customer_portal/configurations/retrieve)
- [Subscription webhooks and event ordering](https://docs.stripe.com/webhooks)
- [Idempotent requests](https://docs.stripe.com/api/idempotent_requests)
- [Cloudflare D1 `batch()`](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch)

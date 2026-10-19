# NodeHub tiers and Stripe billing QA

**Candidate basis:** verified `main` at `fe1c2cb6844a63542eee02bef5ebd59f887553ca`. Local checks below ran against the current candidate and are not hosted exact-head CI. Production billing remains source-gated off. No production migration, deploy, customer charge, or live Stripe call was made.

## Local verification

| Check | Result |
| --- | --- |
| `npm test` | Passed: 2,085 server/storage tests and 208 CI/script tests; zero failures; message-provider and settings/account checks also passed |
| `npm run cf:accept` | Passed: 41/41 isolated real-Worker checks using temporary auth state, migrated ephemeral D1, synthetic Stripe responses, and deny-by-default provider egress |
| Legacy source preservation | Passed: all four runtime graph checks with a new explicit, hash-pinned NodeHub tiers and billing delta |
| `npm run lint` and `npm run build` | Passed |
| `npm audit --audit-level=high` | Passed: zero vulnerabilities |
| `npm run audit:contracts` | Passed; no contract errors |
| `npm run security:scan` | Passed; no credential patterns in client artifacts |
| `npm run audit:client` | Passed; no browser credential primitives or direct upstream calls |
| Billing browser check | Passed: five assertions across 16 Account/Billing layouts at 375, 768, 1280, and 1440 pixels in light and dark themes |
| Production Wrangler dry-run | Passed with billing disabled; no deployment was requested |
| Public bundle check | Not verified; the executor's outbound fetch failed |
| Public canary | Not run; it performs live anonymous upstream reads and is not required for local billing acceptance |

The Account/Billing browser assertions cover account rendering, status failure/retry, no-subscription state, closed Checkout/portal without verified live config, invoice empty/failure/unavailable states, and demo isolation. They used generated synthetic auth data and made no Stripe call.

## Isolated Stripe lifecycle acceptance

The local Worker acceptance harness used a synthetic Stripe adapter and signed fixtures. It exercised account-scoped Checkout, webhook signature verification and replay handling, subscription creation, Starter/Pro upgrade and downgrade, payment failure to Free, recovery, period-end cancellation, portal access, deletion to Free, invoice/status reads, and release of the matching Checkout reservation. It confirmed 41 checks pass and all provider requests stayed inside the synthetic auth/Stripe allowlist. This verifies local lifecycle behavior, not connectivity to a configured Stripe sandbox or live account.

## Exact-head CI and independent security review

Pending publication of the current candidate. Exact-head GitHub Verify, two independent reviews against the published head, and any review fixes must be recorded here before merge. Earlier PR #131 checks validate its merged historical implementation only; they are not evidence for this candidate.

The repository security record already tracks all ten OWASP Web Top 10:2025 and all ten OWASP GenAI Top 10:2025 categories. The independent pass required for this tier and billing change is pending. Static and local tests do not prove external runtime configuration, Stripe account state, production D1 migration, or secure Worker secret installation.

## Production and Stripe gates

- Stripe live business onboarding, live Product/Price IDs, the exact subscription webhook, portal configuration, tax/refund/support terms, and secure Worker inputs are not verified in this workspace. Sandbox IDs must not be used in live mode.
- `LIVE_BILLING_ACCEPTED` remains false and `STRIPE_BILLING_MODE` remains disabled. Required secret names and exact webhook contract are in the [readiness plan](stripe-billing-readiness-plan.md); secret values must be entered through the approved secure Cloudflare input and never sent in chat.
- Additive migration `0046_ai_run_reservations.sql` has passed local isolated-schema acceptance but has not been applied to production D1.
- No deployment or production smoke test has occurred. The approved release is normal merge after exact-head CI, then the existing `NodeHub production (manual)` Workers Builds publisher for the exact merged SHA, followed only by GET-only `cf:smoke` at `https://manage.unetworknodes.io`. `cf:accept` is local-only; `staging.unetworknodes.io` remains blocked.
- Keep the pricing landing copy in its current planned state until live prices, webhook reconciliation, portal, migration, and live billing acceptance are verified.

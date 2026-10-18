# Stripe billing readiness plan

## Current state

Baseline: `origin/main` (`0551a05`). The Account/Billing implementation was added at `db6ad0e`; follow-up security fixes and evidence are tracked on draft PR #131.

- Before the implementation, NodeHub had account/organization provisioning, plan entitlements, a bounded raw-body webhook route, signature verification, and a durable billing-event ledger. It did not have a standalone Account or Billing destination, invoice history, Stripe Checkout, or a customer portal action. The account/plan summary was duplicated in Settings and Security.
- The dashboard now has distinct **Account** and **Billing** destinations. Account presents the signed-in owner, plan, subscription status, usage, and account identifiers. Billing presents server-reported subscription and renewal/cancellation state, invoices, Checkout for configured plans, and a hosted Stripe portal action.
- The plan catalog defines capability limits only. It does not approve prices, billing interval, currency, trial duration, tax behavior, cancellation/proration/refund terms, or customer support policy. This implementation does not invent those terms.
- The saved environment contains no verified Stripe account configuration, Price IDs, API keys, or webhook secret. This work does not create Stripe resources or make financial calls.

## Implementation

1. **Implemented.** Add Account and Billing destinations. Move the existing identity, plan, and usage summary into Account. Keep Billing focused on the server-reported subscription, renewal/cancellation state, invoices, and actions.
2. **Implemented.** Add the same-origin authenticated BFF contract for billing status, invoice history, Checkout, and the Stripe customer portal. Derive the tenant only from the verified session. Use Stripe-hosted pages for payment collection, plan changes, payment methods, and cancellation; never accept a customer/account ID or redirect URL from the browser.
3. **Implemented.** Keep product prices as server-side Stripe Price IDs mapped to the existing plan catalog. The client can select only a configured plan. The server rejects pilot, unknown, mismatched, and multi-price subscriptions. Stripe Price configuration, not client input or mutable metadata, determines the entitlement.
4. **Implemented; live activation remains blocked.** Require an explicit Stripe mode and matching secret-key prefix. Test mode is opt-in and must use `sk_test_` plus test-mode webhooks. Live Checkout, portal, and invoice actions remain disabled by the source-controlled gate. Existing live webhooks use read-only Stripe GET reconciliation when configured; that does not enable new purchases or portal changes.
5. **Implemented.** Verify signatures over the exact bounded raw body. Test events reconcile the current Subscription through Stripe's API, bind its Stripe customer and configured Price to one NodeHub account, and commit subscription changes with the event replay row in D1. Legacy live events also reconcile current Stripe state under a durable per-account lock. Under that lock, the D1 directory refreshes its stored subscription snapshot; a delayed event for an older subscription is recorded for replay protection without replacing the currently linked subscription. D1 checks the replay ledger directly so a warm isolate recognizes an event committed by another isolate. These protections require the listed migrations before a D1 deployment can use them.
6. Make browser actions retry-safe. Reuse an idempotency key when a Checkout/portal request has an uncertain outcome, prevent repeated clicks while pending, handle Stripe return/cancel navigation, and refresh the server status after returning. A durable D1 account reservation reuses the same Checkout idempotency key across tabs and permits a new session only after Stripe confirms the earlier session expired. Retrieve the configured customer-portal configuration and verify it is active and test-mode, limited to approved Price IDs and price-only updates, with no proration, payment-method updates, invoice history, plan changes, and end-of-period cancellation enabled before creating a portal session.
7. **Implemented and verified.** Lint, typecheck, build, the full BFF and CI suites, security/contract/client audits, focused D1 ordering and replay tests, and the Account/Billing browser check pass locally. Browser checks cover five assertions and 16 layouts at 375, 768, 1280, and 1440 pixels in both themes. GitHub Verify and the isolated Cloudflare preview also pass on draft PR head `4e1b6b77375eebb4b2b463c8206bc92752b5c493`; keep the PR in draft for owner review.

## Remaining readiness work

- Configure test Products/Prices, a customer portal, and test webhook registration in a verified Stripe test account. Install only test-mode secrets through the approved secure deployment process, then rerun the end-to-end Stripe test-mode flow. No such account settings or credentials were available in this workspace, so local validation did not make Stripe API calls or complete a hosted Checkout transaction.
- Apply the additive billing migrations only after the exact target D1 inventory and release procedure are reviewed. This implementation did not apply a production migration or deploy a Worker.
- Obtain written decisions for sellable plans, amounts, interval, currency, tax/address collection, trials, payment-failure/grace behavior, cancellation timing, proration, refunds/disputes, support and retention terms, and permitted portal features. The source-controlled live gate stays closed until these decisions and production configuration are reviewed.
- Verify the production Stripe account, live webhook registrations, customer/Price mapping, Cloudflare settings, D1 backups and audit alerting through authorized deployment evidence. Production state was not accessible from this environment.

## Activation gates outside this code change

Before any test Stripe credentials are installed, configure a test-mode Stripe account with approved test Products/Prices and an approved test customer-portal configuration, then install only `sk_test_...` and the test endpoint `whsec_...` as staging Worker Secrets. No credentials are present in this workspace, so no Stripe API call is made here.

Before new live purchases, the owner must approve and verify the sellable plans and quotas, recurring interval, currency, trial policy, Stripe Tax/address collection, payment-failure/grace-period behavior, cancellation timing, proration, refund/dispute handling, customer support and retention terms, portal features, and exact production Stripe account/Price IDs. Production secret installation, new webhook registration or any change to an existing endpoint, live gate removal, D1 migration application, and deployment remain separate reviewed actions. This implementation does not perform them. Existing production Stripe configuration was not accessible in this workspace; confirm whether a live webhook is registered and which subscriptions depend on it before changing those existing secrets or endpoint settings.

## Stripe references

- [Create a Checkout Session](https://docs.stripe.com/api/checkout/sessions/create)
- [Checkout Session expiration limits](https://docs.stripe.com/api/checkout/sessions/create#checkout_session_create-expires_at)
- [Customer portal](https://docs.stripe.com/customer-management)
- [Configure portal features](https://docs.stripe.com/customer-management/configure-portal)
- [Stripe subscription prorations](https://docs.stripe.com/billing/subscriptions/prorations)
- [Retrieve a portal configuration](https://docs.stripe.com/api/customer_portal/configurations/retrieve)
- [Webhooks: event ordering and best practices](https://docs.stripe.com/webhooks)
- [Idempotent requests](https://docs.stripe.com/api/idempotent_requests)
- [Cloudflare D1 `batch()`](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch)

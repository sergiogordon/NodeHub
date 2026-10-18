# Stripe billing readiness plan

## Current state on `origin/main` (`0551a05`)

- NodeHub has account/organization provisioning, plan entitlements, a bounded raw-body webhook route, Stripe signature verification, and a durable billing-event ledger. The webhook is enabled only when configured; the Cloudflare request boundary awaits the D1 flush before responding.
- There is an **Account & plan** summary inside Settings and Security, but no standalone Account or Billing destination, invoice history, Stripe Checkout, or customer portal action.
- The plan catalog defines capability limits only. It does not approve any prices, billing interval, currency, trial duration, tax behavior, cancellation/proration/refund terms, or customer support policy. This implementation must not create those terms.
- The saved environment contains no Stripe key or webhook secret. This work does not create Stripe resources, contact Stripe APIs, or enable charges.

## Implementation

1. Add Account and Billing destinations. Move the existing identity, plan, and usage summary into Account. Keep Billing focused on the server-reported subscription, renewal/cancellation state, invoices, and actions.
2. Add a same-origin, authenticated BFF contract for billing status, invoice history, Checkout, and the Stripe customer portal. Derive the tenant only from the verified session. Use Stripe-hosted pages for payment collection, plan changes, payment methods, and cancellation; never accept a customer/account ID or redirect URL from the browser.
3. Keep product prices as server-side Stripe Price IDs mapped to the existing plan catalog. The client can select only a configured plan. The server rejects pilot, unknown, mismatched, and multi-price subscriptions. Stripe Price configuration, not client input or mutable metadata, determines the entitlement.
4. Require an explicit Stripe mode and matching secret-key prefix. Test mode is opt-in and must use `sk_test_` plus test-mode webhooks. Live Checkout, portal, and invoice actions remain disabled by a source-controlled gate until NodeHub's commercial terms and production Stripe account have been explicitly reviewed. Keep the existing signed live webhook compatibility path available outside test mode so configured subscriptions do not stop updating during this code change.
5. Keep webhook signature verification over the exact bounded raw body. Test events reconcile the current Subscription through Stripe's API, bind its Stripe customer to one NodeHub account, and commit subscription changes with the event replay row in one D1 batch. Detect a signed event replay before reconciliation, including events recorded by the previous digest format. A legacy signed live event continues through the existing metadata-based path only when test mode is not selected; it cannot open any new live purchase flow.
6. Make browser actions retry-safe. Reuse an idempotency key when a Checkout/portal request has an uncertain outcome, prevent repeated clicks while pending, handle Stripe return/cancel navigation, and refresh the server status after returning. A durable D1 account reservation reuses the same Checkout idempotency key across tabs and permits a new session only after Stripe confirms the earlier session expired. Retrieve the configured customer-portal configuration and verify it is active and test-mode, limited to approved Price IDs and price-only updates, with no proration, payment-method updates, invoice history, plan changes, and end-of-period cancellation enabled before creating a portal session.
7. Add focused boundary, route, D1, UI-render, and browser tests. Run the repository verification and the Account/Billing browser check at 375, 768, 1280, and 1440 pixels; review the diff and exact-head hosted checks before opening a draft PR.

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

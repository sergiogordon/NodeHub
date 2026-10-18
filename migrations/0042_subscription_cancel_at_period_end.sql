-- Persist the Stripe renewal/cancellation choice so the authenticated Billing
-- page can accurately tell an account whether service renews at period end.
ALTER TABLE subscriptions ADD COLUMN cancel_at_period_end INTEGER NOT NULL DEFAULT 0 CHECK (cancel_at_period_end IN (0, 1));

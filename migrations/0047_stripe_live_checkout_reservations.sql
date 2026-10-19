-- Store live Checkout Session IDs separately from the test-only column whose
-- immutable 0043 CHECK constraint must continue to accept only cs_test_* IDs.
-- Existing rows remain untouched; rollback disables live Checkout and leaves
-- the new nullable column inert.
-- Apply with `npx wrangler d1 migrations apply <database> --local|--remote`.

ALTER TABLE stripe_checkout_reservations
  ADD COLUMN stripe_live_session_id TEXT
  CHECK (stripe_live_session_id IS NULL OR stripe_live_session_id GLOB 'cs_live_*');

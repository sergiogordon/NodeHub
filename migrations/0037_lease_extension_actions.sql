-- Durable one-use preview claims for the provider's direct lease extension.
-- Hashes keep wallet, Unetwork subject, license ID, and current lease end out
-- of the coordination index; preview details and readback are encrypted by the
-- D1 adapter and bound to the confirmation hash.
CREATE TABLE IF NOT EXISTS lease_extension_actions (
  confirmation_hash TEXT PRIMARY KEY,
  owner_hash TEXT NOT NULL,
  license_hash TEXT NOT NULL,
  baseline_hash TEXT NOT NULL,
  status TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  lease_end_at_ms INTEGER NOT NULL,
  attempt_nonce TEXT,
  selection_ciphertext TEXT NOT NULL,
  before_ciphertext TEXT NOT NULL,
  proposed_ciphertext TEXT NOT NULL,
  result_ciphertext TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CONSTRAINT lease_extension_confirmation_hash_shape CHECK (length(confirmation_hash) = 64),
  CONSTRAINT lease_extension_owner_hash_shape CHECK (length(owner_hash) = 64),
  CONSTRAINT lease_extension_license_hash_shape CHECK (length(license_hash) = 64),
  CONSTRAINT lease_extension_baseline_hash_shape CHECK (length(baseline_hash) = 64),
  CONSTRAINT lease_extension_status_domain CHECK (status IN ('preview', 'preflight', 'submitting', 'verified', 'unconfirmed', 'rejected')),
  CONSTRAINT lease_extension_attempt_nonce_shape CHECK (
    attempt_nonce IS NULL OR (length(attempt_nonce) = 32 AND attempt_nonce NOT GLOB '*[^0-9a-f]*')
  ),
  CONSTRAINT lease_extension_attempt_nonce_required CHECK (
    status NOT IN ('preflight', 'submitting') OR attempt_nonce IS NOT NULL
  ),
  CONSTRAINT lease_extension_expiry_positive CHECK (expires_at > 0),
  CONSTRAINT lease_extension_lease_end_positive CHECK (lease_end_at_ms > 0),
  CONSTRAINT lease_extension_updated_after_create CHECK (updated_at >= created_at)
);

-- Only one confirmation may target a given owner/license/lease-end baseline.
-- An expired preview/preflight or a pre-write rejection can be replaced. A
-- submitting or unconfirmed attempt remains locked, so a lost provider reply
-- can never cause the same lease extension to be submitted again.
CREATE UNIQUE INDEX IF NOT EXISTS lease_extension_actions_baseline
  ON lease_extension_actions (owner_hash, license_hash, baseline_hash);

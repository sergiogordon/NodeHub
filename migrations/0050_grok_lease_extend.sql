-- Audit and idempotency for signed Grok lease extensions.
-- One row per tenant idempotency key. A submitting or finished row is never
-- replaced, so a retried signature cannot submit lease_extension_extend twice.
-- The table stores the license id and the old and new expiry. It does not
-- store provider tokens, wallet addresses, or HMAC secrets.
CREATE TABLE IF NOT EXISTS grok_lease_extend_requests (
  idempotency_hash TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  license_id TEXT NOT NULL,
  license_hash TEXT NOT NULL,
  duration_months INTEGER NOT NULL,
  status TEXT NOT NULL,
  previous_lease_end_at TEXT NOT NULL,
  next_lease_end_at TEXT,
  cost_reported INTEGER NOT NULL,
  cost_micros TEXT NOT NULL,
  actor TEXT NOT NULL,
  result_state TEXT,
  error_code TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CONSTRAINT grok_lease_extend_hash_shape CHECK (length(idempotency_hash) = 64 AND idempotency_hash NOT GLOB '*[^0-9a-f]*'),
  CONSTRAINT grok_lease_extend_license_hash_shape CHECK (length(license_hash) = 64 AND license_hash NOT GLOB '*[^0-9a-f]*'),
  CONSTRAINT grok_lease_extend_tenant_shape CHECK (length(tenant_id) BETWEEN 37 AND 69),
  CONSTRAINT grok_lease_extend_status CHECK (status IN ('reserved', 'submitting', 'verified', 'unconfirmed', 'rejected')),
  CONSTRAINT grok_lease_extend_actor CHECK (actor = 'grok-bot'),
  CONSTRAINT grok_lease_extend_duration CHECK (duration_months BETWEEN 1 AND 12),
  CONSTRAINT grok_lease_extend_cost_flag CHECK (cost_reported IN (0, 1)),
  CONSTRAINT grok_lease_extend_times CHECK (updated_at >= created_at AND created_at > 0)
) STRICT;

CREATE INDEX IF NOT EXISTS grok_lease_extend_license
  ON grok_lease_extend_requests (tenant_id, license_id, updated_at);

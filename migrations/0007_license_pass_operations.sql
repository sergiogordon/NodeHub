-- NodeHub License Pass operations and configured lease terms.
--
-- 0006 owns the atomic pool reservation and the encrypted provider code. This
-- migration adds the operational facts PR #14 needs without rewriting an
-- already-applied migration: configured terms live with the dispenser, while a
-- sidecar allocation row records local lifecycle state and safe provider
-- metadata. No plaintext lease code is added here.

ALTER TABLE license_pass_configs ADD COLUMN share_percentage INTEGER NOT NULL DEFAULT 50 CHECK (share_percentage BETWEEN 0 AND 100);
ALTER TABLE license_pass_configs ADD COLUMN duration_months INTEGER NOT NULL DEFAULT 2 CHECK (duration_months BETWEEN 1 AND 12);
ALTER TABLE license_pass_configs ADD COLUMN min_uptime_percentage INTEGER NOT NULL DEFAULT 30 CHECK (min_uptime_percentage BETWEEN 0 AND 100);
ALTER TABLE license_pass_configs ADD COLUMN marketplace_on INTEGER NOT NULL DEFAULT 0 CHECK (marketplace_on IN (0, 1));

-- `state = 'available'` means "configured in this pool". Eligibility is a
-- separate provider projection (`lease_state = 'not_leased'`) and can change
-- after configuration, so keep a covering partial index for the actual claim
-- predicate instead of treating every configured row as allocatable.
CREATE INDEX IF NOT EXISTS license_pass_pool_allocatable
  ON license_pass_pool (tenant_id, added_at, entry_id)
  WHERE state = 'available' AND lease_state = 'not_leased';

CREATE TABLE IF NOT EXISTS license_pass_allocations (
  tenant_id                 TEXT NOT NULL,
  reservation_id            TEXT NOT NULL,
  state                     TEXT NOT NULL,
  reason                    TEXT,
  lease_start_at            TEXT,
  lease_end_at              TEXT,
  share_percentage          INTEGER,
  min_uptime_percentage     INTEGER,
  created_at                TEXT NOT NULL,
  updated_at                TEXT NOT NULL,
  reconciled_at             TEXT,
  PRIMARY KEY (tenant_id, reservation_id),
  CONSTRAINT license_pass_allocations_reservation_unique UNIQUE (reservation_id),
  FOREIGN KEY (tenant_id, reservation_id)
    REFERENCES license_pass_reservations (tenant_id, reservation_id)
    ON DELETE CASCADE,
  CONSTRAINT license_pass_allocations_state_domain CHECK (state IN ('reserved', 'issued', 'failed_safe', 'ambiguous', 'released')),
  CONSTRAINT license_pass_allocations_reason_shape CHECK (reason IS NULL OR length(reason) BETWEEN 1 AND 80),
  CONSTRAINT license_pass_allocations_reason_pair CHECK ((state = 'reserved') = (reason IS NULL)),
  CONSTRAINT license_pass_allocations_share_domain CHECK (share_percentage IS NULL OR share_percentage BETWEEN 0 AND 100),
  CONSTRAINT license_pass_allocations_uptime_domain CHECK (min_uptime_percentage IS NULL OR min_uptime_percentage BETWEEN 0 AND 100),
  CONSTRAINT license_pass_allocations_start_shape CHECK (lease_start_at IS NULL OR lease_start_at LIKE '____-__-__T__:__:__.___Z'),
  CONSTRAINT license_pass_allocations_end_shape CHECK (lease_end_at IS NULL OR lease_end_at LIKE '____-__-__T__:__:__.___Z'),
  CONSTRAINT license_pass_allocations_created_shape CHECK (created_at LIKE '____-__-__T__:__:__.___Z'),
  CONSTRAINT license_pass_allocations_updated_shape CHECK (updated_at LIKE '____-__-__T__:__:__.___Z'),
  CONSTRAINT license_pass_allocations_reconciled_shape CHECK (reconciled_at IS NULL OR reconciled_at LIKE '____-__-__T__:__:__.___Z')
) STRICT;

CREATE INDEX IF NOT EXISTS license_pass_allocations_activity
  ON license_pass_allocations (tenant_id, created_at DESC, reservation_id DESC);

CREATE INDEX IF NOT EXISTS license_pass_allocations_recovery
  ON license_pass_allocations (tenant_id, state, updated_at DESC);

-- The public pass read is keyed by reservation id alone. Make that capability
-- globally unique rather than relying on the random-id minting convention.
CREATE UNIQUE INDEX IF NOT EXISTS license_pass_reservations_id
  ON license_pass_reservations (reservation_id);

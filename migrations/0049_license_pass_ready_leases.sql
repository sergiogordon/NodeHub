-- Pre-issued lease codes for one published License Pass.
--
-- licenses_create_license_lease accepts durationMonths, licenseId,
-- minUptimePercentage, and sharePercentage. It has no start timestamp, so the
-- provider starts the lease term at create time. A code that waits in this
-- table keeps that original end; the visitor receives the time that remains.
--
-- ready_lease_limit is the per-pass ceiling (0 disables pre-issue, 1000 is the
-- default). It is not a second license inventory: each ready row is one pool
-- license that already has a confirmed lease code.

ALTER TABLE license_pass_definitions ADD COLUMN ready_lease_limit INTEGER NOT NULL DEFAULT 1000 CHECK (ready_lease_limit BETWEEN 0 AND 1000);

CREATE TABLE license_pass_ready_leases (
  tenant_id TEXT NOT NULL,
  widget_id TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  license_id TEXT NOT NULL,
  lease_code TEXT NOT NULL,
  lease_start_at TEXT NOT NULL,
  lease_end_at TEXT NOT NULL,
  share_percentage INTEGER NOT NULL,
  min_uptime_percentage INTEGER NOT NULL,
  duration_months INTEGER NOT NULL,
  marketplace_on INTEGER NOT NULL CHECK (marketplace_on IN (0, 1)),
  state TEXT NOT NULL CHECK (state IN ('ready', 'claimed', 'expired')),
  verified_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  reservation_id TEXT,
  PRIMARY KEY (tenant_id, entry_id),
  CHECK (length(widget_id) BETWEEN 8 AND 64),
  CHECK (length(entry_id) BETWEEN 8 AND 64),
  CHECK (length(license_id) BETWEEN 1 AND 128),
  CHECK (length(lease_code) BETWEEN 1 AND 512),
  CHECK (share_percentage BETWEEN 0 AND 100),
  CHECK (min_uptime_percentage BETWEEN 0 AND 100),
  CHECK (duration_months BETWEEN 1 AND 12),
  CHECK (lease_start_at LIKE '____-__-__T__:__:__.___Z'),
  CHECK (lease_end_at LIKE '____-__-__T__:__:__.___Z'),
  CHECK (verified_at LIKE '____-__-__T__:__:__.___Z'),
  CHECK (created_at LIKE '____-__-__T__:__:__.___Z'),
  CHECK (updated_at LIKE '____-__-__T__:__:__.___Z'),
  CHECK (reservation_id IS NULL OR length(reservation_id) BETWEEN 8 AND 64),
  CHECK ((state = 'claimed') = (reservation_id IS NOT NULL))
) STRICT;

CREATE UNIQUE INDEX license_pass_ready_leases_open
  ON license_pass_ready_leases (tenant_id, license_id)
  WHERE state = 'ready';

CREATE INDEX license_pass_ready_leases_claim
  ON license_pass_ready_leases (tenant_id, widget_id, state, created_at, entry_id);

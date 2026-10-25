-- Skip licenses that recently failed ready-pool or live create with a provider
-- client error, and record observed lease end times on wallet inventory facts
-- so candidate selection prefers licenses with no unexpired lease on record.

CREATE TABLE license_pass_ready_create_cooldown (
  tenant_id TEXT NOT NULL,
  license_id TEXT NOT NULL,
  cooldown_until TEXT NOT NULL,
  reason_code TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, license_id),
  CHECK (length(license_id) BETWEEN 1 AND 128),
  CHECK (cooldown_until LIKE '____-__-__T__:__:__.___Z'),
  CHECK (updated_at LIKE '____-__-__T__:__:__.___Z'),
  CHECK (length(reason_code) BETWEEN 1 AND 80)
) STRICT;

CREATE INDEX license_pass_ready_create_cooldown_active
  ON license_pass_ready_create_cooldown (tenant_id, cooldown_until);

ALTER TABLE license_pass_wallet_pool_facts
  ADD COLUMN observed_lease_end_at TEXT
  CHECK (observed_lease_end_at IS NULL OR observed_lease_end_at LIKE '____-__-__T__:__:__.___Z');

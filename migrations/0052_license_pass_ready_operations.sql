-- Reserve provider work before dispatch. Uncertain creates remain fenced until
-- an owned readback settles the original operation; timeout never frees them.
ALTER TABLE license_pass_wallet_pool_facts ADD COLUMN observed_lease_checked_at TEXT
  CHECK (observed_lease_checked_at IS NULL OR observed_lease_checked_at LIKE '____-__-__T__:__:__.___Z');

CREATE TABLE license_pass_ready_operations (
  operation_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  widget_id TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  license_id TEXT NOT NULL,
  config_revision INTEGER NOT NULL CHECK (config_revision > 0),
  selected_group_id TEXT,
  terms_json TEXT NOT NULL CHECK (json_valid(terms_json)),
  state TEXT NOT NULL CHECK (state IN ('reserved', 'creating', 'uncertain', 'ready', 'failed_safe', 'rejected')),
  reason_code TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (length(operation_id) BETWEEN 8 AND 64),
  CHECK (created_at LIKE '____-__-__T__:__:__.___Z'),
  CHECK (expires_at LIKE '____-__-__T__:__:__.___Z'),
  CHECK (updated_at LIKE '____-__-__T__:__:__.___Z')
) STRICT;

CREATE UNIQUE INDEX license_pass_ready_operations_active
  ON license_pass_ready_operations (tenant_id, license_id)
  WHERE state IN ('reserved', 'creating', 'uncertain');
CREATE INDEX license_pass_ready_operations_budget
  ON license_pass_ready_operations (created_at);
CREATE INDEX license_pass_ready_operations_recovery
  ON license_pass_ready_operations (tenant_id, widget_id, state, updated_at);

-- Anonymous ready-stock admission remains bounded across Worker isolates.
-- Network identifiers are purpose-derived HMACs, never raw addresses.
CREATE TABLE license_pass_ready_admission (
  tenant_id TEXT NOT NULL,
  widget_id TEXT NOT NULL,
  subject_hash TEXT NOT NULL CHECK (length(subject_hash) = 64),
  window_ms INTEGER NOT NULL CHECK (window_ms IN (10000, 60000)),
  window_started_at INTEGER NOT NULL,
  attempt_count INTEGER NOT NULL CHECK (attempt_count > 0),
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, widget_id, subject_hash, window_ms, window_started_at)
) STRICT;
CREATE INDEX license_pass_ready_admission_expiry ON license_pass_ready_admission (expires_at);

-- One durable, coalesced queue/outbox record per dispenser. Generations fence
-- redelivery; stale queued/running leases can be signaled again by the cron.
CREATE TABLE license_pass_ready_jobs (
  job_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  widget_id TEXT NOT NULL,
  generation INTEGER NOT NULL CHECK (generation > 0),
  state TEXT NOT NULL CHECK (state IN ('queued', 'running', 'idle')),
  lease_until INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (tenant_id, widget_id)
) STRICT;

-- Failed point reads advance review scheduling without asserting freshness.
ALTER TABLE license_pass_ready_leases ADD COLUMN review_attempted_at TEXT
  CHECK (review_attempted_at IS NULL OR review_attempted_at LIKE '____-__-__T__:__:__.___Z');
CREATE INDEX license_pass_ready_review_schedule
  ON license_pass_ready_leases (tenant_id, widget_id, state, review_attempted_at, verified_at);

-- A verified external demand cannot mint again by switching dispensers.
CREATE INDEX license_pass_reservations_demand_lookup ON license_pass_reservations (claim_hash);

-- Keep the original immutable authorization revision. Only a limit-only edit
-- may advance this separate settlement fence for an interrupted stock claim.
ALTER TABLE license_pass_reservations ADD COLUMN ready_settlement_revision INTEGER
  CHECK (ready_settlement_revision IS NULL OR (config_revision IS NOT NULL AND scalable_mode=1 AND ready_settlement_revision>=config_revision));

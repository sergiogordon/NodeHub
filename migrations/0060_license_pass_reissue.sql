-- Preserve all existing pool data and indexes while adding the exclusive reissue hold.
CREATE TABLE license_pass_pool_rebuild (
  tenant_id      TEXT NOT NULL,
  entry_id       TEXT NOT NULL,
  license_id     TEXT NOT NULL,
  alias          TEXT,
  lease_state    TEXT NOT NULL,
  state          TEXT NOT NULL,
  reservation_id TEXT,
  reserved_until TEXT,
  added_at       TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  widget_id      TEXT,
  owner_subject_id TEXT,
  owner_wallet_address TEXT,
  selected_group_id TEXT,
  cooldown_until TEXT,
  quarantined_at TEXT,
  quarantine_reason TEXT,
  create_dispatched_at TEXT,
  create_lease_id_hash TEXT,
  create_start_at TEXT,
  create_end_at TEXT,
  reconcile_null_reads INTEGER NOT NULL DEFAULT 0,
  reconcile_first_null_at TEXT,
  reconcile_last_read_at TEXT,
  reconcile_next_at TEXT,
  reissue_id TEXT,
  reissue_phase TEXT CHECK (reissue_phase IS NULL OR reissue_phase IN ('acquired', 'end_dispatched', 'end_confirmed', 'create_dispatched')),
  reissue_lock_until TEXT,
  reissue_old_allocation_id TEXT,
  reissue_create_outcome TEXT CHECK (reissue_create_outcome IS NULL OR reissue_create_outcome IN ('ok', 'unknown', 'refused')),
  reissue_old_code_hash TEXT CHECK (reissue_old_code_hash IS NULL OR (length(reissue_old_code_hash) = 64 AND reissue_old_code_hash NOT GLOB '*[^0-9a-f]*')),
  PRIMARY KEY (tenant_id, entry_id),
  CONSTRAINT license_pass_pool_entry_shape CHECK (length(entry_id) BETWEEN 8 AND 64),
  CONSTRAINT license_pass_pool_license_shape CHECK (length(license_id) BETWEEN 1 AND 128),
  CONSTRAINT license_pass_pool_alias_shape CHECK (alias IS NULL OR length(alias) <= 128),
  CONSTRAINT license_pass_pool_lease_domain CHECK (lease_state IN ('not_leased', 'leased', 'leased_no_device', 'leased_device', 'awaiting_claim', 'unknown')),
  CONSTRAINT license_pass_pool_state_domain CHECK (state IN ('available', 'reserved', 'assigned', 'disabled', 'unavailable_already_leased', 'quarantined_uncertain_create', 'cooldown', 'reissuing')),
  CONSTRAINT license_pass_pool_reissue_hold CHECK (state <> 'reissuing' OR (reissue_id IS NOT NULL AND reissue_phase IS NOT NULL AND reissue_lock_until IS NOT NULL AND reissue_old_allocation_id IS NOT NULL)),
  CONSTRAINT license_pass_pool_reserved_pair CHECK (
    (state = 'reserved' AND reservation_id IS NOT NULL AND reserved_until IS NOT NULL)
    OR (state <> 'reserved' AND reservation_id IS NULL AND reserved_until IS NULL)
  ),
  CONSTRAINT license_pass_pool_reserved_shape CHECK (
    reserved_until IS NULL OR reserved_until LIKE '____-__-__T__:__:__.___Z'
  ),
  CONSTRAINT license_pass_pool_added_shape CHECK (added_at LIKE '____-__-__T__:__:__.___Z'),
  CONSTRAINT license_pass_pool_updated_shape CHECK (updated_at LIKE '____-__-__T__:__:__.___Z')
) STRICT;

INSERT INTO license_pass_pool_rebuild (
  tenant_id, entry_id, license_id, alias, lease_state, state, reservation_id, reserved_until,
  added_at, updated_at, widget_id, owner_subject_id, owner_wallet_address, selected_group_id,
  cooldown_until, quarantined_at, quarantine_reason, create_dispatched_at, create_lease_id_hash,
  create_start_at, create_end_at, reconcile_null_reads, reconcile_first_null_at, reconcile_last_read_at, reconcile_next_at
)
SELECT
  tenant_id, entry_id, license_id, alias, lease_state, state, reservation_id, reserved_until,
  added_at, updated_at, widget_id, owner_subject_id, owner_wallet_address, selected_group_id,
  cooldown_until, quarantined_at, quarantine_reason, create_dispatched_at, create_lease_id_hash,
  create_start_at, create_end_at, reconcile_null_reads, reconcile_first_null_at, reconcile_last_read_at, reconcile_next_at
FROM license_pass_pool;

DROP TABLE license_pass_pool;
ALTER TABLE license_pass_pool_rebuild RENAME TO license_pass_pool;

CREATE UNIQUE INDEX license_pass_pool_license ON license_pass_pool (tenant_id, license_id);
CREATE INDEX license_pass_pool_claimable ON license_pass_pool (tenant_id, state, added_at, entry_id);
CREATE INDEX license_pass_pool_allocatable
  ON license_pass_pool (tenant_id, added_at, entry_id)
  WHERE state = 'available' AND lease_state = 'not_leased';
CREATE INDEX license_pass_pool_by_pass ON license_pass_pool (tenant_id, widget_id, state, added_at, entry_id);
CREATE INDEX license_pass_pool_reconcile_due
  ON license_pass_pool (state, reconcile_next_at, quarantined_at, cooldown_until, entry_id);

CREATE TRIGGER license_pass_pool_owner_pair_insert
BEFORE INSERT ON license_pass_pool
WHEN (NEW.owner_subject_id IS NULL) <> (NEW.owner_wallet_address IS NULL)
BEGIN SELECT RAISE(ABORT, 'LICENSE_PASS_OWNER_BINDING_INVALID'); END;

CREATE TRIGGER license_pass_pool_owner_match_insert
BEFORE INSERT ON license_pass_pool
WHEN NEW.owner_subject_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM license_pass_definitions d
  WHERE d.tenant_id = NEW.tenant_id AND d.widget_id = NEW.widget_id
    AND d.owner_subject_id = NEW.owner_subject_id AND d.owner_wallet_address = NEW.owner_wallet_address
)
BEGIN SELECT RAISE(ABORT, 'LICENSE_PASS_OWNER_BINDING_INVALID'); END;

CREATE TRIGGER license_pass_pool_owner_match_update
BEFORE UPDATE OF owner_subject_id, owner_wallet_address, widget_id ON license_pass_pool
WHEN NEW.owner_subject_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM license_pass_definitions d
  WHERE d.tenant_id = NEW.tenant_id AND d.widget_id = NEW.widget_id
    AND d.owner_subject_id = NEW.owner_subject_id AND d.owner_wallet_address = NEW.owner_wallet_address
)
BEGIN SELECT RAISE(ABORT, 'LICENSE_PASS_OWNER_BINDING_INVALID'); END;

-- Allocation identities are reservation identities in this schema.
ALTER TABLE license_pass_allocations ADD COLUMN reissued_from TEXT;

-- Preserve the scoped operator ledger while widening its terminal result domain.
CREATE TABLE license_pass_operator_revoke_keys_rebuild (
  key_hash TEXT PRIMARY KEY,
  target_hash TEXT NOT NULL,
  tenant_id TEXT,
  reservation_id TEXT,
  created_at TEXT NOT NULL,
  result_status TEXT CHECK (result_status IS NULL OR result_status IN ('dry_run', 'revoked', 'refused', 'reissued')),
  reason_code TEXT,
  result_json TEXT,
  lock_owner TEXT,
  lock_until TEXT,
  CHECK ((tenant_id IS NULL) = (reservation_id IS NULL)),
  CHECK ((lock_owner IS NULL) = (lock_until IS NULL)),
  FOREIGN KEY (tenant_id, reservation_id) REFERENCES license_pass_reservations (tenant_id, reservation_id)
) STRICT;
INSERT INTO license_pass_operator_revoke_keys_rebuild SELECT * FROM license_pass_operator_revoke_keys;
DROP TABLE license_pass_operator_revoke_keys;
ALTER TABLE license_pass_operator_revoke_keys_rebuild RENAME TO license_pass_operator_revoke_keys;

CREATE TABLE license_pass_operator_revoke_audit_rebuild (
  audit_id TEXT PRIMARY KEY,
  actor_label TEXT NOT NULL CHECK (actor_label = 'operator'),
  target_type TEXT NOT NULL CHECK (target_type IN ('license', 'lead', 'unknown')),
  target TEXT,
  reason TEXT,
  dry_run INTEGER NOT NULL CHECK (dry_run IN (0, 1)),
  status TEXT NOT NULL CHECK (status IN ('unknown_retry', 'dry_run', 'revoked', 'refused', 'reissued')),
  reason_code TEXT,
  idempotency_key_hash TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  provider_end_called INTEGER NOT NULL DEFAULT 0 CHECK (provider_end_called IN (0, 1))
) STRICT;
INSERT INTO license_pass_operator_revoke_audit_rebuild SELECT * FROM license_pass_operator_revoke_audit;
DROP TABLE license_pass_operator_revoke_audit;
ALTER TABLE license_pass_operator_revoke_audit_rebuild RENAME TO license_pass_operator_revoke_audit;

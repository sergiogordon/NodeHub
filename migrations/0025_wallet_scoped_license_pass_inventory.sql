-- Wallet-scoped, dynamically refreshed License Pass inventory.
-- Additive only. Existing/cap-one definitions remain non-scalable and
-- non-opted-in until an authenticated owner explicitly selects this mode.
ALTER TABLE license_pass_definitions ADD COLUMN owner_subject_id TEXT;
ALTER TABLE license_pass_definitions ADD COLUMN owner_wallet_address TEXT;
ALTER TABLE license_pass_definitions ADD COLUMN scalable_mode INTEGER NOT NULL DEFAULT 0 CHECK (scalable_mode IN (0,1));
ALTER TABLE license_pass_definitions ADD COLUMN explicit_opt_in INTEGER NOT NULL DEFAULT 0 CHECK (explicit_opt_in IN (0,1));
ALTER TABLE license_pass_definitions ADD COLUMN inventory_limit INTEGER NOT NULL DEFAULT 1000 CHECK (inventory_limit BETWEEN 1 AND 1000);
ALTER TABLE license_pass_definitions ADD COLUMN group_overrides_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(group_overrides_json) AND json_type(group_overrides_json) = 'array');
ALTER TABLE license_pass_definitions ADD COLUMN inventory_revision INTEGER NOT NULL DEFAULT 1 CHECK (inventory_revision > 0);
CREATE TRIGGER license_pass_definitions_owner_pair_insert
BEFORE INSERT ON license_pass_definitions
WHEN (NEW.owner_subject_id IS NULL) <> (NEW.owner_wallet_address IS NULL)
BEGIN SELECT RAISE(ABORT, 'LICENSE_PASS_OWNER_BINDING_INVALID'); END;
CREATE TRIGGER license_pass_definitions_owner_immutable
BEFORE UPDATE OF owner_subject_id, owner_wallet_address ON license_pass_definitions
WHEN OLD.owner_subject_id IS NOT NULL AND (NEW.owner_subject_id IS NOT OLD.owner_subject_id OR NEW.owner_wallet_address IS NOT OLD.owner_wallet_address)
BEGIN SELECT RAISE(ABORT, 'LICENSE_PASS_OWNER_BINDING_IMMUTABLE'); END;

ALTER TABLE license_pass_pool ADD COLUMN owner_subject_id TEXT;
ALTER TABLE license_pass_pool ADD COLUMN owner_wallet_address TEXT;
ALTER TABLE license_pass_pool ADD COLUMN selected_group_id TEXT;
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
CREATE TRIGGER license_pass_definitions_owner_pair_update
BEFORE UPDATE OF owner_subject_id, owner_wallet_address ON license_pass_definitions
WHEN (NEW.owner_subject_id IS NULL) <> (NEW.owner_wallet_address IS NULL)
BEGIN SELECT RAISE(ABORT, 'LICENSE_PASS_OWNER_BINDING_INVALID'); END;

ALTER TABLE license_pass_reservations ADD COLUMN owner_subject_id TEXT;
ALTER TABLE license_pass_reservations ADD COLUMN owner_wallet_address TEXT;
ALTER TABLE license_pass_reservations ADD COLUMN selected_group_id TEXT;
ALTER TABLE license_pass_reservations ADD COLUMN scalable_mode INTEGER NOT NULL DEFAULT 0 CHECK (scalable_mode IN (0,1));
ALTER TABLE license_pass_reservations ADD COLUMN config_revision INTEGER;
ALTER TABLE license_pass_reservations ADD COLUMN inventory_revision INTEGER;
CREATE TRIGGER license_pass_reservation_owner_pair_insert
BEFORE INSERT ON license_pass_reservations
WHEN (NEW.owner_subject_id IS NULL) <> (NEW.owner_wallet_address IS NULL)
BEGIN SELECT RAISE(ABORT, 'LICENSE_PASS_OWNER_BINDING_INVALID'); END;
CREATE TRIGGER license_pass_reservation_scalable_binding_insert
BEFORE INSERT ON license_pass_reservations
WHEN NEW.scalable_mode=1 AND (NEW.owner_subject_id IS NULL OR NEW.owner_wallet_address IS NULL
  OR NEW.config_revision IS NULL OR NEW.config_revision < 1
  OR NEW.inventory_revision IS NULL OR NEW.inventory_revision < 1)
BEGIN SELECT RAISE(ABORT, 'LICENSE_PASS_OWNER_BINDING_INVALID'); END;
CREATE TRIGGER license_pass_reservation_scalable_binding_update
BEFORE UPDATE OF owner_subject_id, owner_wallet_address, scalable_mode, config_revision, inventory_revision ON license_pass_reservations
WHEN OLD.scalable_mode=1 AND (NEW.owner_subject_id IS NOT OLD.owner_subject_id
  OR NEW.owner_wallet_address IS NOT OLD.owner_wallet_address
  OR NEW.scalable_mode IS NOT OLD.scalable_mode
  OR NEW.config_revision IS NOT OLD.config_revision
  OR NEW.inventory_revision IS NOT OLD.inventory_revision)
BEGIN SELECT RAISE(ABORT, 'LICENSE_PASS_OWNER_BINDING_IMMUTABLE'); END;
CREATE TRIGGER license_pass_reservation_owner_match_insert
BEFORE INSERT ON license_pass_reservations
WHEN NEW.owner_subject_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM license_pass_definitions d
  WHERE d.tenant_id = NEW.tenant_id AND d.widget_id = NEW.widget_id
    AND d.owner_subject_id = NEW.owner_subject_id AND d.owner_wallet_address = NEW.owner_wallet_address
)
BEGIN SELECT RAISE(ABORT, 'LICENSE_PASS_OWNER_BINDING_INVALID'); END;

ALTER TABLE license_pass_jobs ADD COLUMN owner_subject_id TEXT;
ALTER TABLE license_pass_jobs ADD COLUMN owner_wallet_address TEXT;
CREATE TRIGGER license_pass_job_owner_match_insert
BEFORE INSERT ON license_pass_jobs
WHEN (NEW.owner_subject_id IS NULL) <> (NEW.owner_wallet_address IS NULL)
  OR (NEW.owner_subject_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM license_pass_reservations r
    WHERE r.tenant_id = NEW.tenant_id AND r.reservation_id = NEW.reservation_id
      AND r.owner_subject_id = NEW.owner_subject_id AND r.owner_wallet_address = NEW.owner_wallet_address
  ))
BEGIN SELECT RAISE(ABORT, 'LICENSE_PASS_OWNER_BINDING_INVALID'); END;

ALTER TABLE license_pass_allocations ADD COLUMN owner_subject_id TEXT;
ALTER TABLE license_pass_allocations ADD COLUMN owner_wallet_address TEXT;
CREATE TRIGGER license_pass_allocation_owner_match_insert
BEFORE INSERT ON license_pass_allocations
WHEN (NEW.owner_subject_id IS NULL) <> (NEW.owner_wallet_address IS NULL)
  OR (NEW.owner_subject_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM license_pass_reservations r
    WHERE r.tenant_id = NEW.tenant_id AND r.reservation_id = NEW.reservation_id
      AND r.owner_subject_id = NEW.owner_subject_id AND r.owner_wallet_address = NEW.owner_wallet_address
  ))
BEGIN SELECT RAISE(ABORT, 'LICENSE_PASS_OWNER_BINDING_INVALID'); END;

CREATE TABLE license_pass_inventory_snapshots (
  tenant_id TEXT NOT NULL,
  widget_id TEXT NOT NULL,
  snapshot_id TEXT NOT NULL,
  owner_subject_id TEXT NOT NULL,
  owner_wallet_address TEXT NOT NULL,
  config_revision INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('syncing','ready')),
  refreshed_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, widget_id),
  FOREIGN KEY (tenant_id, widget_id) REFERENCES license_pass_definitions(tenant_id, widget_id),
  CHECK (length(owner_subject_id) BETWEEN 1 AND 320),
  CHECK (length(owner_wallet_address) = 42 AND owner_wallet_address = lower(owner_wallet_address) AND owner_wallet_address LIKE '0x%'),
  CHECK (config_revision > 0),
  CHECK (refreshed_at LIKE '____-__-__T__:__:__.___Z'),
  CHECK (updated_at LIKE '____-__-__T__:__:__.___Z')
) STRICT;

CREATE TABLE license_pass_wallet_pool_facts (
  tenant_id TEXT NOT NULL,
  widget_id TEXT NOT NULL,
  license_id TEXT NOT NULL,
  owner_subject_id TEXT NOT NULL,
  owner_wallet_address TEXT NOT NULL,
  selected_group_id TEXT,
  terms_json TEXT NOT NULL CHECK (json_valid(terms_json)),
  config_revision INTEGER NOT NULL,
  snapshot_id TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, widget_id, license_id),
  FOREIGN KEY (tenant_id, widget_id) REFERENCES license_pass_definitions(tenant_id, widget_id),
  CHECK (length(owner_wallet_address) = 42 AND owner_wallet_address = lower(owner_wallet_address) AND owner_wallet_address LIKE '0x%'),
  CHECK (config_revision > 0),
  CHECK (updated_at LIKE '____-__-__T__:__:__.___Z')
) STRICT;

CREATE INDEX license_pass_wallet_pool_snapshot
  ON license_pass_wallet_pool_facts(tenant_id, widget_id, snapshot_id, config_revision);

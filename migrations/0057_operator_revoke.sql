-- The lead mapping is populated only from a future CCV admission attestation.
CREATE TABLE license_pass_operator_leads (
  lead_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  reservation_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id, reservation_id) REFERENCES license_pass_reservations (tenant_id, reservation_id)
) STRICT;
CREATE UNIQUE INDEX license_pass_operator_leads_reservation ON license_pass_operator_leads (tenant_id, reservation_id);

CREATE TABLE license_pass_operator_revoke_keys (
  key_hash TEXT PRIMARY KEY,
  target_hash TEXT NOT NULL,
  tenant_id TEXT,
  reservation_id TEXT,
  created_at TEXT NOT NULL,
  result_status TEXT CHECK (result_status IS NULL OR result_status IN ('dry_run', 'revoked', 'refused')),
  reason_code TEXT,
  result_json TEXT,
  lock_owner TEXT,
  lock_until TEXT,
  CHECK ((tenant_id IS NULL) = (reservation_id IS NULL)),
  CHECK ((lock_owner IS NULL) = (lock_until IS NULL)),
  FOREIGN KEY (tenant_id, reservation_id) REFERENCES license_pass_reservations (tenant_id, reservation_id)
) STRICT;

CREATE TABLE license_pass_operator_revoke_audit (
  audit_id TEXT PRIMARY KEY,
  actor_label TEXT NOT NULL CHECK (actor_label = 'operator'),
  target_type TEXT NOT NULL CHECK (target_type IN ('license', 'lead', 'unknown')),
  target TEXT,
  reason TEXT,
  dry_run INTEGER NOT NULL CHECK (dry_run IN (0, 1)),
  status TEXT NOT NULL CHECK (status IN ('unknown_retry', 'dry_run', 'revoked', 'refused')),
  reason_code TEXT,
  idempotency_key_hash TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  provider_end_called INTEGER NOT NULL DEFAULT 0 CHECK (provider_end_called IN (0, 1))
) STRICT;

-- A timed-out end is never repeated; two later null reads can confirm absence.
ALTER TABLE license_pass_revocations ADD COLUMN provider_confirmed_at TEXT;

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
  tenant_id TEXT NOT NULL,
  reservation_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  result_status TEXT CHECK (result_status IS NULL OR result_status IN ('revoked', 'refused')),
  reason_code TEXT,
  FOREIGN KEY (tenant_id, reservation_id) REFERENCES license_pass_reservations (tenant_id, reservation_id)
) STRICT;

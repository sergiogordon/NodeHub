-- Unapplied additive delivery ledger; separate schema/release review required.
CREATE TABLE community_delivery_reservations (
  tenant_id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  activation_id TEXT NOT NULL,
  day_key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(tenant_id, job_id)
) STRICT;
CREATE INDEX community_delivery_daily ON community_delivery_reservations(tenant_id, day_key);
CREATE INDEX community_delivery_activation ON community_delivery_reservations(tenant_id, activation_id);

-- Candidate-driven License Pass lock reads. The pool already has its unique
-- (tenant_id, license_id) index; reservations need the matching leading keys
-- so durable allocation sidecars can be reached without scanning a tenant's
-- full reservation history for every inventory chunk.
CREATE INDEX IF NOT EXISTS license_pass_reservations_license
  ON license_pass_reservations (tenant_id, license_id, reservation_id);

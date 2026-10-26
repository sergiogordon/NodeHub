-- Additive batch evidence only. Apply this file alone after 0052; do not
-- bulk-apply the migration directory (0047 remains a separate billing gate).
ALTER TABLE license_pass_ready_operations ADD COLUMN batch_id TEXT
  CHECK (batch_id IS NULL OR length(batch_id) BETWEEN 8 AND 64);
ALTER TABLE license_pass_ready_operations ADD COLUMN batch_size INTEGER
  CHECK (batch_size IS NULL OR batch_size BETWEEN 1 AND 3);
ALTER TABLE license_pass_ready_operations ADD COLUMN egress_at TEXT
  CHECK (egress_at IS NULL OR egress_at LIKE '____-__-__T__:__:__.___Z');
ALTER TABLE license_pass_ready_operations ADD COLUMN provider_outcome TEXT
  CHECK (provider_outcome IS NULL OR provider_outcome IN ('success','error','missing','unknown'));
ALTER TABLE license_pass_ready_operations ADD COLUMN provider_error_code TEXT
  CHECK (provider_error_code IS NULL OR length(provider_error_code) BETWEEN 1 AND 80);
-- Purpose- and operation-bound HMAC, never a plaintext code or an unkeyed hash.
ALTER TABLE license_pass_ready_operations ADD COLUMN response_code_hmac TEXT
  CHECK (response_code_hmac IS NULL OR (length(response_code_hmac)=64 AND response_code_hmac NOT GLOB '*[^0-9a-f]*'));
CREATE INDEX license_pass_ready_operations_batch
  ON license_pass_ready_operations (tenant_id,batch_id);

-- Additive evidence for the flag-gated revoke readback path. A dispatched
-- end is never repeated; success is persisted separately from dispatch.
ALTER TABLE license_pass_revocations ADD COLUMN provider_succeeded_at TEXT;

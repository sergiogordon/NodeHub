-- TypeSafe/Jev routing and post-draft safety decisions. The value is a
-- bounded, normalized JSON object produced by NodeHub; raw provider payloads
-- and credentials are never persisted.
ALTER TABLE support_drafts ADD COLUMN safety_decision TEXT;


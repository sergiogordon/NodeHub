-- Credentials and consent are encrypted together; no key material in metadata.
CREATE TABLE IF NOT EXISTS support_ai_settings (
  tenant_id TEXT NOT NULL PRIMARY KEY,
  subject_id TEXT NOT NULL,
  revision TEXT NOT NULL,
  payload TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (length(payload) BETWEEN 16 AND 16000)
) STRICT;

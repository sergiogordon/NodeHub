-- Conversation-bound, reviewable support runs. No provider secrets are stored.
CREATE TABLE IF NOT EXISTS support_runs (
  tenant_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  scope_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  license_id TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, run_id),
  UNIQUE (tenant_id, scope_id, idempotency_key),
  CHECK (length(payload) BETWEEN 2 AND 100000)
) STRICT;

CREATE INDEX IF NOT EXISTS support_runs_conversation
  ON support_runs (tenant_id, conversation_id, created_at DESC);

ALTER TABLE message_scan_items ADD COLUMN support_run_id TEXT;

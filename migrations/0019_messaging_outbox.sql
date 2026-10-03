-- Human-confirmed single-thread delivery. A claimed input is never dispatched
-- twice, including after response loss or a Worker restart. No provider token
-- is stored here; message text and target bindings are encrypted together.
CREATE TABLE IF NOT EXISTS messaging_outbox (
  confirmation_hash TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  session_hash TEXT NOT NULL,
  scope_hash TEXT NOT NULL,
  input_hash TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('preview', 'dispatching', 'verified', 'unconfirmed', 'rejected')),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  payload TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS messaging_outbox_account_time ON messaging_outbox(tenant_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS messaging_outbox_once_per_input
  ON messaging_outbox(tenant_id, scope_hash, input_hash)
  WHERE state IN ('dispatching', 'verified', 'unconfirmed');
CREATE UNIQUE INDEX IF NOT EXISTS messaging_outbox_unresolved_thread
  ON messaging_outbox(tenant_id, scope_hash)
  WHERE state IN ('dispatching', 'unconfirmed');

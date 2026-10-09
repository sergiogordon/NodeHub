-- One bounded manual queue per authenticated tenant. Text and IDs are encrypted.
CREATE TABLE message_draft_batches (
  tenant_id TEXT PRIMARY KEY,
  subject_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  payload TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

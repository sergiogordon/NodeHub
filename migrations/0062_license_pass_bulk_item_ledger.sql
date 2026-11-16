-- Per-item fences are permanent: an interrupted attempt requires review, not
-- an automatic retry of a provider mutation whose response may have been lost.
CREATE TABLE license_pass_bulk_item_keys (
  key_hash TEXT PRIMARY KEY,
  target_hash TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'created', 'revoked', 'refused', 'unknown_retry', 'skipped')),
  result_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE license_pass_bulk_item_audit (
  audit_id TEXT PRIMARY KEY,
  key_hash TEXT NOT NULL,
  target_hash TEXT NOT NULL,
  dry_run INTEGER NOT NULL CHECK (dry_run IN (0, 1)),
  status TEXT NOT NULL CHECK (status IN ('pending', 'created', 'revoked', 'refused', 'unknown_retry', 'skipped')),
  started_at TEXT NOT NULL,
  finished_at TEXT
);

-- ULO reply automation (Phase 1): approval queue, dedupe, tenant prefs.

ALTER TABLE automation_preferences ADD COLUMN ulo_reply_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE automation_preferences ADD COLUMN ulo_reply_paused INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS ulo_reply_cursor (
  tenant_id       TEXT PRIMARY KEY REFERENCES accounts (id) ON DELETE CASCADE,
  message_cursor  TEXT,
  updated_at      TEXT NOT NULL,
  CONSTRAINT ulo_reply_cursor_updated CHECK (updated_at LIKE '____-__-__T__:__:__.___Z')
) STRICT;

CREATE TABLE IF NOT EXISTS ulo_reply_seen (
  tenant_id           TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  conversation_id     TEXT NOT NULL,
  inbound_message_id  TEXT NOT NULL,
  created_at          TEXT NOT NULL,
  PRIMARY KEY (tenant_id, conversation_id, inbound_message_id),
  CONSTRAINT ulo_reply_seen_ids CHECK (
    length(conversation_id) BETWEEN 1 AND 128
    AND length(inbound_message_id) BETWEEN 1 AND 128
  ),
  CONSTRAINT ulo_reply_seen_created CHECK (created_at LIKE '____-__-__T__:__:__.___Z')
) STRICT;

CREATE TABLE IF NOT EXISTS ulo_reply_queue (
  tenant_id            TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  queue_id             TEXT NOT NULL,
  conversation_id      TEXT NOT NULL,
  license_id           TEXT NOT NULL,
  lease_id             TEXT NOT NULL,
  page                 INTEGER NOT NULL,
  inbound_message_id   TEXT NOT NULL,
  inbound_preview      TEXT,
  draft_body           TEXT,
  draft_summary        TEXT,
  state                TEXT NOT NULL,
  preview_confirmation_id TEXT,
  sent_message_id      TEXT,
  reject_reason        TEXT,
  created_at           TEXT NOT NULL,
  updated_at           TEXT NOT NULL,
  PRIMARY KEY (tenant_id, queue_id),
  UNIQUE (tenant_id, conversation_id, inbound_message_id),
  CONSTRAINT ulo_reply_queue_state CHECK (state IN ('pending', 'rejected', 'sending', 'sent', 'failed', 'skipped')),
  CONSTRAINT ulo_reply_queue_page CHECK (page >= 1 AND page <= 5001),
  CONSTRAINT ulo_reply_queue_timestamps CHECK (
    created_at LIKE '____-__-__T__:__:__.___Z'
    AND updated_at LIKE '____-__-__T__:__:__.___Z'
  )
) STRICT;

CREATE INDEX IF NOT EXISTS ulo_reply_queue_pending
  ON ulo_reply_queue (tenant_id, state, updated_at DESC);

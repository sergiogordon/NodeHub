-- Grok Bot mass broadcast drafts (approval before send). Serg's tenant only via env gate.

ALTER TABLE automation_preferences ADD COLUMN grok_broadcast_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE automation_preferences ADD COLUMN grok_broadcast_paused INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS grok_broadcast_drafts (
  tenant_id       TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  draft_id        TEXT NOT NULL,
  audience        TEXT NOT NULL,
  body            TEXT NOT NULL,
  body_hash       TEXT NOT NULL,
  recipient_count INTEGER NOT NULL,
  sent_count      INTEGER NOT NULL DEFAULT 0,
  failed_count    INTEGER NOT NULL DEFAULT 0,
  pending_count   INTEGER NOT NULL,
  state           TEXT NOT NULL,
  lint_issues     TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  PRIMARY KEY (tenant_id, draft_id),
  CONSTRAINT grok_broadcast_drafts_state CHECK (state IN ('pending', 'sending', 'completed', 'failed', 'cancelled')),
  CONSTRAINT grok_broadcast_drafts_audience CHECK (length(audience) BETWEEN 1 AND 80),
  CONSTRAINT grok_broadcast_drafts_body CHECK (length(body) BETWEEN 1 AND 5000),
  CONSTRAINT grok_broadcast_drafts_counts CHECK (
    recipient_count >= 0 AND sent_count >= 0 AND failed_count >= 0 AND pending_count >= 0
    AND sent_count + failed_count + pending_count = recipient_count
  ),
  CONSTRAINT grok_broadcast_drafts_timestamps CHECK (
    created_at LIKE '____-__-__T__:__:__.___Z'
    AND updated_at LIKE '____-__-__T__:__:__.___Z'
  )
) STRICT;

CREATE UNIQUE INDEX IF NOT EXISTS grok_broadcast_drafts_active_body
  ON grok_broadcast_drafts (tenant_id, audience, body_hash)
  WHERE state IN ('pending', 'sending');

CREATE TABLE IF NOT EXISTS grok_broadcast_recipients (
  tenant_id    TEXT NOT NULL,
  draft_id     TEXT NOT NULL,
  license_id   TEXT NOT NULL,
  state        TEXT NOT NULL,
  message_id   TEXT,
  error_code   TEXT,
  updated_at   TEXT NOT NULL,
  PRIMARY KEY (tenant_id, draft_id, license_id),
  FOREIGN KEY (tenant_id, draft_id) REFERENCES grok_broadcast_drafts (tenant_id, draft_id) ON DELETE CASCADE,
  CONSTRAINT grok_broadcast_recipients_state CHECK (state IN ('pending', 'sent', 'failed')),
  CONSTRAINT grok_broadcast_recipients_updated CHECK (updated_at LIKE '____-__-__T__:__:__.___Z')
) STRICT;

CREATE INDEX IF NOT EXISTS grok_broadcast_recipients_pending
  ON grok_broadcast_recipients (tenant_id, draft_id, state);

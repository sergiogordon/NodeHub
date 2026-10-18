-- Durable recipient claims and confirmation ids allow an interrupted send to
-- resume the same provider confirmation for readback instead of sending again.
-- Apply after 0040, while broadcasts stay paused, and before code that writes
-- confirmation_id or the sending/unconfirmed states.
--
-- Existing pending, sent, and failed rows keep that state, message_id,
-- error_code, and updated_at. confirmation_id is null until a later send
-- stores one. Repeating this file against an empty rebuilt table is a no-op.
-- Repeating it after any recipient row exists aborts before the rebuild, so
-- stored confirmation ids are not cleared.

PRAGMA defer_foreign_keys = true;

DROP TABLE IF EXISTS grok_recovery_guard;
CREATE TEMP TABLE grok_recovery_guard (id INTEGER PRIMARY KEY);
INSERT INTO grok_recovery_guard (id)
SELECT 1
WHERE EXISTS (
  SELECT 1 FROM pragma_table_info('grok_broadcast_recipients') WHERE name = 'confirmation_id'
) AND EXISTS (SELECT 1 FROM grok_broadcast_recipients);

CREATE TEMP TRIGGER IF NOT EXISTS grok_recovery_refuse
BEFORE DELETE ON grok_recovery_guard
WHEN EXISTS (SELECT 1 FROM grok_recovery_guard)
BEGIN
  SELECT RAISE(ABORT, 'grok broadcast recovery already holds recipient rows');
END;
DELETE FROM grok_recovery_guard;

DROP TABLE IF EXISTS grok_broadcast_recipients_next;

CREATE TABLE grok_broadcast_recipients_next (
  tenant_id        TEXT NOT NULL,
  draft_id         TEXT NOT NULL,
  license_id       TEXT NOT NULL,
  state            TEXT NOT NULL,
  confirmation_id  TEXT,
  message_id       TEXT,
  error_code       TEXT,
  updated_at       TEXT NOT NULL,
  PRIMARY KEY (tenant_id, draft_id, license_id),
  FOREIGN KEY (tenant_id, draft_id) REFERENCES grok_broadcast_drafts (tenant_id, draft_id) ON DELETE CASCADE,
  CONSTRAINT grok_broadcast_recipients_state CHECK (state IN ('pending', 'sending', 'unconfirmed', 'sent', 'failed')),
  CONSTRAINT grok_broadcast_recipients_confirmation CHECK (
    confirmation_id IS NULL
    OR (length(confirmation_id) = 43 AND confirmation_id NOT GLOB '*[^A-Za-z0-9_-]*')
  ),
  CONSTRAINT grok_broadcast_recipients_unconfirmed CHECK (
    state <> 'unconfirmed' OR confirmation_id IS NOT NULL
    OR error_code IS 'LEGACY_DELIVERY_UNCERTAIN'
  ),
  CONSTRAINT grok_broadcast_recipients_updated CHECK (updated_at LIKE '____-__-__T__:__:__.___Z')
) STRICT;

INSERT INTO grok_broadcast_recipients_next
  (tenant_id, draft_id, license_id, state, confirmation_id, message_id, error_code, updated_at)
SELECT tenant_id, draft_id, license_id, state, NULL, message_id, error_code, updated_at
FROM grok_broadcast_recipients
WHERE NOT EXISTS (
  SELECT 1 FROM pragma_table_info('grok_broadcast_recipients') WHERE name = 'confirmation_id'
);

DROP INDEX IF EXISTS grok_broadcast_recipients_pending;
DROP TABLE grok_broadcast_recipients;
ALTER TABLE grok_broadcast_recipients_next RENAME TO grok_broadcast_recipients;

CREATE INDEX IF NOT EXISTS grok_broadcast_recipients_pending
  ON grok_broadcast_recipients (tenant_id, draft_id, state, updated_at);

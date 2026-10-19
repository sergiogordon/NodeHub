-- Grok broadcast recipients gain the lease and conversation used by
-- messaging_mass_message_send. Existing rows keep state, confirmation_id,
-- message_id, and error_code. lease_id and conversation_id stay null until a
-- later send backfills them from a fresh mass-recipients read.
--
-- An uncertain bulk call is recorded as unconfirmed with
-- MASS_DELIVERY_UNCONFIRMED and is not claimed again. LEGACY_DELIVERY_UNCERTAIN
-- rows stay valid. confirmation_id is copied, not cleared.
--
-- bulk_batches counts accepted mass-send calls so the next chunk can grow.
-- next_bulk_at spaces those calls. Apply with
-- `npx wrangler d1 migrations apply <database> --remote --env production`.

ALTER TABLE grok_broadcast_drafts ADD COLUMN bulk_batches INTEGER NOT NULL DEFAULT 0 CHECK (bulk_batches >= 0);
ALTER TABLE grok_broadcast_drafts ADD COLUMN next_bulk_at TEXT
  CHECK (next_bulk_at IS NULL OR next_bulk_at LIKE '____-__-__T__:__:__.___Z');

DROP TABLE IF EXISTS grok_broadcast_recipients_mass;

CREATE TABLE grok_broadcast_recipients_mass (
  tenant_id        TEXT NOT NULL,
  draft_id         TEXT NOT NULL,
  license_id       TEXT NOT NULL,
  state            TEXT NOT NULL,
  confirmation_id  TEXT,
  message_id       TEXT,
  error_code       TEXT,
  lease_id         TEXT,
  conversation_id  TEXT,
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
    OR error_code IN ('LEGACY_DELIVERY_UNCERTAIN', 'MASS_DELIVERY_UNCONFIRMED')
  ),
  CONSTRAINT grok_broadcast_recipients_updated CHECK (updated_at LIKE '____-__-__T__:__:__.___Z')
) STRICT;

INSERT INTO grok_broadcast_recipients_mass
  (tenant_id, draft_id, license_id, state, confirmation_id, message_id, error_code, lease_id, conversation_id, updated_at)
SELECT tenant_id, draft_id, license_id, state, confirmation_id, message_id, error_code, NULL, NULL, updated_at
FROM grok_broadcast_recipients;

DROP INDEX IF EXISTS grok_broadcast_recipients_pending;
DROP TABLE grok_broadcast_recipients;
ALTER TABLE grok_broadcast_recipients_mass RENAME TO grok_broadcast_recipients;

CREATE INDEX IF NOT EXISTS grok_broadcast_recipients_pending
  ON grok_broadcast_recipients (tenant_id, draft_id, state, updated_at);

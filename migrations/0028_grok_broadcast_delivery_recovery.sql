-- Durable recipient claims and confirmation ids allow an interrupted send to
-- resume the same provider confirmation for readback instead of sending again.
-- Apply after 0027 and before deploying code that uses these columns/states.
-- Legacy pending rows have no recoverable confirmation id: a provider POST
-- may already have committed before an old process stopped. Preserve them as
-- quarantined uncertainty; never make a fresh preview or infer send failure.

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
SELECT tenant_id, draft_id, license_id,
  CASE WHEN state = 'pending' THEN 'unconfirmed' ELSE state END,
  NULL, message_id,
  CASE WHEN state = 'pending' THEN 'LEGACY_DELIVERY_UNCERTAIN' ELSE error_code END,
  updated_at
FROM grok_broadcast_recipients;

DROP INDEX grok_broadcast_recipients_pending;
DROP TABLE grok_broadcast_recipients;
ALTER TABLE grok_broadcast_recipients_next RENAME TO grok_broadcast_recipients;

CREATE INDEX grok_broadcast_recipients_pending
  ON grok_broadcast_recipients (tenant_id, draft_id, state, updated_at);

-- Grok broadcast: resumable audience scans, scaled recipient lists, auto-send continuation.

ALTER TABLE grok_broadcast_drafts ADD COLUMN send_confirmed INTEGER NOT NULL DEFAULT 0;
ALTER TABLE grok_broadcast_drafts ADD COLUMN auto_send INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS grok_broadcast_audience_scans (
  tenant_id            TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  audience             TEXT NOT NULL,
  state                TEXT NOT NULL,
  cursor_license_id    TEXT,
  bound_leased_total   INTEGER NOT NULL DEFAULT 0,
  checked_licenses     INTEGER NOT NULL DEFAULT 0,
  eligible_recipients  INTEGER NOT NULL DEFAULT 0,
  eligible_ulos        INTEGER NOT NULL DEFAULT 0,
  selected_ulo_ids     TEXT NOT NULL DEFAULT '[]',
  updated_at           TEXT NOT NULL,
  PRIMARY KEY (tenant_id, audience),
  CONSTRAINT grok_broadcast_audience_scans_state CHECK (state IN ('in_progress', 'complete')),
  CONSTRAINT grok_broadcast_audience_scans_audience CHECK (length(audience) BETWEEN 1 AND 80),
  CONSTRAINT grok_broadcast_audience_scans_counts CHECK (
    bound_leased_total >= 0 AND checked_licenses >= 0
    AND eligible_recipients >= 0 AND eligible_ulos >= 0
    AND checked_licenses <= bound_leased_total
  ),
  CONSTRAINT grok_broadcast_audience_scans_updated CHECK (updated_at LIKE '____-__-__T__:__:__.___Z')
) STRICT;

CREATE TABLE IF NOT EXISTS grok_broadcast_audience_members (
  tenant_id   TEXT NOT NULL,
  audience    TEXT NOT NULL,
  license_id  TEXT NOT NULL,
  alias       TEXT,
  updated_at  TEXT NOT NULL,
  PRIMARY KEY (tenant_id, audience, license_id),
  FOREIGN KEY (tenant_id, audience) REFERENCES grok_broadcast_audience_scans (tenant_id, audience) ON DELETE CASCADE,
  CONSTRAINT grok_broadcast_audience_members_updated CHECK (updated_at LIKE '____-__-__T__:__:__.___Z')
) STRICT;

CREATE INDEX IF NOT EXISTS grok_broadcast_audience_members_tenant
  ON grok_broadcast_audience_members (tenant_id, audience);

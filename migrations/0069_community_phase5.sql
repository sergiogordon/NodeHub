-- Community Manager Phase 5: 3-Tier Autonomy settings & ULO Directory notes/tags.
-- Additive Turso/SQLite STRICT tables; all autonomy modes default strictly to 'review'.

CREATE TABLE IF NOT EXISTS cm_autonomy_settings (
  tenant_id       TEXT PRIMARY KEY,
  welcomes_mode   TEXT NOT NULL DEFAULT 'review' CHECK (welcomes_mode IN ('review', 'guardrailed', 'autopilot')),
  checkins_mode   TEXT NOT NULL DEFAULT 'review' CHECK (checkins_mode IN ('review', 'guardrailed', 'autopilot')),
  replies_mode    TEXT NOT NULL DEFAULT 'review' CHECK (replies_mode IN ('review', 'guardrailed', 'autopilot')),
  broadcasts_mode TEXT NOT NULL DEFAULT 'review' CHECK (broadcasts_mode IN ('review', 'confirm')),
  daily_auto_cap  INTEGER NOT NULL DEFAULT 25 CHECK (daily_auto_cap >= 0),
  updated_at      INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS cm_ulo_notes (
  tenant_id  TEXT NOT NULL,
  contact_id TEXT NOT NULL,
  note       TEXT NOT NULL DEFAULT '',
  tags_json  TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, contact_id)
) STRICT;

CREATE INDEX IF NOT EXISTS idx_cm_ulo_notes_tenant_updated
  ON cm_ulo_notes (tenant_id, updated_at DESC);

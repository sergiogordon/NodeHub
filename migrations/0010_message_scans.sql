-- NodeHub Cloudflare D1 schema, migration 10: manual support message scans.
--
-- A scan is an operator-started, tenant-scoped request. Rows intentionally
-- contain bounded identities and decision metadata only; message bodies remain
-- in the support-brain context/draft tables and are never copied into scan
-- telemetry. The partial unique index is the account lock for a live run.

CREATE TABLE IF NOT EXISTS message_scan_runs (
  tenant_id          TEXT NOT NULL,
  run_id             TEXT NOT NULL,
  started_by         TEXT NOT NULL,
  started_at         TEXT NOT NULL,
  completed_at       TEXT,
  updated_at         TEXT NOT NULL,
  state              TEXT NOT NULL,
  mode               TEXT NOT NULL,
  coverage_state     TEXT NOT NULL,
  coverage_source    TEXT,
  coverage_reason    TEXT,
  candidate_count    INTEGER NOT NULL DEFAULT 0,
  processed_count    INTEGER NOT NULL DEFAULT 0,
  draft_count        INTEGER NOT NULL DEFAULT 0,
  review_count       INTEGER NOT NULL DEFAULT 0,
  escalation_count   INTEGER NOT NULL DEFAULT 0,
  no_action_count    INTEGER NOT NULL DEFAULT 0,
  failure_count      INTEGER NOT NULL DEFAULT 0,
  skipped_count      INTEGER NOT NULL DEFAULT 0,
  error_code         TEXT,
  PRIMARY KEY (tenant_id, run_id),
  CONSTRAINT message_scan_run_state CHECK (state IN ('running', 'completed', 'partial', 'failed')),
  CONSTRAINT message_scan_run_coverage CHECK (coverage_state IN ('complete', 'partial', 'unavailable')),
  CONSTRAINT message_scan_run_tenant_shape CHECK (length(tenant_id) BETWEEN 1 AND 320),
  CONSTRAINT message_scan_run_id_shape CHECK (length(run_id) BETWEEN 1 AND 320),
  CONSTRAINT message_scan_run_started_by_shape CHECK (length(started_by) BETWEEN 1 AND 320),
  CONSTRAINT message_scan_run_started_shape CHECK (started_at LIKE '____-__-__T__:__:__.___Z'),
  CONSTRAINT message_scan_run_updated_shape CHECK (updated_at LIKE '____-__-__T__:__:__.___Z'),
  CONSTRAINT message_scan_run_completed_shape CHECK (completed_at IS NULL OR completed_at LIKE '____-__-__T__:__:__.___Z')
) STRICT;

CREATE UNIQUE INDEX IF NOT EXISTS message_scan_active_account
  ON message_scan_runs (tenant_id)
  WHERE state = 'running';

CREATE INDEX IF NOT EXISTS message_scan_runs_recent
  ON message_scan_runs (tenant_id, started_at DESC, run_id DESC);

CREATE TABLE IF NOT EXISTS message_scan_items (
  tenant_id            TEXT NOT NULL,
  dedupe_key           TEXT NOT NULL,
  run_id               TEXT NOT NULL,
  provider_message_id  TEXT,
  conversation_id      TEXT,
  license_id           TEXT,
  alias                TEXT,
  unread_count         INTEGER NOT NULL DEFAULT 0,
  latest_activity_at   TEXT,
  state                TEXT NOT NULL,
  summary              TEXT NOT NULL,
  draft                TEXT,
  reason_code          TEXT,
  decision             TEXT,
  source               TEXT,
  candidate            TEXT NOT NULL,
  attempts             INTEGER NOT NULL DEFAULT 1,
  failure_code         TEXT,
  created_at           TEXT NOT NULL,
  updated_at           TEXT NOT NULL,
  PRIMARY KEY (tenant_id, dedupe_key),
  FOREIGN KEY (tenant_id, run_id) REFERENCES message_scan_runs (tenant_id, run_id) ON DELETE CASCADE,
  CONSTRAINT message_scan_item_state CHECK (state IN ('drafts_ready', 'needs_you', 'waiting')),
  CONSTRAINT message_scan_item_tenant_shape CHECK (length(tenant_id) BETWEEN 1 AND 320),
  CONSTRAINT message_scan_item_key_shape CHECK (length(dedupe_key) BETWEEN 1 AND 640),
  CONSTRAINT message_scan_item_summary_shape CHECK (length(summary) BETWEEN 1 AND 1200),
  CONSTRAINT message_scan_item_draft_shape CHECK (draft IS NULL OR length(draft) <= 5000),
  CONSTRAINT message_scan_item_candidate_shape CHECK (length(candidate) BETWEEN 2 AND 4000),
  CONSTRAINT message_scan_item_created_shape CHECK (created_at LIKE '____-__-__T__:__:__.___Z'),
  CONSTRAINT message_scan_item_updated_shape CHECK (updated_at LIKE '____-__-__T__:__:__.___Z')
) STRICT;

CREATE INDEX IF NOT EXISTS message_scan_items_run
  ON message_scan_items (tenant_id, run_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS message_scan_items_provider_message
  ON message_scan_items (tenant_id, provider_message_id);


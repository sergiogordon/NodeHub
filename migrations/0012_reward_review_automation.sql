-- NodeHub Cloudflare D1 schema, migration 12: account opt-in automations and
-- daily reward review cases. Queue payloads carry only work_id references.

CREATE TABLE IF NOT EXISTS automation_preferences (
  tenant_id                  TEXT PRIMARY KEY REFERENCES accounts (id) ON DELETE CASCADE,
  reward_review_enabled      INTEGER NOT NULL DEFAULT 0,
  message_triage_enabled     INTEGER NOT NULL DEFAULT 0,
  uptime_threshold_basis_pts INTEGER NOT NULL DEFAULT 9000,
  reward_threshold_micros    TEXT NOT NULL DEFAULT '10000',
  updated_at                 TEXT NOT NULL,
  CONSTRAINT automation_reward_enabled CHECK (reward_review_enabled IN (0, 1)),
  CONSTRAINT automation_messages_enabled CHECK (message_triage_enabled IN (0, 1)),
  CONSTRAINT automation_uptime_threshold CHECK (uptime_threshold_basis_pts BETWEEN 0 AND 10000),
  CONSTRAINT automation_reward_threshold CHECK (reward_threshold_micros NOT GLOB '*[^0-9]*' AND length(reward_threshold_micros) BETWEEN 1 AND 15),
  CONSTRAINT automation_preferences_updated CHECK (updated_at LIKE '____-__-__T__:__:__.___Z')
) STRICT;

CREATE TABLE IF NOT EXISTS automation_runs (
  tenant_id             TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  run_id                TEXT NOT NULL,
  kind                  TEXT NOT NULL,
  schedule_key          TEXT NOT NULL,
  reporting_date        TEXT,
  uptime_threshold_basis_pts INTEGER,
  reward_threshold_micros TEXT,
  state                 TEXT NOT NULL,
  started_by            TEXT NOT NULL,
  source_run_id         TEXT,
  started_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL,
  finished_at           TEXT,
  total_licenses        INTEGER,
  evaluated_count       INTEGER NOT NULL DEFAULT 0,
  not_evaluated_count   INTEGER NOT NULL DEFAULT 0,
  qualifying_count      INTEGER NOT NULL DEFAULT 0,
  failure_count         INTEGER NOT NULL DEFAULT 0,
  error_code            TEXT,
  PRIMARY KEY (tenant_id, run_id),
  UNIQUE (tenant_id, kind, schedule_key),
  CONSTRAINT automation_run_kind CHECK (kind IN ('reward_review', 'message_triage')),
  CONSTRAINT automation_run_state CHECK (state IN ('queued', 'running', 'completed', 'partial', 'failed', 'paused')),
  CONSTRAINT automation_run_date CHECK (reporting_date IS NULL OR reporting_date LIKE '____-__-__'),
  CONSTRAINT automation_run_reward_basis CHECK ((kind = 'message_triage' AND uptime_threshold_basis_pts IS NULL AND reward_threshold_micros IS NULL) OR (kind = 'reward_review' AND uptime_threshold_basis_pts BETWEEN 0 AND 10000 AND reward_threshold_micros NOT GLOB '*[^0-9]*' AND length(reward_threshold_micros) BETWEEN 1 AND 15)),
  CONSTRAINT automation_run_counts CHECK (evaluated_count >= 0 AND not_evaluated_count >= 0 AND qualifying_count >= 0 AND failure_count >= 0),
  CONSTRAINT automation_run_timestamps CHECK (started_at LIKE '____-__-__T__:__:__.___Z' AND updated_at LIKE '____-__-__T__:__:__.___Z' AND (finished_at IS NULL OR finished_at LIKE '____-__-__T__:__:__.___Z'))
) STRICT;

CREATE INDEX IF NOT EXISTS automation_runs_recent
  ON automation_runs (tenant_id, kind, started_at DESC);

CREATE TABLE IF NOT EXISTS automation_work_items (
  work_id               TEXT PRIMARY KEY,
  tenant_id             TEXT NOT NULL,
  run_id                TEXT NOT NULL,
  kind                  TEXT NOT NULL,
  state                 TEXT NOT NULL DEFAULT 'queued',
  attempts              INTEGER NOT NULL DEFAULT 0,
  claim_token           TEXT,
  claim_expires_at      TEXT,
  available_at          TEXT NOT NULL,
  failure_code          TEXT,
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL,
  UNIQUE (tenant_id, run_id, kind),
  FOREIGN KEY (tenant_id, run_id) REFERENCES automation_runs (tenant_id, run_id) ON DELETE CASCADE,
  CONSTRAINT automation_work_kind CHECK (kind IN ('reward_review', 'message_triage')),
  CONSTRAINT automation_work_state CHECK (state IN ('queued', 'running', 'retry', 'completed', 'partial', 'failed', 'paused')),
  CONSTRAINT automation_work_attempts CHECK (attempts >= 0 AND attempts <= 100),
  CONSTRAINT automation_work_timestamps CHECK (available_at LIKE '____-__-__T__:__:__.___Z' AND created_at LIKE '____-__-__T__:__:__.___Z' AND updated_at LIKE '____-__-__T__:__:__.___Z' AND (claim_expires_at IS NULL OR claim_expires_at LIKE '____-__-__T__:__:__.___Z'))
) STRICT;

CREATE INDEX IF NOT EXISTS automation_work_available
  ON automation_work_items (state, available_at, tenant_id);

CREATE UNIQUE INDEX IF NOT EXISTS automation_one_running_work_per_tenant
  ON automation_work_items (tenant_id) WHERE state = 'running';

CREATE TABLE IF NOT EXISTS reward_review_run_licenses (
  tenant_id       TEXT NOT NULL,
  run_id          TEXT NOT NULL,
  license_id      TEXT NOT NULL,
  alias           TEXT,
  state           TEXT NOT NULL DEFAULT 'pending',
  evaluated_count INTEGER NOT NULL DEFAULT 0,
  not_evaluated_count INTEGER NOT NULL DEFAULT 0,
  qualifying_count INTEGER NOT NULL DEFAULT 0,
  updated_at      TEXT NOT NULL,
  failure_code    TEXT,
  PRIMARY KEY (tenant_id, run_id, license_id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES automation_runs (tenant_id, run_id) ON DELETE CASCADE,
  CONSTRAINT reward_run_license_state CHECK (state IN ('pending', 'completed', 'not_evaluated')),
  CONSTRAINT reward_run_license_counts CHECK (evaluated_count >= 0 AND not_evaluated_count >= 0 AND qualifying_count >= 0),
  CONSTRAINT reward_run_license_id_shape CHECK (length(license_id) BETWEEN 1 AND 320),
  CONSTRAINT reward_run_license_updated CHECK (updated_at LIKE '____-__-__T__:__:__.___Z')
) STRICT;

CREATE INDEX IF NOT EXISTS reward_review_run_licenses_pending
  ON reward_review_run_licenses (tenant_id, run_id, state, license_id);

CREATE TABLE IF NOT EXISTS reward_review_cases (
  tenant_id               TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  case_id                 TEXT NOT NULL,
  license_id              TEXT NOT NULL,
  alias                   TEXT,
  state                   TEXT NOT NULL DEFAULT 'open',
  first_occurrence        TEXT NOT NULL,
  latest_occurrence       TEXT NOT NULL,
  support_status          TEXT NOT NULL DEFAULT 'unreported',
  support_response        TEXT,
  support_response_at     TEXT,
  measured_recovery       TEXT NOT NULL DEFAULT 'not_established',
  recovery_date           TEXT,
  first_marked_sent_at    TEXT,
  last_marked_sent_at     TEXT,
  created_at              TEXT NOT NULL,
  updated_at              TEXT NOT NULL,
  PRIMARY KEY (tenant_id, case_id),
  CONSTRAINT reward_case_state CHECK (state IN ('open', 'resolved', 'dismissed')),
  CONSTRAINT reward_case_support CHECK (support_status IN ('unreported', 'waiting', 'responded')),
  CONSTRAINT reward_case_recovery CHECK (measured_recovery IN ('not_established', 'recovered')),
  CONSTRAINT reward_case_license_shape CHECK (length(license_id) BETWEEN 1 AND 320),
  CONSTRAINT reward_case_dates CHECK (first_occurrence LIKE '____-__-__' AND latest_occurrence LIKE '____-__-__' AND (recovery_date IS NULL OR recovery_date LIKE '____-__-__')),
  CONSTRAINT reward_case_response_shape CHECK (support_response IS NULL OR length(support_response) <= 4000),
  CONSTRAINT reward_case_timestamps CHECK (created_at LIKE '____-__-__T__:__:__.___Z' AND updated_at LIKE '____-__-__T__:__:__.___Z' AND (support_response_at IS NULL OR support_response_at LIKE '____-__-__T__:__:__.___Z') AND (first_marked_sent_at IS NULL OR first_marked_sent_at LIKE '____-__-__T__:__:__.___Z') AND (last_marked_sent_at IS NULL OR last_marked_sent_at LIKE '____-__-__T__:__:__.___Z'))
) STRICT;

CREATE UNIQUE INDEX IF NOT EXISTS reward_review_one_open_case_per_license
  ON reward_review_cases (tenant_id, license_id) WHERE state = 'open';

CREATE INDEX IF NOT EXISTS reward_review_cases_recent
  ON reward_review_cases (tenant_id, state, latest_occurrence DESC);

-- Immutable per-run evidence preserves corrections after a draft was marked
-- sent. A repeat queue delivery for the same run cannot append a duplicate.
CREATE TABLE IF NOT EXISTS reward_review_evidence (
  tenant_id             TEXT NOT NULL,
  evidence_id           TEXT NOT NULL,
  run_id                TEXT NOT NULL,
  case_id               TEXT NOT NULL,
  license_id            TEXT NOT NULL,
  alias                 TEXT,
  reporting_date        TEXT NOT NULL,
  state                 TEXT NOT NULL,
  uptime_threshold_basis_pts INTEGER NOT NULL,
  reward_threshold_micros TEXT NOT NULL,
  uptime                REAL,
  owner_reward_micros   TEXT,
  observed_at           TEXT NOT NULL,
  failure_code          TEXT,
  created_at            TEXT NOT NULL,
  PRIMARY KEY (tenant_id, evidence_id),
  UNIQUE (tenant_id, run_id, license_id, reporting_date),
  FOREIGN KEY (tenant_id, run_id) REFERENCES automation_runs (tenant_id, run_id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, case_id) REFERENCES reward_review_cases (tenant_id, case_id) ON DELETE CASCADE,
  CONSTRAINT reward_evidence_state CHECK (state IN ('qualifies', 'recovered', 'observed', 'not_evaluated')),
  CONSTRAINT reward_evidence_reward_basis CHECK (uptime_threshold_basis_pts BETWEEN 0 AND 10000 AND reward_threshold_micros NOT GLOB '*[^0-9]*' AND length(reward_threshold_micros) BETWEEN 1 AND 15),
  CONSTRAINT reward_evidence_date CHECK (reporting_date LIKE '____-__-__'),
  CONSTRAINT reward_evidence_uptime CHECK (uptime IS NULL OR (uptime >= 0 AND uptime <= 1)),
  CONSTRAINT reward_evidence_micros CHECK (owner_reward_micros IS NULL OR (length(owner_reward_micros) BETWEEN 1 AND 16 AND (owner_reward_micros NOT GLOB '*[^0-9]*' OR (substr(owner_reward_micros, 1, 1) = '-' AND length(owner_reward_micros) > 1 AND substr(owner_reward_micros, 2) NOT GLOB '*[^0-9]*')))),
  CONSTRAINT reward_evidence_timestamps CHECK (observed_at LIKE '____-__-__T__:__:__.___Z' AND created_at LIKE '____-__-__T__:__:__.___Z')
) STRICT;

CREATE INDEX IF NOT EXISTS reward_review_evidence_case_history
  ON reward_review_evidence (tenant_id, case_id, reporting_date, observed_at);

CREATE TABLE IF NOT EXISTS reward_review_drafts (
  tenant_id             TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  draft_id              TEXT NOT NULL,
  reporting_date        TEXT NOT NULL,
  uptime_threshold_basis_pts INTEGER NOT NULL,
  reward_threshold_micros TEXT NOT NULL,
  kind                  TEXT NOT NULL,
  version               INTEGER NOT NULL,
  recipient             TEXT NOT NULL,
  subject               TEXT NOT NULL,
  body                  TEXT NOT NULL,
  case_count            INTEGER NOT NULL,
  evidence_count        INTEGER NOT NULL,
  state                 TEXT NOT NULL DEFAULT 'draft',
  evidence_stale        INTEGER NOT NULL DEFAULT 0,
  marked_sent_at        TEXT,
  marked_sent_by        TEXT,
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL,
  PRIMARY KEY (tenant_id, draft_id),
  UNIQUE (tenant_id, reporting_date, kind, version),
  CONSTRAINT reward_draft_kind CHECK (kind IN ('initial', 'follow_up')),
  CONSTRAINT reward_draft_state CHECK (state IN ('draft', 'marked_sent')),
  CONSTRAINT reward_draft_stale CHECK (evidence_stale IN (0, 1)),
  CONSTRAINT reward_draft_counts CHECK (case_count BETWEEN 1 AND 5000 AND evidence_count BETWEEN 1 AND 20000),
  CONSTRAINT reward_draft_reward_basis CHECK (uptime_threshold_basis_pts BETWEEN 0 AND 10000 AND reward_threshold_micros NOT GLOB '*[^0-9]*' AND length(reward_threshold_micros) BETWEEN 1 AND 15),
  CONSTRAINT reward_draft_copy_limits CHECK (length(recipient) BETWEEN 3 AND 320 AND length(subject) BETWEEN 1 AND 240 AND length(body) BETWEEN 1 AND 8000),
  CONSTRAINT reward_draft_timestamps CHECK (reporting_date LIKE '____-__-__' AND created_at LIKE '____-__-__T__:__:__.___Z' AND updated_at LIKE '____-__-__T__:__:__.___Z' AND (marked_sent_at IS NULL OR marked_sent_at LIKE '____-__-__T__:__:__.___Z'))
) STRICT;

CREATE INDEX IF NOT EXISTS reward_review_drafts_recent
  ON reward_review_drafts (tenant_id, reporting_date DESC, created_at DESC);

-- Draft evidence is row-oriented so a grouped report for thousands of
-- licenses never approaches D1's per-row size limit. These rows are immutable
-- snapshots; editing the draft text or receiving later corrections never
-- rewrites a previously marked-sent report.
CREATE TABLE IF NOT EXISTS reward_review_draft_cases (
  tenant_id   TEXT NOT NULL,
  draft_id    TEXT NOT NULL,
  case_id     TEXT NOT NULL,
  PRIMARY KEY (tenant_id, draft_id, case_id),
  FOREIGN KEY (tenant_id, draft_id) REFERENCES reward_review_drafts (tenant_id, draft_id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, case_id) REFERENCES reward_review_cases (tenant_id, case_id) ON DELETE CASCADE
) STRICT;

CREATE INDEX IF NOT EXISTS reward_review_draft_cases_case
  ON reward_review_draft_cases (tenant_id, case_id);

CREATE TABLE IF NOT EXISTS reward_review_draft_evidence (
  tenant_id             TEXT NOT NULL,
  draft_id              TEXT NOT NULL,
  row_index             INTEGER NOT NULL,
  case_id               TEXT NOT NULL,
  license_id            TEXT NOT NULL,
  alias                 TEXT,
  reporting_date        TEXT NOT NULL,
  state                 TEXT NOT NULL,
  uptime_threshold_basis_pts INTEGER NOT NULL,
  reward_threshold_micros TEXT NOT NULL,
  uptime                REAL,
  owner_reward_micros   TEXT,
  observed_at           TEXT NOT NULL,
  first_occurrence      TEXT NOT NULL,
  latest_occurrence     TEXT NOT NULL,
  PRIMARY KEY (tenant_id, draft_id, row_index),
  FOREIGN KEY (tenant_id, draft_id) REFERENCES reward_review_drafts (tenant_id, draft_id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, case_id) REFERENCES reward_review_cases (tenant_id, case_id) ON DELETE CASCADE,
  CONSTRAINT reward_draft_evidence_state CHECK (state IN ('qualifies', 'recovered', 'observed')),
  CONSTRAINT reward_draft_evidence_reward_basis CHECK (uptime_threshold_basis_pts BETWEEN 0 AND 10000 AND reward_threshold_micros NOT GLOB '*[^0-9]*' AND length(reward_threshold_micros) BETWEEN 1 AND 15),
  CONSTRAINT reward_draft_evidence_date CHECK (reporting_date LIKE '____-__-__' AND first_occurrence LIKE '____-__-__' AND latest_occurrence LIKE '____-__-__'),
  CONSTRAINT reward_draft_evidence_uptime CHECK (uptime IS NULL OR (uptime >= 0 AND uptime <= 1)),
  CONSTRAINT reward_draft_evidence_micros CHECK (owner_reward_micros IS NULL OR (length(owner_reward_micros) BETWEEN 1 AND 16 AND (owner_reward_micros NOT GLOB '*[^0-9]*' OR (substr(owner_reward_micros, 1, 1) = '-' AND length(owner_reward_micros) > 1 AND substr(owner_reward_micros, 2) NOT GLOB '*[^0-9]*')))),
  CONSTRAINT reward_draft_evidence_observed CHECK (observed_at LIKE '____-__-__T__:__:__.___Z')
) STRICT;

CREATE INDEX IF NOT EXISTS reward_review_draft_evidence_case
  ON reward_review_draft_evidence (tenant_id, draft_id, case_id, reporting_date);

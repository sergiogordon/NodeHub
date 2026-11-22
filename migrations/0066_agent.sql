-- NodeHub agent (docs/eve-agent-plan.md). Add-only: no existing table changes.
-- Every row is scoped to one account and one owner subject. Message text and
-- conversation titles are sealed with the storage key before they are written.

CREATE TABLE IF NOT EXISTS agent_conversations (
  session_id  TEXT PRIMARY KEY,
  account_id  TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  subject_id  TEXT NOT NULL,
  title       TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  archived_at INTEGER
);
CREATE INDEX IF NOT EXISTS agent_conversations_owner ON agent_conversations (account_id, subject_id, archived_at, updated_at);

CREATE TABLE IF NOT EXISTS agent_actions (
  id          TEXT PRIMARY KEY,
  account_id  TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  subject_id  TEXT NOT NULL,
  session_id  TEXT NOT NULL REFERENCES agent_conversations (session_id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('message_reply', 'queue_reply')),
  state       TEXT NOT NULL CHECK (state IN ('prepared', 'approved', 'rejected', 'executing', 'verified', 'unconfirmed', 'failed')),
  digest      TEXT NOT NULL CHECK (length(digest) = 64),
  payload     TEXT NOT NULL,
  revision    INTEGER NOT NULL,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS agent_actions_owner ON agent_actions (account_id, subject_id, created_at);

CREATE TABLE IF NOT EXISTS agent_usage (
  account_id  TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  day         TEXT NOT NULL CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  turns       INTEGER NOT NULL DEFAULT 0 CHECK (turns >= 0),
  cost_micros INTEGER NOT NULL DEFAULT 0 CHECK (cost_micros >= 0),
  PRIMARY KEY (account_id, day)
);

-- One row per reported turn, so a repeated report cannot be counted twice.
CREATE TABLE IF NOT EXISTS agent_usage_reports (
  report_id   TEXT PRIMARY KEY,
  account_id  TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  cost_micros INTEGER NOT NULL CHECK (cost_micros >= 0),
  created_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_settings (
  account_id  TEXT PRIMARY KEY REFERENCES accounts (id) ON DELETE CASCADE,
  model       TEXT NOT NULL,
  updated_at  INTEGER NOT NULL
);

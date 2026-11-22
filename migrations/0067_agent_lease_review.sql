-- NodeHub agent: inactive-license reviews and approved lease revokes
-- (docs/eve-agent.md, "Inactive licenses"). Every row names one account and
-- one owner subject. No lease code, token, wallet or message text is stored:
-- `lease_ref` is a keyed, non-reversible reference to one lease.

-- A CHECK cannot be changed in place, so the ledger is rebuilt with one more
-- action kind. Columns, rows and the index are otherwise identical.
DROP TABLE IF EXISTS agent_actions_next;
CREATE TABLE agent_actions_next (
  id          TEXT PRIMARY KEY,
  account_id  TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  subject_id  TEXT NOT NULL,
  session_id  TEXT NOT NULL REFERENCES agent_conversations (session_id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('message_reply', 'queue_reply', 'lease_revoke')),
  state       TEXT NOT NULL CHECK (state IN ('prepared', 'approved', 'rejected', 'executing', 'verified', 'unconfirmed', 'failed')),
  digest      TEXT NOT NULL CHECK (length(digest) = 64),
  payload     TEXT NOT NULL,
  revision    INTEGER NOT NULL,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL
);
INSERT INTO agent_actions_next (id, account_id, subject_id, session_id, kind, state, digest, payload, revision, created_at, updated_at, expires_at)
  SELECT id, account_id, subject_id, session_id, kind, state, digest, payload, revision, created_at, updated_at, expires_at FROM agent_actions;
DROP TABLE agent_actions;
ALTER TABLE agent_actions_next RENAME TO agent_actions;
CREATE INDEX IF NOT EXISTS agent_actions_owner ON agent_actions (account_id, subject_id, created_at);

CREATE TABLE IF NOT EXISTS agent_lease_reviews (
  id          TEXT PRIMARY KEY,
  account_id  TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  subject_id  TEXT NOT NULL,
  session_id  TEXT NOT NULL REFERENCES agent_conversations (session_id) ON DELETE CASCADE,
  state       TEXT NOT NULL CHECK (state IN ('surveyed', 'checking', 'complete', 'failed')),
  reason      TEXT,
  as_of       INTEGER NOT NULL,
  window_days INTEGER NOT NULL CHECK (window_days BETWEEN 30 AND 180),
  detail      TEXT NOT NULL,
  lock_id     TEXT,
  lock_until  INTEGER NOT NULL DEFAULT 0,
  retry_at    INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS agent_lease_reviews_owner ON agent_lease_reviews (account_id, subject_id, created_at);

-- One row per surveyed license. `verdict` is NULL until it has been checked:
-- 'eligible', 'excluded', or the reason it must not be revoked.
CREATE TABLE IF NOT EXISTS agent_lease_review_items (
  review_id  TEXT NOT NULL REFERENCES agent_lease_reviews (id) ON DELETE CASCADE,
  license_id TEXT NOT NULL,
  selected   INTEGER NOT NULL DEFAULT 0 CHECK (selected IN (0, 1)),
  verdict    TEXT,
  lease_ref  TEXT,
  evidence   TEXT NOT NULL,
  PRIMARY KEY (review_id, license_id)
);
CREATE INDEX IF NOT EXISTS agent_lease_review_items_open ON agent_lease_review_items (review_id, selected, verdict);

CREATE TABLE IF NOT EXISTS agent_lease_batches (
  action_id   TEXT PRIMARY KEY REFERENCES agent_actions (id) ON DELETE CASCADE,
  review_id   TEXT NOT NULL REFERENCES agent_lease_reviews (id) ON DELETE CASCADE,
  account_id  TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  subject_id  TEXT NOT NULL,
  state       TEXT NOT NULL CHECK (state IN ('proposed', 'running', 'finished', 'stopped')),
  reason      TEXT,
  lock_id     TEXT,
  lock_until  INTEGER NOT NULL DEFAULT 0,
  retry_at    INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);

-- A row becomes 'dispatching' before the provider is called and gets its
-- outcome afterwards. One index allows one unresolved attempt per license:
-- after a crash or an unconfirmed end, nothing sends a second one. The other
-- allows one end per lease, ever, however many lists name it.
CREATE TABLE IF NOT EXISTS agent_lease_attempts (
  action_id  TEXT NOT NULL REFERENCES agent_lease_batches (action_id) ON DELETE CASCADE,
  seq        INTEGER NOT NULL,
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  license_id TEXT NOT NULL,
  lease_ref  TEXT NOT NULL,
  state      TEXT NOT NULL CHECK (state IN ('queued', 'dispatching', 'revoked', 'already_ended', 'skipped', 'failed', 'unconfirmed')),
  reason     TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (action_id, seq)
);
CREATE UNIQUE INDEX IF NOT EXISTS agent_lease_attempts_unresolved ON agent_lease_attempts (account_id, license_id) WHERE state IN ('dispatching', 'unconfirmed');
CREATE UNIQUE INDEX IF NOT EXISTS agent_lease_attempts_one_end ON agent_lease_attempts (account_id, lease_ref) WHERE state IN ('dispatching', 'unconfirmed', 'revoked');
CREATE INDEX IF NOT EXISTS agent_lease_attempts_state ON agent_lease_attempts (action_id, state, seq);

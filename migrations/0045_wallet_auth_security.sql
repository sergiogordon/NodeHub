-- Shared wallet-login throttling and remembered-session inactivity records.
-- Client addresses are HMAC pseudonyms; the raw address is never stored here.

CREATE TABLE IF NOT EXISTS auth_login_attempts (
  client_hash       TEXT PRIMARY KEY,
  window_started_at INTEGER NOT NULL,
  attempt_count     INTEGER NOT NULL,
  expires_at        INTEGER NOT NULL,
  CONSTRAINT auth_login_attempts_hash_shape CHECK (length(client_hash) = 64),
  CONSTRAINT auth_login_attempts_count_domain CHECK (attempt_count BETWEEN 1 AND 16),
  CONSTRAINT auth_login_attempts_expiry_domain CHECK (window_started_at > 0 AND expires_at > window_started_at)
);

CREATE INDEX IF NOT EXISTS auth_login_attempts_expiry ON auth_login_attempts (expires_at);

-- Remembered sessions keep their original absolute expires_at. This separate
-- row records rolling activity and is removed automatically when the session
-- is revoked or its absolute expiry is purged.
CREATE TABLE IF NOT EXISTS auth_session_activity (
  session_id       TEXT PRIMARY KEY REFERENCES sessions (id) ON DELETE CASCADE,
  last_activity_at INTEGER NOT NULL,
  CONSTRAINT auth_session_activity_handle_shape CHECK (length(session_id) = 43),
  CONSTRAINT auth_session_activity_timestamp CHECK (last_activity_at > 0)
);

CREATE INDEX IF NOT EXISTS auth_session_activity_last_seen ON auth_session_activity (last_activity_at);

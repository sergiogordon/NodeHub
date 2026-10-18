-- Store only hashes of verified HMAC signatures. The adapter expires rows on
-- the next authenticated request; replay identifiers remain bounded to the
-- five-minute signed-request window (plus a possible five-minute future skew).
CREATE TABLE IF NOT EXISTS automation_hmac_replays (
  signature_hash TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL,
  CONSTRAINT automation_hmac_replay_hash CHECK (length(signature_hash) = 64 AND signature_hash NOT GLOB '*[^0-9a-f]*'),
  CONSTRAINT automation_hmac_replay_expiry CHECK (expires_at > 0)
) STRICT;

CREATE INDEX IF NOT EXISTS automation_hmac_replays_expiry
  ON automation_hmac_replays (expires_at);

-- Beta-only candidate. Apply separately after reviewing the exact release.
-- Read-derived audience checkpoints; no message dispatch or model permission.
CREATE TABLE broadcast_audience_walks (
  tenant_id TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  session_hash TEXT NOT NULL,
  walk_id TEXT NOT NULL,
  revision TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  lease_until INTEGER,
  payload TEXT NOT NULL,
  PRIMARY KEY (tenant_id, subject_id, session_hash, walk_id)
) STRICT;
CREATE INDEX broadcast_audience_walk_expiry ON broadcast_audience_walks(expires_at);
CREATE TABLE broadcast_audience_pages (
  tenant_id TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  session_hash TEXT NOT NULL,
  walk_id TEXT NOT NULL,
  page_offset INTEGER NOT NULL CHECK(page_offset >= 0),
  payload TEXT NOT NULL,
  PRIMARY KEY (tenant_id, subject_id, session_hash, walk_id, page_offset),
  FOREIGN KEY (tenant_id, subject_id, session_hash, walk_id)
    REFERENCES broadcast_audience_walks ON DELETE CASCADE
) STRICT;

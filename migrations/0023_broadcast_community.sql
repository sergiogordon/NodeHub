-- Reserved after PR #60's 0020–0022. Authoring only: apply in a separate review.
CREATE TABLE community_records (
  tenant_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('policy', 'contact', 'plan')),
  record_key TEXT NOT NULL,
  revision TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  payload TEXT NOT NULL,
  PRIMARY KEY(tenant_id, kind, record_key)
) STRICT;
CREATE INDEX community_records_kind_time ON community_records(kind, updated_at);
CREATE TABLE community_jobs (
  tenant_id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  recipient_hash TEXT NOT NULL,
  input_hash TEXT NOT NULL,
  policy_revision TEXT,
  contact_revision TEXT,
  state TEXT NOT NULL CHECK(state IN ('review', 'approved', 'rejected', 'suppressed', 'dispatching', 'unconfirmed', 'verified')),
  revision TEXT NOT NULL,
  reason TEXT NOT NULL,
  day_key TEXT NOT NULL,
  reserved INTEGER NOT NULL CHECK(reserved IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  lease_until INTEGER,
  payload TEXT,
  PRIMARY KEY(tenant_id, job_id),
  UNIQUE(tenant_id, input_hash)
) STRICT;
CREATE INDEX community_jobs_recent ON community_jobs(tenant_id, created_at DESC);
CREATE INDEX community_jobs_budget ON community_jobs(tenant_id, day_key, reserved);
CREATE UNIQUE INDEX community_jobs_pending_recipient ON community_jobs(tenant_id, recipient_hash)
  WHERE state IN ('review', 'approved', 'dispatching', 'unconfirmed');
-- Conservative reservations survive errors, retention, dates and key changes.
CREATE TABLE community_model_reservations (
  tenant_id TEXT NOT NULL,
  reservation_id TEXT NOT NULL,
  day_key TEXT NOT NULL,
  micro_usd INTEGER NOT NULL CHECK(micro_usd > 0),
  PRIMARY KEY(tenant_id, reservation_id)
) STRICT;

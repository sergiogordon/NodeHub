-- ISOLATED BETA DATABASE ONLY. No credentials, drafts or budget allowances.
CREATE TABLE owner_beta_schedules (
  beta_account_id TEXT PRIMARY KEY REFERENCES accounts(id),
  canonical_account_id TEXT NOT NULL CHECK(canonical_account_id='acct_0a61587b405e4210b9fce96dbf3b498b'),
  subject_id TEXT NOT NULL,
  -- Opaque handle only. No FK: logout must be able to delete the session.
  session_id TEXT NOT NULL CHECK(length(session_id)=43),
  origin TEXT NOT NULL CHECK(origin='https://beta.unetworknodes.io'),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
  revision TEXT NOT NULL CHECK(length(revision)=36),
  previous_revision TEXT,
  mutation_id TEXT NOT NULL CHECK(length(mutation_id)=36),
  acceptance_revision TEXT NOT NULL,
  cutover_revision TEXT,
  updated_at TEXT NOT NULL
) STRICT;
CREATE TABLE owner_beta_schedule_slots (
  beta_account_id TEXT NOT NULL REFERENCES owner_beta_schedules(beta_account_id),
  slot_key TEXT NOT NULL,
  schedule_revision TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','running','paused','completed','partial','failed')),
  claim_token TEXT,
  claim_expires_at INTEGER,
  cursor TEXT,
  discovery_complete INTEGER NOT NULL DEFAULT 0 CHECK(discovery_complete IN (0,1)),
  pending_candidates TEXT NOT NULL DEFAULT '[]' CHECK(length(pending_candidates)<=4096),
  results TEXT NOT NULL DEFAULT '[]' CHECK(length(results)<=8192),
  processed_count INTEGER NOT NULL DEFAULT 0 CHECK(processed_count BETWEEN 0 AND 24),
  error_code TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(beta_account_id,slot_key)
) STRICT;
CREATE UNIQUE INDEX owner_beta_one_active_slot ON owner_beta_schedule_slots(beta_account_id) WHERE state='running';

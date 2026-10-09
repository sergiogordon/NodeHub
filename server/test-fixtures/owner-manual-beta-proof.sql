-- Empty by design: sign-in and old upload checkboxes are not migrated consent.
CREATE TABLE account_acceptance (
  account_id TEXT NOT NULL REFERENCES accounts(id), subject_id TEXT NOT NULL,
  revision TEXT NOT NULL, previous_revision TEXT, mutation_id TEXT NOT NULL,
  terms_version TEXT NOT NULL, privacy_version TEXT NOT NULL,
  google_version TEXT NOT NULL, google_decision TEXT NOT NULL CHECK(google_decision IN ('accepted','declined','revoked')),
  accepted_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY(account_id,subject_id)
);
CREATE TABLE account_acceptance_events (
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id), subject_id TEXT NOT NULL,
  revision TEXT NOT NULL UNIQUE, terms_version TEXT NOT NULL, privacy_version TEXT NOT NULL,
  google_version TEXT NOT NULL, google_decision TEXT NOT NULL,
  accepted_at TEXT NOT NULL, recorded_at TEXT NOT NULL
);
CREATE INDEX account_acceptance_audit_scope ON account_acceptance_events(account_id,subject_id,recorded_at);

-- Actual dispatch acceptance is retained even when an upload predates reacceptance.
ALTER TABLE luna_ocr_reservations ADD COLUMN dispatch_acceptance_json TEXT;

-- Record the affirmative action without inventing it for historical choices.
ALTER TABLE account_acceptance ADD COLUMN action TEXT CHECK(action IN ('accept_terms','accept_google','decline_google','revoke_google'));
ALTER TABLE account_acceptance_events ADD COLUMN action TEXT CHECK(action IN ('accept_terms','accept_google','decline_google','revoke_google'));

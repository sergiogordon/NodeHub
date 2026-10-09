-- Beta only: separate 72-hour disclosure. Never update canonical Luna settings.
CREATE TABLE owner_beta_context_consent (
 beta_account_id TEXT PRIMARY KEY,
 subject_id TEXT NOT NULL, canonical_account_id TEXT NOT NULL, wallet_address TEXT NOT NULL,
 decision TEXT NOT NULL CHECK(decision IN ('accepted','revoked')),
 revision TEXT NOT NULL UNIQUE, previous_revision TEXT, mutation_id TEXT NOT NULL UNIQUE,
 disclosure_version TEXT NOT NULL, disclosure_hash TEXT NOT NULL,
 acceptance_revision TEXT NOT NULL, session_id TEXT NOT NULL, session_updated_at TEXT NOT NULL,
 updated_at INTEGER NOT NULL
);
CREATE TABLE owner_beta_context_consent_events (
 revision TEXT PRIMARY KEY, beta_account_id TEXT NOT NULL,
 subject_id TEXT NOT NULL, canonical_account_id TEXT NOT NULL, wallet_address TEXT NOT NULL,
 decision TEXT NOT NULL CHECK(decision IN ('accepted','revoked')),
 previous_revision TEXT, mutation_id TEXT NOT NULL UNIQUE,
 disclosure_version TEXT NOT NULL, disclosure_hash TEXT NOT NULL,
 acceptance_revision TEXT NOT NULL, session_id TEXT NOT NULL, session_updated_at TEXT NOT NULL,
 updated_at INTEGER NOT NULL
);
CREATE TRIGGER owner_beta_context_consent_insert AFTER INSERT ON owner_beta_context_consent BEGIN
 INSERT INTO owner_beta_context_consent_events SELECT revision,beta_account_id,subject_id,canonical_account_id,wallet_address,decision,previous_revision,mutation_id,disclosure_version,disclosure_hash,acceptance_revision,session_id,session_updated_at,updated_at FROM owner_beta_context_consent WHERE beta_account_id=NEW.beta_account_id;
END;
CREATE TRIGGER owner_beta_context_consent_update AFTER UPDATE ON owner_beta_context_consent BEGIN
 INSERT INTO owner_beta_context_consent_events SELECT revision,beta_account_id,subject_id,canonical_account_id,wallet_address,decision,previous_revision,mutation_id,disclosure_version,disclosure_hash,acceptance_revision,session_id,session_updated_at,updated_at FROM owner_beta_context_consent WHERE beta_account_id=NEW.beta_account_id;
END;
CREATE TRIGGER owner_beta_context_consent_event_no_update BEFORE UPDATE ON owner_beta_context_consent_events BEGIN SELECT RAISE(ABORT,'IMMUTABLE_CONTEXT_CONSENT_EVENT'); END;
CREATE TRIGGER owner_beta_context_consent_event_no_delete BEFORE DELETE ON owner_beta_context_consent_events BEGIN SELECT RAISE(ABORT,'IMMUTABLE_CONTEXT_CONSENT_EVENT'); END;
CREATE TABLE owner_beta_context_finalizations (
 beta_account_id TEXT NOT NULL, run_id TEXT NOT NULL,
 id TEXT NOT NULL UNIQUE, consent_revision TEXT NOT NULL, acceptance_revision TEXT NOT NULL,
 context_hash TEXT NOT NULL, knowledge_hash TEXT NOT NULL,
 subject_id TEXT NOT NULL, canonical_account_id TEXT NOT NULL, wallet_address TEXT NOT NULL,
 session_id TEXT NOT NULL, session_updated_at TEXT NOT NULL,
 created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
 PRIMARY KEY(beta_account_id,run_id)
);
CREATE TRIGGER owner_beta_context_finalization_no_update BEFORE UPDATE ON owner_beta_context_finalizations BEGIN SELECT RAISE(ABORT,'IMMUTABLE_CONTEXT_FINALIZATION'); END;
CREATE TRIGGER owner_beta_context_finalization_no_delete BEFORE DELETE ON owner_beta_context_finalizations BEGIN SELECT RAISE(ABORT,'IMMUTABLE_CONTEXT_FINALIZATION'); END;

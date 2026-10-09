-- Beta only, separately approved schema. No provider bytes, tokens or budget.
CREATE TABLE owner_beta_ocr_receipts (
 id TEXT PRIMARY KEY, beta_account_id TEXT NOT NULL REFERENCES accounts(id),
 kind TEXT NOT NULL CHECK(kind IN ('knowledge','guide')), job_id TEXT NOT NULL,
 job_revision TEXT NOT NULL, attempt_id TEXT NOT NULL, input_digest TEXT NOT NULL,
 mime TEXT NOT NULL, units INTEGER NOT NULL CHECK(units BETWEEN 1 AND 5),
 session_id TEXT NOT NULL, session_updated_at TEXT NOT NULL, subject_id TEXT NOT NULL,
 wallet_address TEXT NOT NULL, chain_id INTEGER NOT NULL, acceptance_revision TEXT NOT NULL, testing_revision TEXT NOT NULL,
 configuration_id TEXT NOT NULL, expires_at INTEGER NOT NULL,
 phase TEXT NOT NULL CHECK(phase IN ('prepared','dispatched')),
 UNIQUE(beta_account_id,attempt_id)
);

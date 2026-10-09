-- Beta-only control metadata. No canonical migration, secret or scheduler state.
CREATE TABLE owner_beta_testing (
 beta_account_id TEXT PRIMARY KEY REFERENCES accounts(id),
 enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
 revision TEXT NOT NULL, previous_revision TEXT, mutation_id TEXT NOT NULL,
 expires_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);

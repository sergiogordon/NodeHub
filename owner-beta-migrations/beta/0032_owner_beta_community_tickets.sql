-- Beta-local receipts only. No provider allowance, executor or canonical key.
CREATE TABLE owner_beta_community_tickets (
  ticket_id TEXT PRIMARY KEY,
  beta_account_id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  revision TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('claimed','completed','failed')),
  expires_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  payload TEXT NOT NULL,
  UNIQUE(beta_account_id,job_id)
) STRICT;

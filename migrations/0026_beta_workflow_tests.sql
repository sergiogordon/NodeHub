-- Isolated synthetic test state only. No backfill, provider activation or timers.
CREATE TABLE beta_workflow_tests (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id),
  revision INTEGER NOT NULL CHECK(revision > 0),
  state_enc TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Account-owned presentation configuration only. Values are read from providers.
-- Revision CAS prevents stale Worker instances from replacing a newer layout.
CREATE TABLE dashboard_layouts (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  config_json TEXT NOT NULL CHECK (json_valid(config_json) AND length(CAST(config_json AS BLOB)) <= 131072),
  mutation_id TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- An immutable confirmed terms snapshot must precede any reissue dispatch.
CREATE TABLE license_pass_admin_reissue_terms (
  reissue_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  reservation_id TEXT NOT NULL,
  terms_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE license_pass_admin_terms_previews (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  wallet_address TEXT NOT NULL,
  reservation_id TEXT NOT NULL,
  terms_json TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  started_at INTEGER
);

CREATE TABLE license_pass_admin_write_pacing (
  tenant_id TEXT PRIMARY KEY,
  next_write_at INTEGER NOT NULL
);

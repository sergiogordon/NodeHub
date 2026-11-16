-- An immutable confirmed terms snapshot must precede any reissue dispatch.
CREATE TABLE license_pass_admin_reissue_terms (
  reissue_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  reservation_id TEXT NOT NULL,
  terms_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

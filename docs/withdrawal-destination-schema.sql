-- Draft only. Not an activated D1 migration. Owner binding, release acceptance,
-- and migration numbering must be reviewed before adding this to migrations/.
-- All labels, destinations, memo/tag values and consent are inside the envelope.
CREATE TABLE withdrawal_destination_books (
  tenant_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  subject_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  envelope TEXT NOT NULL CHECK (length(CAST(envelope AS BLOB)) <= 98304),
  PRIMARY KEY (tenant_id, subject_id)
);

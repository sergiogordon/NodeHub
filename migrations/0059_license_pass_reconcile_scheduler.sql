-- One durable lease serializes the optional quarantine reader across Workers.
CREATE TABLE license_pass_reconcile_scheduler (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  lock_owner TEXT,
  lock_until TEXT,
  next_read_at TEXT NOT NULL
) STRICT;
INSERT INTO license_pass_reconcile_scheduler (id, next_read_at) VALUES (1, '1970-01-01T00:00:00.000Z');
CREATE INDEX license_pass_pool_reconcile_due
  ON license_pass_pool (state, reconcile_next_at, quarantined_at, cooldown_until, entry_id);

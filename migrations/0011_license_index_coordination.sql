-- Coordinate derived inventory builders across Worker isolates. No credentials
-- or provider payloads are stored in the lease. Expired owners may be replaced;
-- every leased write checks the owner again inside its D1 transaction.
CREATE TABLE license_index_build_leases (
  account_id TEXT PRIMARY KEY CHECK (length(account_id) BETWEEN 1 AND 320),
  owner TEXT NOT NULL CHECK (length(owner) BETWEEN 1 AND 64),
  expires_at INTEGER NOT NULL CHECK (expires_at > 0)
) STRICT;

-- A new opaque revision on each persisted state change lets an isolate check
-- freshness without downloading the unchanged catalog on every progress poll.
ALTER TABLE license_index_state ADD COLUMN revision TEXT NOT NULL DEFAULT 'legacy';

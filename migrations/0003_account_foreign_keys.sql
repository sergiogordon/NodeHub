-- NodeHub Cloudflare D1 schema, migration 3: the deferred account references.
--
-- `0001_init.sql` states the intent in its own comments: `sessions.account_id`,
-- `earning_history.account_id` and `audit_events.account_id` are scalars rather
-- than foreign keys because an `acct_` id can be written while the tenant row
-- still lives in the Node profile's encrypted file. A hard reference at that
-- point would have rejected a valid sign-in. This is the migration that comment
-- names: `accounts` is in D1 now, the request boundary flushes the tenant
-- directory before the session, earning-history and audit stores
-- (`createStorageRegistry` in `server/bff.mjs`), and every live row that carries
-- an `acct_` id has its account row.
--
-- `account_id` stays nullable in all three tables. A pre-binding row is still a
-- legal row: SQLite's foreign key rules say a NULL child key satisfies the
-- constraint, so an anonymous session, an observation and an audit event taken
-- before binding remain insertable. Only a non-NULL id that names no account is
-- now a database error instead of an application convention.
--
-- SQLite cannot add a constraint to an existing table, so this is the documented
-- table rebuild: build the replacement, copy, drop the old table, rename, then
-- recreate the indexes that went with the dropped table. Nothing here sets
-- `PRAGMA foreign_keys` or `PRAGMA legacy_alter_table`: the D1 migration runner
-- applies each file inside its own transaction, where `foreign_keys` is a
-- documented no-op, and each rebuild below is ordered to be correct with foreign
-- key enforcement *on* (each new table is populated before its old one is
-- dropped).
--
-- This file deliberately carries no idempotence guard, because the runner's
-- per-file transaction already gives it all-or-nothing semantics. That was
-- measured against the real remote API rather than a local copy: a probe
-- database was migrated remotely with `0001_probe.sql` (create table, insert one
-- row) followed by `0002_probe_broken.sql` (create scratch copy, `DROP TABLE
-- probe_rows`, rename, then a deliberately failing statement). `wrangler d1
-- migrations apply ... --remote` reported the SQL error, and afterwards the
-- remote database still held `probe_rows` with its row intact, no scratch table,
-- and `0002` unrecorded: the whole file rolled back. A naive `IF NOT EXISTS`
-- guard plus a re-copy would in fact be *more* dangerous, not less, because on a
-- re-run that begins after a successful `DROP TABLE` the scratch table is the
-- only surviving copy of the rows, and re-inserting over it would delete the
-- copies it is holding. Rely on the transaction instead.
--
-- Apply with `npx wrangler d1 migrations apply <database> --local|--remote`.

-- ---------------------------------------------------------------------------
-- sessions.account_id -> accounts (id)
-- ---------------------------------------------------------------------------

CREATE TABLE sessions_rebuild (
  id                      TEXT PRIMARY KEY,
  account_id              TEXT REFERENCES accounts (id) ON DELETE CASCADE,
  organization_id         TEXT,
  unetwork_subject        TEXT NOT NULL,
  wallet_address          TEXT NOT NULL,
  chain_id                INTEGER NOT NULL,
  origin                  TEXT NOT NULL,
  key_version             INTEGER NOT NULL DEFAULT 1,
  encrypted_access_token  TEXT NOT NULL,
  encrypted_refresh_token TEXT NOT NULL,
  access_expires_at       INTEGER NOT NULL,
  expires_at              INTEGER NOT NULL,
  created_at              TEXT NOT NULL,
  updated_at              TEXT NOT NULL,
  CONSTRAINT sessions_id_shape      CHECK (length(id) = 43),
  -- `wallet_address` is stored exactly as the signing wallet reported it
  -- (EIP-55), so it is deliberately not lowercased here; the identity
  -- comparison is case-insensitive in the application.
  CONSTRAINT sessions_wallet_shape  CHECK (wallet_address LIKE '0x%' AND length(wallet_address) = 42),
  CONSTRAINT sessions_chain_domain  CHECK (chain_id > 0),
  CONSTRAINT sessions_expiry_domain CHECK (access_expires_at > 0 AND expires_at > 0),
  CONSTRAINT sessions_account_shape      CHECK (account_id IS NULL OR (account_id LIKE 'acct\_%' ESCAPE '\' AND length(account_id) BETWEEN 37 AND 69)),
  CONSTRAINT sessions_organization_shape CHECK (organization_id IS NULL OR (organization_id LIKE 'org\_%' ESCAPE '\' AND length(organization_id) BETWEEN 36 AND 68))
);

INSERT INTO sessions_rebuild (
  id, account_id, organization_id, unetwork_subject, wallet_address, chain_id,
  origin, key_version, encrypted_access_token, encrypted_refresh_token,
  access_expires_at, expires_at, created_at, updated_at
)
SELECT
  id, account_id, organization_id, unetwork_subject, wallet_address, chain_id,
  origin, key_version, encrypted_access_token, encrypted_refresh_token,
  access_expires_at, expires_at, created_at, updated_at
FROM sessions;

DROP TABLE sessions;

ALTER TABLE sessions_rebuild RENAME TO sessions;

-- Both indexes belonged to the dropped table, so they are gone and have to be
-- recreated against the rebuilt one.
CREATE INDEX sessions_expiry  ON sessions (expires_at);
CREATE INDEX sessions_account ON sessions (account_id);

-- ---------------------------------------------------------------------------
-- earning_history.account_id -> accounts (id)
-- ---------------------------------------------------------------------------

CREATE TABLE earning_history_rebuild (
  account_id        TEXT REFERENCES accounts (id) ON DELETE CASCADE,
  unetwork_subject  TEXT NOT NULL,
  wallet_address    TEXT NOT NULL,
  observed_at       TEXT NOT NULL,
  observed_date     TEXT NOT NULL,
  total_licenses    INTEGER NOT NULL,
  last_24h          INTEGER NOT NULL,
  last_7d           INTEGER NOT NULL,
  last_30d          INTEGER NOT NULL,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL,
  PRIMARY KEY (unetwork_subject, wallet_address, observed_date),
  CONSTRAINT earning_history_wallet_shape CHECK (wallet_address LIKE '0x%' AND length(wallet_address) = 42),
  -- Part of the primary key, and the application keys observations by the
  -- lowercased wallet. Mixed case would let one day hold two rows.
  CONSTRAINT earning_history_wallet_canonical CHECK (wallet_address = lower(wallet_address)),
  CONSTRAINT earning_history_date_shape   CHECK (length(observed_date) = 10),
  CONSTRAINT earning_history_counts_domain CHECK (total_licenses >= 0 AND last_24h >= 0 AND last_7d >= 0 AND last_30d >= 0)
);

INSERT INTO earning_history_rebuild (
  account_id, unetwork_subject, wallet_address, observed_at, observed_date,
  total_licenses, last_24h, last_7d, last_30d, created_at, updated_at
)
SELECT
  account_id, unetwork_subject, wallet_address, observed_at, observed_date,
  total_licenses, last_24h, last_7d, last_30d, created_at, updated_at
FROM earning_history;

DROP TABLE earning_history;

ALTER TABLE earning_history_rebuild RENAME TO earning_history;

CREATE INDEX earning_history_account ON earning_history (account_id, observed_date);

-- ---------------------------------------------------------------------------
-- audit_events.account_id -> accounts (id)
-- ---------------------------------------------------------------------------

-- `audit_events` carries no CHECK constraints in `0001_init.sql`, so there are
-- none to re-state here; the rebuild exists only to attach the reference.
CREATE TABLE audit_events_rebuild (
  id          TEXT PRIMARY KEY,
  -- `ON DELETE CASCADE` matches `sessions` and `earning_history`: an audit row
  -- has no meaning once the tenant it describes is gone, and the registry flushes
  -- the directory before this store, so the parent account is always present when
  -- the child is written. No account-deletion path is reachable today -- the
  -- directory only inserts or updates accounts, and the one `DELETE FROM
  -- accounts` it can emit discards a tenant a losing isolate introduced but never
  -- landed. If a real account-deletion path is added, revisit whether a security
  -- trail should really cascade away with it or be retained; do not redesign it
  -- now.
  account_id  TEXT REFERENCES accounts (id) ON DELETE CASCADE,
  event_type  TEXT NOT NULL,
  metadata    TEXT NOT NULL,
  created_at  TEXT NOT NULL
);

INSERT INTO audit_events_rebuild (id, account_id, event_type, metadata, created_at)
SELECT id, account_id, event_type, metadata, created_at
FROM audit_events;

DROP TABLE audit_events;

ALTER TABLE audit_events_rebuild RENAME TO audit_events;

-- Both indexes belonged to the dropped table, so they are gone and have to be
-- recreated against the rebuilt one.
CREATE INDEX audit_events_account ON audit_events (account_id, created_at);
CREATE INDEX audit_events_type    ON audit_events (event_type, created_at);

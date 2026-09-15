-- NodeHub Cloudflare D1 schema, migration 1.
--
-- This is the shared transactional store that replaces the three encrypted
-- files the Node profile writes (sessions, tenant directory, observed earning
-- history). The shape is the plan's recommended table list adapted to the
-- records the application actually persists, so the migration does not change
-- product behaviour:
--
--   * provider tokens live only in `sessions`, and only as AES-256-GCM
--     envelopes produced by `server/storage/cloudflare-crypto.mjs`;
--   * the verified Unetwork subject is the tenant key, and its wallet is
--     recorded on the same row, so a subject can never drift to another wallet;
--   * observed earning history is one row per (subject, wallet, day) because the
--     dashboard distinguishes provider-native reward records from NodeHub's own
--     observations.
--
-- Apply with `npx wrangler d1 migrations apply <database> --local|--remote`.

-- ---------------------------------------------------------------------------
-- Identity and tenancy
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS accounts (
  id                TEXT PRIMARY KEY,
  unetwork_subject  TEXT NOT NULL,
  wallet_address    TEXT NOT NULL,
  status            TEXT NOT NULL DEFAULT 'active',
  plan_id           TEXT NOT NULL,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL,
  -- `acct_` plus 32..64 id characters, matching the application's generator.
  CONSTRAINT accounts_id_shape     CHECK (id LIKE 'acct\_%' ESCAPE '\' AND length(id) BETWEEN 37 AND 69),
  CONSTRAINT accounts_wallet_shape CHECK (wallet_address LIKE '0x%' AND length(wallet_address) = 42),
  CONSTRAINT accounts_wallet_canonical CHECK (wallet_address = lower(wallet_address)),
  CONSTRAINT accounts_status_domain CHECK (status IN ('active', 'suspended'))
);

-- One verified Unetwork subject owns exactly one account, and that account
-- records the wallet the subject proved. This is the plan's subject/wallet
-- uniqueness in its stronger form: a composite UNIQUE (subject, wallet) would
-- still allow a second account for the same subject under another wallet, and
-- it is implied by this index anyway.
--
-- What this index does NOT do is stop an UPDATE from re-pointing an existing
-- row at a different wallet; the `accounts_wallet_canonical` constraint on
-- `wallet_address` only fixes the spelling. That immutability is enforced by
-- the application today (`provisionForIdentity` raises
-- TENANT_SUBJECT_WALLET_CONFLICT in
-- `server/tenant-directory.mjs`) and must be restated as a schema guard in the
-- migration that moves accounts into D1, rather than assumed from this index.
CREATE UNIQUE INDEX IF NOT EXISTS accounts_subject_unique ON accounts (unetwork_subject);

CREATE TABLE IF NOT EXISTS organizations (
  id          TEXT PRIMARY KEY,
  account_id  TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  CONSTRAINT organizations_id_shape CHECK (id LIKE 'org\_%' ESCAPE '\' AND length(id) BETWEEN 36 AND 68)
);

CREATE UNIQUE INDEX IF NOT EXISTS organizations_account_unique ON organizations (account_id);

CREATE TABLE IF NOT EXISTS organization_members (
  organization_id TEXT NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  account_id      TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  subject_id      TEXT NOT NULL,
  wallet_address  TEXT NOT NULL,
  role            TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  PRIMARY KEY (organization_id, subject_id, wallet_address),
  CONSTRAINT organization_members_role_domain   CHECK (role IN ('owner', 'admin')),
  CONSTRAINT organization_members_wallet_shape  CHECK (wallet_address LIKE '0x%' AND length(wallet_address) = 42),
  -- Wallet is part of the key, and the application lowercases it
  -- (`normalizeTenantWallet`). Without this, a checksummed spelling and its
  -- lowercase form would be two distinct memberships for one identity.
  CONSTRAINT organization_members_wallet_canonical CHECK (wallet_address = lower(wallet_address))
);

-- ---------------------------------------------------------------------------
-- Authentication
-- ---------------------------------------------------------------------------

-- Short-lived SIWE challenges. They are stored server-side because a Worker
-- isolate that issued the challenge is not guaranteed to serve the exchange.
CREATE TABLE IF NOT EXISTS auth_challenges (
  id              TEXT PRIMARY KEY,
  origin          TEXT NOT NULL,
  wallet_address  TEXT NOT NULL,
  chain_id        INTEGER NOT NULL,
  message         TEXT NOT NULL,
  expires_at      INTEGER NOT NULL,
  created_at      TEXT NOT NULL,
  CONSTRAINT auth_challenges_id_shape     CHECK (length(id) = 43),
  CONSTRAINT auth_challenges_wallet_shape CHECK (wallet_address LIKE '0x%' AND length(wallet_address) = 42),
  CONSTRAINT auth_challenges_chain_domain CHECK (chain_id > 0)
);

CREATE INDEX IF NOT EXISTS auth_challenges_expiry ON auth_challenges (expires_at);

-- NodeHub session cookies stay opaque: the row id is the cookie value and the
-- provider tokens in it are never readable without the Worker Secret.
--
-- `account_id` is deliberately not a foreign key yet. A session can be written
-- while the tenant row still lives in the Node profile's encrypted file, so a
-- hard reference here would reject a valid sign-in. The reference is added by
-- the migration that moves `accounts` into D1, which is the phase that owns the
-- ordering guarantee.
CREATE TABLE IF NOT EXISTS sessions (
  id                      TEXT PRIMARY KEY,
  account_id              TEXT,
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

CREATE INDEX IF NOT EXISTS sessions_expiry  ON sessions (expires_at);
CREATE INDEX IF NOT EXISTS sessions_account ON sessions (account_id);

-- ---------------------------------------------------------------------------
-- Billing and usage
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS subscriptions (
  account_id                TEXT PRIMARY KEY REFERENCES accounts (id) ON DELETE CASCADE,
  provider                  TEXT,
  provider_customer_id      TEXT,
  provider_subscription_id  TEXT,
  plan_id                   TEXT NOT NULL,
  status                    TEXT NOT NULL,
  current_period_end        TEXT,
  updated_at                TEXT NOT NULL
);

-- A billing customer belongs to exactly one NodeHub account. Partial so the
-- "not configured yet" rows do not collide on NULL.
CREATE UNIQUE INDEX IF NOT EXISTS subscriptions_customer_unique
  ON subscriptions (provider, provider_customer_id)
  WHERE provider_customer_id IS NOT NULL;

-- Replay protection. The primary key is the provider event id, so a replayed
-- webhook fails the insert instead of re-applying a plan change.
CREATE TABLE IF NOT EXISTS billing_events (
  event_id      TEXT PRIMARY KEY,
  account_id    TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  event_type    TEXT NOT NULL,
  payload_hash  TEXT NOT NULL,
  processed_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS billing_events_account ON billing_events (account_id, processed_at);

CREATE TABLE IF NOT EXISTS usage_counters (
  account_id   TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  period       TEXT NOT NULL,
  feature      TEXT NOT NULL,
  usage_count  INTEGER NOT NULL DEFAULT 0,
  updated_at   TEXT NOT NULL,
  PRIMARY KEY (account_id, period, feature),
  CONSTRAINT usage_counters_count_domain CHECK (usage_count >= 0)
);

-- ---------------------------------------------------------------------------
-- Observed data and audit
-- ---------------------------------------------------------------------------

-- NodeHub-observed fleet scans only. One row per observed day: no interpolation,
-- no synthetic backfill, and a missing observation stays missing rather than
-- becoming a zero.
--
-- `account_id` is not a foreign key for the same reason as `sessions`.
CREATE TABLE IF NOT EXISTS earning_history (
  account_id        TEXT,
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

CREATE INDEX IF NOT EXISTS earning_history_account ON earning_history (account_id, observed_date);

-- Security and commercial events. Never a token, signature, or key: the
-- application writes only the event type and already-redacted metadata.
--
-- `account_id` is nullable because an event can precede tenant binding (a
-- failed sign-in, for example). Like `sessions.account_id` it is deliberately
-- not a foreign key yet; the migration that moves accounts into D1 adds it.
CREATE TABLE IF NOT EXISTS audit_events (
  id          TEXT PRIMARY KEY,
  account_id  TEXT,
  event_type  TEXT NOT NULL,
  metadata    TEXT NOT NULL,
  created_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS audit_events_account ON audit_events (account_id, created_at);
CREATE INDEX IF NOT EXISTS audit_events_type    ON audit_events (event_type, created_at);

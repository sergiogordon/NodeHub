-- NodeHub Cloudflare D1 schema, migration 6: the License Pass Widget.
--
-- A tenant (an account holding licenses) publishes one License Pass Widget: a
-- tokenized URL or website embed a visitor can click to be handed one usable
-- license lease. This migration is the durable half of that feature. Four
-- tables, one per fact the widget has to remember:
--
--   license_pass_configs       one widget per tenant: its public id, the hash
--                              of the token that authorizes a claim, and the
--                              open/closed state
--   license_pass_pool          the licenses this tenant is willing to hand out,
--                              each carrying the lease state read from the
--                              provider when it was added
--   license_pass_reservations  one row per claimed pass, holding the pool entry
--                              for fifteen minutes and carrying the hash of the
--                              visitor's own idempotency key
--   license_pass_jobs          the provider-generation work each reservation
--                              needs, and why it was refused when it was
--
-- What is deliberately NOT stored anywhere here: the widget token, the
-- visitor's idempotency key, any provider access token, and any device
-- identifier. The token and the key are one-way hashed (`token_hash` and
-- `claim_hash` are SHA-256 hex), so a database read cannot be replayed as a
-- claim, and a stolen reservation row cannot be presented to the provider.
-- `lease_code` is the one credential-shaped column, and the reservation's
-- state constraint below makes it reachable only after a verified readback.
--
-- Fail-closed is a schema fact here, not a convention:
--   - a widget cannot be claimable while its token hash is missing, because the
--     adapter refuses a claim without one and the config row is the only place
--     the hash can live;
--   - a pool row can only be selected by the claim statement when its recorded
--     lease state is the eligible one, so a license that was already leased or
--     already bound to another device when it was added is not dispensible;
--   - a reservation can only carry a lease code while it is `assigned`, so a
--     `reserved` pass can never present a code a provider never confirmed;
--   - the claim itself is a single conditional UPDATE (see
--     `server/storage/d1-license-pass-store.mjs`), which is what makes two
--     simultaneous visitors unable to reserve the same pool entry.
--
-- Apply with `npx wrangler d1 migrations apply <database> --local|--remote`.

-- ---------------------------------------------------------------------------
-- 1. One widget per tenant
-- ---------------------------------------------------------------------------

-- `tenant_id` is the application's tenant key (`acct_...`), which is what the
-- owner routes are scoped to. Like every other NodeHub table it is not yet a
-- foreign key: the widget is created from an authenticated session, and a hard
-- reference would reject a config whose tenant row is live in another store.
-- One row per tenant is the primary key, so a tenant cannot accumulate widgets
-- by accident; `widget_id` is separately unique, because the anonymous lookup
-- is by widget id alone and two tenants must never share one.
CREATE TABLE IF NOT EXISTS license_pass_configs (
  tenant_id       TEXT NOT NULL,
  widget_id       TEXT NOT NULL,
  name            TEXT NOT NULL,
  terms           TEXT NOT NULL,
  state           TEXT NOT NULL,
  -- NULL until a token is rotated in. A config without a hash is not claimable.
  token_hash      TEXT,
  token_issued_at TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  PRIMARY KEY (tenant_id),
  CONSTRAINT license_pass_configs_widget_shape CHECK (length(widget_id) BETWEEN 8 AND 64),
  CONSTRAINT license_pass_configs_name_shape CHECK (length(name) BETWEEN 1 AND 80),
  CONSTRAINT license_pass_configs_terms_shape CHECK (length(terms) <= 2000),
  CONSTRAINT license_pass_configs_state_domain CHECK (state IN ('open', 'closed')),
  -- A token hash is SHA-256 hex or it is absent. `NOT GLOB '*[^0-9a-f]*'` is
  -- the only way to say "hex only" in SQLite, and it runs after the length
  -- check so a short value is rejected by the cheaper test first.
  CONSTRAINT license_pass_configs_token_shape CHECK (
    token_hash IS NULL
    OR (length(token_hash) = 64 AND token_hash NOT GLOB '*[^0-9a-f]*')
  ),
  CONSTRAINT license_pass_configs_issued_shape CHECK (
    token_issued_at IS NULL OR token_issued_at LIKE '____-__-__T__:__:__.___Z'
  ),
  CONSTRAINT license_pass_configs_created_shape CHECK (created_at LIKE '____-__-__T__:__:__.___Z'),
  CONSTRAINT license_pass_configs_updated_shape CHECK (updated_at LIKE '____-__-__T__:__:__.___Z'),
  -- A rotated token always has an issue time, and a config with no token never
  -- has one, so the pair cannot drift out of step.
  CONSTRAINT license_pass_configs_token_pair CHECK ((token_hash IS NULL) = (token_issued_at IS NULL))
) STRICT;

CREATE UNIQUE INDEX IF NOT EXISTS license_pass_configs_widget ON license_pass_configs (widget_id);

-- ---------------------------------------------------------------------------
-- 2. The dispensible pool
-- ---------------------------------------------------------------------------

-- `lease_state` is the provider's own vocabulary projected by
-- `server/license-pass-provider.mjs` (`not_leased`, `leased`,
-- `leased_no_device`, `leased_device`, `awaiting_claim`, `unknown`). Only
-- `not_leased` rows are claimable, which is the schema's half of "never hand out
-- a license that is already assigned to another device".
--
-- `state` is the pool lifecycle: `available` (claimable), `reserved` (held by a
-- live reservation), `assigned` (a verified lease was handed out), `disabled`
-- (the tenant took it out of rotation, or it was added while ineligible).
CREATE TABLE IF NOT EXISTS license_pass_pool (
  tenant_id      TEXT NOT NULL,
  entry_id       TEXT NOT NULL,
  license_id     TEXT NOT NULL,
  alias          TEXT,
  lease_state    TEXT NOT NULL,
  state          TEXT NOT NULL,
  reservation_id TEXT,
  reserved_until TEXT,
  added_at       TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  PRIMARY KEY (tenant_id, entry_id),
  CONSTRAINT license_pass_pool_entry_shape CHECK (length(entry_id) BETWEEN 8 AND 64),
  CONSTRAINT license_pass_pool_license_shape CHECK (length(license_id) BETWEEN 1 AND 128),
  CONSTRAINT license_pass_pool_alias_shape CHECK (alias IS NULL OR length(alias) <= 128),
  CONSTRAINT license_pass_pool_lease_domain CHECK (lease_state IN ('not_leased', 'leased', 'leased_no_device', 'leased_device', 'awaiting_claim', 'unknown')),
  CONSTRAINT license_pass_pool_state_domain CHECK (state IN ('available', 'reserved', 'assigned', 'disabled')),
  CONSTRAINT license_pass_pool_reserved_pair CHECK (
    (state = 'reserved' AND reservation_id IS NOT NULL AND reserved_until IS NOT NULL)
    OR (state <> 'reserved' AND reservation_id IS NULL AND reserved_until IS NULL)
  ),
  CONSTRAINT license_pass_pool_reserved_shape CHECK (
    reserved_until IS NULL OR reserved_until LIKE '____-__-__T__:__:__.___Z'
  ),
  CONSTRAINT license_pass_pool_added_shape CHECK (added_at LIKE '____-__-__T__:__:__.___Z'),
  CONSTRAINT license_pass_pool_updated_shape CHECK (updated_at LIKE '____-__-__T__:__:__.___Z')
) STRICT;

-- The same license cannot sit in one tenant's pool twice, so a repeated add is
-- an idempotent no-op instead of a second claimable copy of one license.
CREATE UNIQUE INDEX IF NOT EXISTS license_pass_pool_license ON license_pass_pool (tenant_id, license_id);

-- The claim statement orders by `added_at` so the oldest available license is
-- handed out first. The index carries the whole predicate plus the ordering
-- key, so the subquery the claim runs cannot degrade into a scan of the table.
CREATE INDEX IF NOT EXISTS license_pass_pool_claimable
  ON license_pass_pool (tenant_id, state, added_at, entry_id);

-- ---------------------------------------------------------------------------
-- 3. Reservations
-- ---------------------------------------------------------------------------

-- One row per claimed pass. `claim_hash` is the SHA-256 of the visitor's own
-- client-generated idempotency key, and the unique index below is what makes a
-- repeated claim (a reload, a double click, a retried request) return the same
-- pass instead of consuming a second license. The key is deliberately scoped by
-- `widget_id`, not by tenant, because that is how it is presented.
CREATE TABLE IF NOT EXISTS license_pass_reservations (
  tenant_id      TEXT NOT NULL,
  reservation_id TEXT NOT NULL,
  widget_id      TEXT NOT NULL,
  entry_id       TEXT NOT NULL,
  license_id     TEXT NOT NULL,
  alias          TEXT,
  claim_hash     TEXT NOT NULL,
  state          TEXT NOT NULL,
  lease_code     TEXT,
  created_at     TEXT NOT NULL,
  expires_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  PRIMARY KEY (tenant_id, reservation_id),
  CONSTRAINT license_pass_reservations_id_shape CHECK (length(reservation_id) BETWEEN 8 AND 64),
  CONSTRAINT license_pass_reservations_entry_shape CHECK (length(entry_id) BETWEEN 8 AND 64),
  CONSTRAINT license_pass_reservations_license_shape CHECK (length(license_id) BETWEEN 1 AND 128),
  CONSTRAINT license_pass_reservations_alias_shape CHECK (alias IS NULL OR length(alias) <= 128),
  CONSTRAINT license_pass_reservations_claim_shape CHECK (length(claim_hash) = 64 AND claim_hash NOT GLOB '*[^0-9a-f]*'),
  CONSTRAINT license_pass_reservations_state_domain CHECK (state IN ('reserved', 'assigned', 'expired', 'released')),
  -- A lease code exists exactly when the pass is assigned. A `reserved` pass
  -- therefore cannot present a code, and an `assigned` pass cannot hide one.
  CONSTRAINT license_pass_reservations_code_pair CHECK ((state = 'assigned') = (lease_code IS NOT NULL)),
  -- The adapter stores a v1 AES-GCM envelope, not plaintext. A 256-character
  -- provider code plus its IV, tag and base64url overhead fits below 512.
  CONSTRAINT license_pass_reservations_code_shape CHECK (lease_code IS NULL OR length(lease_code) BETWEEN 1 AND 512),
  CONSTRAINT license_pass_reservations_created_shape CHECK (created_at LIKE '____-__-__T__:__:__.___Z'),
  CONSTRAINT license_pass_reservations_expires_shape CHECK (expires_at LIKE '____-__-__T__:__:__.___Z'),
  CONSTRAINT license_pass_reservations_updated_shape CHECK (updated_at LIKE '____-__-__T__:__:__.___Z')
) STRICT;

-- The replay guard. Two simultaneous claims carrying the same key cannot both
-- insert: the loser gets a unique-constraint failure and answers with the
-- winner's pass.
CREATE UNIQUE INDEX IF NOT EXISTS license_pass_reservations_request
  ON license_pass_reservations (widget_id, claim_hash);

-- The owner's recent-activity read, newest first.
CREATE INDEX IF NOT EXISTS license_pass_reservations_tenant
  ON license_pass_reservations (tenant_id, created_at);

-- The expiry sweep: only a live reservation can expire, so the predicate leads
-- with `state` and carries `expires_at` for the text comparison.
CREATE INDEX IF NOT EXISTS license_pass_reservations_expiry
  ON license_pass_reservations (state, expires_at);

-- ---------------------------------------------------------------------------
-- 4. Provider-generation jobs
-- ---------------------------------------------------------------------------

-- Every reservation needs one provider-side lease creation. The write is
-- source-gated off (`LICENSE_PASS_WRITE_APPROVED` in
-- `server/license-pass-provider.mjs`), so a claim records the job and its
-- refusal reason rather than performing it. `reason` is a bounded code from the
-- provider contract (`WRITE_NOT_APPROVED`, `LIVE_MUTATIONS_NOT_OPTED_IN`,
-- `LIVE_MUTATION_NOT_ACCEPTED`), never a message and never a response body.
CREATE TABLE IF NOT EXISTS license_pass_jobs (
  tenant_id      TEXT NOT NULL,
  job_id         TEXT NOT NULL,
  reservation_id TEXT NOT NULL,
  kind           TEXT NOT NULL,
  status         TEXT NOT NULL,
  reason         TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  PRIMARY KEY (tenant_id, job_id),
  CONSTRAINT license_pass_jobs_id_shape CHECK (length(job_id) BETWEEN 8 AND 64),
  CONSTRAINT license_pass_jobs_reservation_shape CHECK (length(reservation_id) BETWEEN 8 AND 64),
  CONSTRAINT license_pass_jobs_kind_domain CHECK (kind IN ('provider_generation')),
  CONSTRAINT license_pass_jobs_status_domain CHECK (status IN ('queued', 'refused', 'completed')),
  CONSTRAINT license_pass_jobs_reason_shape CHECK (reason IS NULL OR (length(reason) <= 80 AND reason NOT GLOB '*[^A-Z0-9_]*')),
  -- A queued job has no refusal reason; a settled job always names one, so a
  -- completed job can be told apart from a refusal without a second column.
  CONSTRAINT license_pass_jobs_reason_pair CHECK ((status = 'queued') = (reason IS NULL)),
  CONSTRAINT license_pass_jobs_created_shape CHECK (created_at LIKE '____-__-__T__:__:__.___Z'),
  CONSTRAINT license_pass_jobs_updated_shape CHECK (updated_at LIKE '____-__-__T__:__:__.___Z')
) STRICT;

CREATE INDEX IF NOT EXISTS license_pass_jobs_reservation
  ON license_pass_jobs (tenant_id, reservation_id);

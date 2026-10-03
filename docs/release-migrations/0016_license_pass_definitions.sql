-- LOCAL REVIEW ONLY: requires separate remote approval; do not apply remotely.
-- Additive multi-pass schema. Keeps original configs, pools, allocations and encrypted codes.
CREATE TABLE IF NOT EXISTS license_pass_definitions (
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
  policy_version INTEGER NOT NULL DEFAULT 2 CHECK (policy_version = 2),
  hard_limit INTEGER NOT NULL DEFAULT 0 CHECK (hard_limit BETWEEN 0 AND 10000),
  allowed_origins TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(allowed_origins) AND json_type(allowed_origins) = 'array'),
  pass_expires_at TEXT,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  legacy INTEGER NOT NULL DEFAULT 0 CHECK (legacy IN (0,1)),
  share_percentage INTEGER NOT NULL DEFAULT 50 CHECK (share_percentage BETWEEN 0 AND 100),
  duration_months INTEGER NOT NULL DEFAULT 2 CHECK (duration_months BETWEEN 1 AND 12),
  min_uptime_percentage INTEGER NOT NULL DEFAULT 30 CHECK (min_uptime_percentage BETWEEN 0 AND 100),
  marketplace_on INTEGER NOT NULL DEFAULT 0 CHECK (marketplace_on IN (0,1) AND (marketplace_on = 0 OR share_percentage >= 50)),
  PRIMARY KEY (tenant_id, widget_id),
  CONSTRAINT license_pass_definitions_widget_shape CHECK (length(widget_id) BETWEEN 8 AND 64),
  CONSTRAINT license_pass_definitions_name_shape CHECK (length(name) BETWEEN 1 AND 80),
  CONSTRAINT license_pass_definitions_terms_shape CHECK (length(terms) <= 2000),
  CONSTRAINT license_pass_definitions_state_domain CHECK (state IN ('open', 'closed')),
  -- A token hash is SHA-256 hex or it is absent. `NOT GLOB '*[^0-9a-f]*'` is
  -- the only way to say "hex only" in SQLite, and it runs after the length
  -- check so a short value is rejected by the cheaper test first.
  CONSTRAINT license_pass_definitions_token_shape CHECK (
    token_hash IS NULL
    OR (length(token_hash) = 64 AND token_hash NOT GLOB '*[^0-9a-f]*')
  ),
  CONSTRAINT license_pass_definitions_issued_shape CHECK (
    token_issued_at IS NULL OR token_issued_at LIKE '____-__-__T__:__:__.___Z'
  ),
  CONSTRAINT license_pass_definitions_created_shape CHECK (created_at LIKE '____-__-__T__:__:__.___Z'),
  CONSTRAINT license_pass_definitions_updated_shape CHECK (updated_at LIKE '____-__-__T__:__:__.___Z'),
  -- A rotated token always has an issue time, and a config with no token never
  -- has one, so the pair cannot drift out of step.
  CONSTRAINT license_pass_definitions_token_pair CHECK ((token_hash IS NULL) = (token_issued_at IS NULL))
) STRICT;

CREATE UNIQUE INDEX IF NOT EXISTS license_pass_definitions_widget ON license_pass_definitions (widget_id);

CREATE UNIQUE INDEX license_pass_definitions_token ON license_pass_definitions(token_hash) WHERE token_hash IS NOT NULL;
-- Retain the old config table for rollback. Import without opening issuance.
INSERT INTO license_pass_definitions
(tenant_id,widget_id,name,terms,state,token_hash,token_issued_at,created_at,updated_at,share_percentage,duration_months,min_uptime_percentage,marketplace_on,legacy)
SELECT tenant_id,widget_id,name,terms,'closed',token_hash,token_issued_at,created_at,updated_at,share_percentage,duration_months,min_uptime_percentage,marketplace_on,1 FROM license_pass_configs;
ALTER TABLE license_pass_pool ADD COLUMN widget_id TEXT;
UPDATE license_pass_pool SET widget_id = (SELECT widget_id FROM license_pass_configs c WHERE c.tenant_id = license_pass_pool.tenant_id);
CREATE INDEX license_pass_pool_by_pass ON license_pass_pool(tenant_id,widget_id,state,added_at,entry_id);
ALTER TABLE license_pass_reservations ADD COLUMN terms_json TEXT CHECK (terms_json IS NULL OR json_valid(terms_json));
-- Snapshot existing terms for unfinished claims; issued allocation terms remain authoritative.
UPDATE license_pass_reservations SET terms_json = (
 SELECT json_object('sharePercentage',c.share_percentage,'durationMonths',c.duration_months,'minUptimePercentage',c.min_uptime_percentage,'marketplaceOn',json(CASE WHEN c.marketplace_on THEN 'true' ELSE 'false' END))
 FROM license_pass_configs c WHERE c.widget_id = license_pass_reservations.widget_id
);
CREATE INDEX license_pass_reservations_budget ON license_pass_reservations(tenant_id,widget_id);

-- NodeHub Cloudflare D1 schema, migration 15: token-hash lookup for the
-- public dispenser embed.
--
-- The website paste that matches the Udash dispenser carries one credential,
-- `data-token`. The anonymous request resolves that credential by its SHA-256
-- hex digest. `token_hash` was already unique in practice (one token per
-- tenant). This partial unique index makes that a database fact and keeps the
-- lookup off a table scan. A row with no token stays out of the index, which
-- is the unpublished dispenser.

CREATE UNIQUE INDEX IF NOT EXISTS license_pass_configs_token_hash
  ON license_pass_configs (token_hash)
  WHERE token_hash IS NOT NULL;

-- Keep the primary credential and widget identity intact during cutover.
ALTER TABLE license_pass_definitions ADD COLUMN secondary_token_hash TEXT
  CHECK (secondary_token_hash IS NULL OR (
    token_hash IS NOT NULL AND secondary_token_hash <> token_hash
    AND length(secondary_token_hash) = 64 AND secondary_token_hash NOT GLOB '*[^0-9a-f]*'
  ));
ALTER TABLE license_pass_definitions ADD COLUMN secondary_token_issued_at TEXT
  CHECK ((secondary_token_hash IS NULL) = (secondary_token_issued_at IS NULL));

CREATE UNIQUE INDEX license_pass_definitions_secondary_token
  ON license_pass_definitions(secondary_token_hash) WHERE secondary_token_hash IS NOT NULL;

-- The existing primary indexes and the new secondary index cover collisions
-- within a column. These triggers cover collisions across credential columns,
-- including the legacy table that is still read when no definition exists.
CREATE TRIGGER license_pass_overlap_definition_insert
BEFORE INSERT ON license_pass_definitions
WHEN EXISTS (SELECT 1 FROM license_pass_definitions WHERE secondary_token_hash = NEW.token_hash OR token_hash = NEW.secondary_token_hash)
  OR EXISTS (
    SELECT 1 FROM license_pass_configs
    WHERE token_hash = NEW.secondary_token_hash OR (token_hash = NEW.token_hash AND widget_id <> NEW.widget_id)
  )
BEGIN
  SELECT RAISE(ABORT, 'license_pass_widget_credential_conflict');
END;

CREATE TRIGGER license_pass_overlap_definition_update
BEFORE UPDATE OF token_hash, secondary_token_hash ON license_pass_definitions
WHEN EXISTS (
  SELECT 1 FROM license_pass_definitions
  WHERE widget_id <> OLD.widget_id AND (secondary_token_hash = NEW.token_hash OR token_hash = NEW.secondary_token_hash)
)
  OR EXISTS (
    SELECT 1 FROM license_pass_configs
    WHERE token_hash = NEW.secondary_token_hash OR (token_hash = NEW.token_hash AND widget_id <> NEW.widget_id)
  )
BEGIN
  SELECT RAISE(ABORT, 'license_pass_widget_credential_conflict');
END;

CREATE TRIGGER license_pass_overlap_legacy_insert
BEFORE INSERT ON license_pass_configs
WHEN EXISTS (
  SELECT 1 FROM license_pass_definitions
  WHERE secondary_token_hash = NEW.token_hash OR (token_hash = NEW.token_hash AND widget_id <> NEW.widget_id)
)
BEGIN
  SELECT RAISE(ABORT, 'license_pass_widget_credential_conflict');
END;

CREATE TRIGGER license_pass_overlap_legacy_update
BEFORE UPDATE OF token_hash ON license_pass_configs
WHEN EXISTS (
  SELECT 1 FROM license_pass_definitions
  WHERE secondary_token_hash = NEW.token_hash OR (token_hash = NEW.token_hash AND widget_id <> NEW.widget_id)
)
BEGIN
  SELECT RAISE(ABORT, 'license_pass_widget_credential_conflict');
END;

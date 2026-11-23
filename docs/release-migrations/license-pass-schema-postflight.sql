-- READ-ONLY. Run before allowing V2 owner edits; compare original-row baselines separately.
SELECT name FROM d1_migrations ORDER BY id;
PRAGMA table_info(license_pass_definitions);
PRAGMA table_info(license_pass_pool);
PRAGMA table_info(license_pass_reservations);
SELECT name FROM sqlite_master WHERE type = 'index' AND name IN (
 'license_pass_definitions_widget','license_pass_definitions_token',
 'license_pass_pool_by_pass','license_pass_reservations_budget'
) ORDER BY name;
SELECT COUNT(*) AS imported_definition_mismatches FROM license_pass_configs c
 LEFT JOIN license_pass_definitions d ON d.tenant_id = c.tenant_id AND d.widget_id = c.widget_id
 WHERE d.widget_id IS NULL OR d.legacy <> 1 OR d.state <> 'closed'
    OR d.policy_version <> 2 OR d.hard_limit <> 0 OR d.allowed_origins <> '[]'
    OR d.pass_expires_at IS NOT NULL OR d.revision <> 1
    OR d.name IS NOT c.name OR d.terms IS NOT c.terms
    OR d.token_hash IS NOT c.token_hash OR d.token_issued_at IS NOT c.token_issued_at
    OR d.created_at IS NOT c.created_at OR d.updated_at IS NOT c.updated_at
    OR d.share_percentage IS NOT c.share_percentage
    OR d.duration_months IS NOT c.duration_months
    OR d.min_uptime_percentage IS NOT c.min_uptime_percentage
    OR d.marketplace_on IS NOT c.marketplace_on;
SELECT COUNT(*) AS pool_membership_mismatches FROM license_pass_pool p
 LEFT JOIN license_pass_definitions d ON d.tenant_id = p.tenant_id AND d.widget_id = p.widget_id
 WHERE d.widget_id IS NULL;
SELECT COUNT(*) AS reservation_snapshot_mismatches FROM license_pass_reservations r
 JOIN license_pass_configs c ON c.tenant_id = r.tenant_id AND c.widget_id = r.widget_id
 WHERE r.terms_json IS NULL
    OR json_extract(r.terms_json,'$.sharePercentage') IS NOT c.share_percentage
    OR json_extract(r.terms_json,'$.durationMonths') IS NOT c.duration_months
    OR json_extract(r.terms_json,'$.minUptimePercentage') IS NOT c.min_uptime_percentage
    OR json_extract(r.terms_json,'$.marketplaceOn') IS NOT c.marketplace_on;
SELECT 'configs' AS object, COUNT(*) AS rows FROM license_pass_configs
 UNION ALL SELECT 'definitions', COUNT(*) FROM license_pass_definitions
 UNION ALL SELECT 'pool', COUNT(*) FROM license_pass_pool
 UNION ALL SELECT 'reservations', COUNT(*) FROM license_pass_reservations
 UNION ALL SELECT 'jobs', COUNT(*) FROM license_pass_jobs
 UNION ALL SELECT 'allocations', COUNT(*) FROM license_pass_allocations
 UNION ALL SELECT 'support_runs', COUNT(*) FROM support_runs
 UNION ALL SELECT 'support_ai_settings', COUNT(*) FROM support_ai_settings;
SELECT state, COUNT(*) AS rows FROM license_pass_reservations GROUP BY state;
SELECT state, COUNT(*) AS rows FROM license_pass_allocations GROUP BY state;
SELECT COUNT(*) AS code_bearing_reservations FROM license_pass_reservations WHERE lease_code IS NOT NULL;
PRAGMA foreign_key_check;
PRAGMA quick_check;

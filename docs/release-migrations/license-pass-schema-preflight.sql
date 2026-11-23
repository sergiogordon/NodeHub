-- READ-ONLY. Review outputs privately; stop on missing prerequisite tables.
SELECT name FROM d1_migrations ORDER BY id;
SELECT type, name FROM sqlite_master
 WHERE name LIKE 'license_pass_%' OR name IN ('support_runs','support_ai_settings')
 ORDER BY type, name;
SELECT 'configs' AS object, COUNT(*) AS rows FROM license_pass_configs
 UNION ALL SELECT 'pool', COUNT(*) FROM license_pass_pool
 UNION ALL SELECT 'reservations', COUNT(*) FROM license_pass_reservations
 UNION ALL SELECT 'jobs', COUNT(*) FROM license_pass_jobs
 UNION ALL SELECT 'allocations', COUNT(*) FROM license_pass_allocations
 UNION ALL SELECT 'support_runs', COUNT(*) FROM support_runs
 UNION ALL SELECT 'support_ai_settings', COUNT(*) FROM support_ai_settings;
SELECT state, COUNT(*) AS rows FROM license_pass_reservations GROUP BY state;
SELECT state, COUNT(*) AS rows FROM license_pass_allocations GROUP BY state;
SELECT COUNT(*) AS invalid_legacy_terms FROM license_pass_configs
 WHERE share_percentage NOT BETWEEN 0 AND 100
    OR duration_months NOT BETWEEN 1 AND 12
    OR min_uptime_percentage NOT BETWEEN 0 AND 100
    OR marketplace_on NOT IN (0,1)
    OR (marketplace_on = 1 AND share_percentage < 50);
SELECT COUNT(*) AS unmatched_pool_rows FROM license_pass_pool p
 LEFT JOIN license_pass_configs c ON c.tenant_id = p.tenant_id
 WHERE c.widget_id IS NULL;
SELECT COUNT(*) AS unmatched_reservations FROM license_pass_reservations r
 LEFT JOIN license_pass_configs c ON c.tenant_id = r.tenant_id AND c.widget_id = r.widget_id
 WHERE c.widget_id IS NULL;
SELECT COUNT(*) AS duplicate_token_groups FROM (
 SELECT token_hash FROM license_pass_configs WHERE token_hash IS NOT NULL
 GROUP BY token_hash HAVING COUNT(*) > 1
);
SELECT COUNT(*) AS code_bearing_reservations FROM license_pass_reservations WHERE lease_code IS NOT NULL;
PRAGMA foreign_key_check;
PRAGMA quick_check;

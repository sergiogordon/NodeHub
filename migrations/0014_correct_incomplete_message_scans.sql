-- Earlier scans could say completed even when account discovery was unavailable.
-- Correct those statuses so no incomplete scan remains a last successful run.
UPDATE message_scan_runs
SET state = CASE WHEN coverage_state = 'partial' OR processed_count > 0 THEN 'partial' ELSE 'failed' END,
    error_code = COALESCE(error_code, 'MESSAGE_SCAN_DISCOVERY_INCOMPLETE'),
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE state = 'completed' AND coverage_state != 'complete';

UPDATE automation_runs
SET state = (
      SELECT CASE WHEN scan.state = 'failed' THEN 'failed' ELSE 'partial' END
      FROM message_scan_runs scan
      WHERE scan.tenant_id = automation_runs.tenant_id AND scan.run_id = automation_runs.source_run_id
    ),
    error_code = 'MESSAGE_SCAN_DISCOVERY_INCOMPLETE',
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE kind = 'message_triage' AND state = 'completed'
  AND EXISTS (
    SELECT 1 FROM message_scan_runs scan
    WHERE scan.tenant_id = automation_runs.tenant_id AND scan.run_id = automation_runs.source_run_id
      AND scan.coverage_state != 'complete'
  );

UPDATE automation_work_items
SET state = (
      SELECT run.state FROM automation_runs run
      WHERE run.tenant_id = automation_work_items.tenant_id AND run.run_id = automation_work_items.run_id
    ),
    failure_code = 'MESSAGE_SCAN_DISCOVERY_INCOMPLETE',
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE kind = 'message_triage' AND state = 'completed'
  AND EXISTS (
    SELECT 1 FROM automation_runs run
    JOIN message_scan_runs scan ON scan.tenant_id = run.tenant_id AND scan.run_id = run.source_run_id
    WHERE run.tenant_id = automation_work_items.tenant_id AND run.run_id = automation_work_items.run_id
      AND scan.coverage_state != 'complete'
  );

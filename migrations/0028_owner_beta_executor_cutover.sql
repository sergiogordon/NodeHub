-- CANONICAL OWNER DATABASE ONLY. Additive, empty and inert by default.
-- Requires 0001,0010,0012; deliberately independent of beta 0025-0027.
-- Activation is a separately approved owner-data action, never deployment.
CREATE TABLE owner_beta_executor_cutovers (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id),
  revision TEXT NOT NULL CHECK(length(revision)=36),
  state TEXT NOT NULL CHECK(state IN ('active','stopped')),
  source_sha TEXT NOT NULL CHECK(length(source_sha)=40 AND source_sha NOT GLOB '*[^0-9a-f]*'),
  manifest_sha256 TEXT NOT NULL CHECK(length(manifest_sha256)=64 AND manifest_sha256 NOT GLOB '*[^0-9a-f]*'),
  approval_reference TEXT NOT NULL CHECK(length(approval_reference) BETWEEN 1 AND 200),
  approved_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK(account_id='acct_0a61587b405e4210b9fce96dbf3b498b')
) STRICT;
CREATE TABLE owner_beta_executor_cutover_events (
  event_id INTEGER PRIMARY KEY,
  account_id TEXT NOT NULL,
  revision TEXT NOT NULL,
  state TEXT NOT NULL,
  source_sha TEXT NOT NULL,
  manifest_sha256 TEXT NOT NULL,
  approval_reference TEXT NOT NULL,
  approved_at TEXT NOT NULL,
  recorded_at TEXT NOT NULL
) STRICT;
CREATE TRIGGER owner_beta_cutover_audit_insert AFTER INSERT ON owner_beta_executor_cutovers
BEGIN INSERT INTO owner_beta_executor_cutover_events(account_id,revision,state,source_sha,manifest_sha256,approval_reference,approved_at,recorded_at)
  VALUES(NEW.account_id,NEW.revision,NEW.state,NEW.source_sha,NEW.manifest_sha256,NEW.approval_reference,NEW.approved_at,NEW.updated_at); END;
CREATE TRIGGER owner_beta_cutover_audit_update AFTER UPDATE ON owner_beta_executor_cutovers
BEGIN INSERT INTO owner_beta_executor_cutover_events(account_id,revision,state,source_sha,manifest_sha256,approval_reference,approved_at,recorded_at)
  VALUES(NEW.account_id,NEW.revision,NEW.state,NEW.source_sha,NEW.manifest_sha256,NEW.approval_reference,NEW.approved_at,NEW.updated_at); END;

-- Both checks execute in the same transaction as activation. Never delete or
-- reconcile paused work to make this check pass: review/drain it separately.
CREATE TRIGGER owner_beta_cutover_insert_guard BEFORE INSERT ON owner_beta_executor_cutovers
WHEN NEW.state='active' BEGIN
  SELECT RAISE(ABORT,'OWNER_BETA_CANONICAL_OWNER_REQUIRED') WHERE NOT EXISTS(
    SELECT 1 FROM accounts a JOIN organization_members m ON m.account_id=a.id
    WHERE a.id=NEW.account_id AND a.status='active' AND m.subject_id=a.unetwork_subject AND m.wallet_address=a.wallet_address AND m.role='owner');
  SELECT RAISE(ABORT,'OWNER_BETA_LEGACY_NOT_DRAINED') WHERE
    NOT EXISTS(SELECT 1 FROM automation_preferences WHERE tenant_id=NEW.account_id AND message_triage_enabled=0)
    OR EXISTS(SELECT 1 FROM automation_work_items WHERE tenant_id=NEW.account_id AND kind='message_triage' AND state IN ('queued','running','retry','paused'))
    OR EXISTS(SELECT 1 FROM automation_runs WHERE tenant_id=NEW.account_id AND kind='message_triage' AND state IN ('queued','running'))
    OR EXISTS(SELECT 1 FROM message_scan_runs WHERE tenant_id=NEW.account_id AND state='running');
END;
CREATE TRIGGER owner_beta_cutover_update_guard BEFORE UPDATE ON owner_beta_executor_cutovers
WHEN NEW.state='active' BEGIN
  SELECT RAISE(ABORT,'OWNER_BETA_CANONICAL_OWNER_REQUIRED') WHERE NOT EXISTS(
    SELECT 1 FROM accounts a JOIN organization_members m ON m.account_id=a.id
    WHERE a.id=NEW.account_id AND a.status='active' AND m.subject_id=a.unetwork_subject AND m.wallet_address=a.wallet_address AND m.role='owner');
  SELECT RAISE(ABORT,'OWNER_BETA_LEGACY_NOT_DRAINED') WHERE
    NOT EXISTS(SELECT 1 FROM automation_preferences WHERE tenant_id=NEW.account_id AND message_triage_enabled=0)
    OR EXISTS(SELECT 1 FROM automation_work_items WHERE tenant_id=NEW.account_id AND kind='message_triage' AND state IN ('queued','running','retry','paused'))
    OR EXISTS(SELECT 1 FROM automation_runs WHERE tenant_id=NEW.account_id AND kind='message_triage' AND state IN ('queued','running'))
    OR EXISTS(SELECT 1 FROM message_scan_runs WHERE tenant_id=NEW.account_id AND state='running');
END;
CREATE TRIGGER owner_beta_cutover_no_identity_update BEFORE UPDATE OF account_id ON owner_beta_executor_cutovers
BEGIN SELECT RAISE(ABORT,'OWNER_BETA_CUTOVER_IMMUTABLE_OWNER'); END;

-- Old production code does not know this marker. These owner-only constraints
-- fence a stale preference read or concurrent re-enable without changing its
-- release. Other owners and other automation kinds retain their behavior.
CREATE TRIGGER owner_beta_legacy_preference_insert BEFORE INSERT ON automation_preferences
WHEN NEW.message_triage_enabled=1 AND EXISTS(SELECT 1 FROM owner_beta_executor_cutovers WHERE account_id=NEW.tenant_id AND state='active')
BEGIN SELECT RAISE(ABORT,'OWNER_BETA_EXECUTOR_ACTIVE'); END;
CREATE TRIGGER owner_beta_legacy_preference_update BEFORE UPDATE ON automation_preferences
WHEN NEW.message_triage_enabled=1 AND EXISTS(SELECT 1 FROM owner_beta_executor_cutovers WHERE account_id=NEW.tenant_id AND state='active')
BEGIN SELECT RAISE(ABORT,'OWNER_BETA_EXECUTOR_ACTIVE'); END;
-- The unchanged dispatcher iterates a previously read tenant list without a
-- per-owner catch. Record the real denied stale dispatch as terminal BEFORE
-- its createRun reread, so it skips work and continues to other owners.
CREATE TRIGGER owner_beta_legacy_run_insert AFTER INSERT ON automation_runs
WHEN NEW.kind='message_triage' AND EXISTS(SELECT 1 FROM owner_beta_executor_cutovers WHERE account_id=NEW.tenant_id AND state='active')
BEGIN UPDATE automation_runs SET state='failed',error_code='OWNER_BETA_EXECUTOR_ACTIVE',finished_at=NEW.updated_at
  WHERE tenant_id=NEW.tenant_id AND run_id=NEW.run_id; END;
CREATE TRIGGER owner_beta_legacy_run_update BEFORE UPDATE ON automation_runs
WHEN NEW.kind='message_triage' AND NEW.state IN ('queued','running') AND EXISTS(SELECT 1 FROM owner_beta_executor_cutovers WHERE account_id=NEW.tenant_id AND state='active')
BEGIN SELECT RAISE(ABORT,'OWNER_BETA_EXECUTOR_ACTIVE'); END;
CREATE TRIGGER owner_beta_legacy_work_insert BEFORE INSERT ON automation_work_items
WHEN NEW.kind='message_triage' AND EXISTS(SELECT 1 FROM owner_beta_executor_cutovers WHERE account_id=NEW.tenant_id AND state='active')
BEGIN SELECT RAISE(ABORT,'OWNER_BETA_EXECUTOR_ACTIVE'); END;
CREATE TRIGGER owner_beta_legacy_work_update BEFORE UPDATE ON automation_work_items
WHEN NEW.kind='message_triage' AND NEW.state IN ('queued','running','retry','paused') AND EXISTS(SELECT 1 FROM owner_beta_executor_cutovers WHERE account_id=NEW.tenant_id AND state='active')
BEGIN SELECT RAISE(ABORT,'OWNER_BETA_EXECUTOR_ACTIVE'); END;
CREATE TRIGGER owner_beta_legacy_scan_insert BEFORE INSERT ON message_scan_runs
WHEN NEW.mode='scheduled' AND NEW.state='running' AND EXISTS(SELECT 1 FROM owner_beta_executor_cutovers WHERE account_id=NEW.tenant_id AND state='active')
BEGIN SELECT RAISE(ABORT,'OWNER_BETA_EXECUTOR_ACTIVE'); END;
CREATE TRIGGER owner_beta_legacy_scan_update BEFORE UPDATE ON message_scan_runs
WHEN NEW.mode='scheduled' AND NEW.state='running' AND EXISTS(SELECT 1 FROM owner_beta_executor_cutovers WHERE account_id=NEW.tenant_id AND state='active')
BEGIN SELECT RAISE(ABORT,'OWNER_BETA_EXECUTOR_ACTIVE'); END;

-- Stop is explicit, preserving all run/budget records and the disabled legacy
-- preference. It does not resume old work or restore any opt-in automatically.

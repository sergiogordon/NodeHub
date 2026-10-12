import { ProviderError } from './provider-http.mjs';
import { OWNER_BETA_ACCOUNT_ID } from './owner-beta-canonical-store.mjs';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const fail = (code, status = 409) => { throw new ProviderError(code, status); };

/** Check that the canonical owner has approved the exact beta artifact and that
 * the legacy message executors are drained before any scheduled native run. */
export async function assertOwnerBetaCanonicalCutover({ canonicalDb, expectedSourceSha, expectedManifestDigest, expectedRevision = null, now = Date.now } = {}) {
  if (!canonicalDb?.prepare || !/^[a-f0-9]{40}$/.test(expectedSourceSha ?? '') || !/^[a-f0-9]{64}$/.test(expectedManifestDigest ?? '')
    || expectedRevision !== null && !UUID.test(expectedRevision ?? '') || typeof now !== 'function') fail('OWNER_BETA_CUTOVER_INPUT_INVALID', 400);
  const instant = now();
  if (!Number.isSafeInteger(instant) || instant < 0 || instant > 4_102_358_400_000) fail('OWNER_BETA_TIME_INVALID', 500);
  let row;
  try {
    const currentDb = typeof canonicalDb.withSession === 'function' ? canonicalDb.withSession('first-primary') : canonicalDb;
    row = await currentDb.prepare(`SELECT c.*,a.status AS account_status,
      EXISTS(SELECT 1 FROM organization_members m WHERE m.account_id=a.id AND m.subject_id=a.unetwork_subject AND m.wallet_address=a.wallet_address AND m.role='owner') AS is_owner,
      EXISTS(SELECT 1 FROM automation_preferences p WHERE p.tenant_id=c.account_id AND p.message_triage_enabled=0) AS legacy_disabled,
      EXISTS(SELECT 1 FROM automation_work_items w WHERE w.tenant_id=c.account_id AND w.kind='message_triage' AND w.state IN ('queued','running','retry','paused')) AS work_live,
      EXISTS(SELECT 1 FROM automation_runs r WHERE r.tenant_id=c.account_id AND r.kind='message_triage' AND r.state IN ('queued','running')) AS run_live,
      EXISTS(SELECT 1 FROM message_scan_runs s WHERE s.tenant_id=c.account_id AND s.state='running') AS scan_live
      FROM owner_beta_executor_cutovers c JOIN accounts a ON a.id=c.account_id WHERE c.account_id=?`).bind(OWNER_BETA_ACCOUNT_ID).first();
  } catch { fail('OWNER_BETA_CUTOVER_UNAVAILABLE', 503); }
  if (!row || row.state !== 'active' || !UUID.test(row.revision) || !row.approval_reference
    || !Number.isFinite(Date.parse(row.approved_at)) || Date.parse(row.approved_at) > instant) fail('OWNER_BETA_CUTOVER_REQUIRED');
  if (row.account_status !== 'active' || row.is_owner !== 1) fail('OWNER_BETA_CANONICAL_OWNER_REQUIRED', 403);
  if (row.source_sha !== expectedSourceSha || row.manifest_sha256 !== expectedManifestDigest
    || expectedRevision !== null && row.revision !== expectedRevision) fail('OWNER_BETA_CUTOVER_CHANGED');
  if (row.legacy_disabled !== 1 || row.work_live || row.run_live || row.scan_live) fail('OWNER_BETA_LEGACY_NOT_DRAINED');
  return Object.freeze({ canonicalAccountId: OWNER_BETA_ACCOUNT_ID, cutoverRevision: row.revision,
    sourceSha: row.source_sha, manifestSha256: row.manifest_sha256, approvedAt: row.approved_at });
}

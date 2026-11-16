import { resolveBoundOperatorBulkTargets } from './license-pass-operator-bulk-bind-targets.mjs';
import { executeOperatorBulkSingles } from './license-pass-operator-bulk-executor.mjs';

// Internal binding; authentication and request-level audit remain the caller's
// responsibility. All provider writes enter the existing operator revoke path.
export async function executeBoundBulkRevokes({ env = {}, ids, targetKind = 'license', tenantId, subjectId, walletAddress,
  reason, idempotencyKey, dryRun = true, store, feature, getProviderSession, readLicensePassBulkTarget, readLeaseCode, pacedWrite, now = Date.now } = {}) {
  if (env.NODEHUB_LICENSE_PASS_BULK_ENABLED !== '1' || !Array.isArray(ids)
    || typeof idempotencyKey !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(idempotencyKey)
    || typeof feature?.operatorRevoke !== 'function' || typeof pacedWrite !== 'function' || typeof dryRun !== 'boolean') throw new TypeError('BULK_REVOKE_UNAVAILABLE');
  const targets = await resolveBoundOperatorBulkTargets({ action: 'revoke', ids, targetKind, tenantId, subjectId, walletAddress,
    store, getProviderSession, readLicensePassBulkTarget, readLeaseCode, now });
  if (dryRun) return targets.map(target => ({ id: target.id, status: 'skipped', reason: target.status === 'eligible' ? 'dry_run' : target.reason }));
  const itemKey = async licenseId => {
    const input = JSON.stringify(['bulk-revoke-v1', idempotencyKey, tenantId, licenseId]);
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input)));
    return Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
  };
  return executeOperatorBulkSingles({ env, action: 'revoke', targets, pacedWrite,
    runSingle: async ({ licenseId, pacedWrite: pace }) => feature.operatorRevoke({ licenseId, reason, dryRun: false, idempotencyKey: await itemKey(licenseId) },
      { bulkExecution: { pacedWrite: pace, readPoint: readLicensePassBulkTarget } }),
    quarantine: async ({ licenseId }) => {
      // Safe revoke owns the quarantine transition under its revocation lock.
      // If it could not establish that transition, stop the batch.
      const rows = await store.listPool(tenantId, { limit: 10000 });
      return rows.some(row => row.licenseId === licenseId && row.state === 'quarantined_uncertain_create');
    },
  });
}

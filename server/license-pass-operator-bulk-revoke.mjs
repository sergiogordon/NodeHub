import { resolveBoundOperatorBulkTargets } from './license-pass-operator-bulk-bind-targets.mjs';
import { executeOperatorBulkSingles, executeOperatorBulkCoordinated } from './license-pass-operator-bulk-executor.mjs';

// Internal binding; authentication and request-level audit remain the caller's
// responsibility. All provider writes enter the existing operator revoke path.
export async function executeBoundBulkRevokes({ env = {}, ids, targetKind = 'license', tenantId, subjectId, walletAddress,
  reason, idempotencyKey, dryRun = true, store, feature, getProviderSession, readLicensePassBulkTarget, readLeaseCode, pacedWrite, now = Date.now } = {}) {
  if ((!dryRun && env.NODEHUB_LICENSE_PASS_BULK_ENABLED !== '1') || !Array.isArray(ids)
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
  // A confirmed revoke moves its pool row to cooldown. Recover the prior
  // per-item result before eligibility filtering treats that row as a skip.
  // The existing operator path revalidates the target hash and records the
  // replay audit; this lookup alone never authorizes a provider write.
  const replay = new Map();
  for (let index = 0; index < targets.length; index += 1) {
    const target = targets[index];
    if (target.status !== 'skipped' || !['local_ineligible', 'read_unavailable'].includes(target.reason)) continue;
    let licenseId = targetKind === 'license' ? target.id : null;
    if (!licenseId && targetKind === 'lead') {
      const resolved = await store.resolveOperatorRevoke({ leadId: target.id });
      if (resolved?.tenantId !== tenantId) continue;
      licenseId = (await store.readReservationByIdForTenant({ tenantId, reservationId: resolved.reservationId }))?.licenseId;
    }
    if (!licenseId || typeof store.operatorRevokeKey !== 'function') continue;
    const key = await itemKey(licenseId);
    const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key)));
    const keyHash = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    const prior = await store.operatorRevokeKey({ keyHash });
    if (!prior?.resultJson || prior.tenantId !== tenantId) continue;
    const result = await feature.operatorRevoke({ licenseId, reason, dryRun: false, idempotencyKey: key },
      { bulkExecution: { pacedWrite, readPoint: readLicensePassBulkTarget } });
    replay.set(index, { id: target.id, status: result.status === 'revoked' ? 'revoked' : result.status === 'refused' ? 'refused' : 'unknown_retry' });
  }
  const coordinated = env.NODEHUB_LICENSE_PASS_BULK_RPC_ENABLED === '1' && typeof feature.createOperatorRevokeBatch === 'function';
  const results = await (coordinated ? executeOperatorBulkCoordinated : executeOperatorBulkSingles)({ env, action: 'revoke', targets, pacedWrite,
    ...(coordinated ? { batchFactory: ({ ids: licenseIds, pacedWrite: pace }) => feature.createOperatorRevokeBatch({ tenantId, subjectId, walletAddress, ids: licenseIds, pacedWrite: pace }) } : {}),
    runSingle: async ({ licenseId, pacedWrite: pace, rpcBatch }) => feature.operatorRevoke({ licenseId, reason, dryRun: false, idempotencyKey: await itemKey(licenseId) },
      { bulkExecution: { pacedWrite: pace, readPoint: readLicensePassBulkTarget, ...(rpcBatch ? { rpcBatch } : {}) } }),
    quarantine: async ({ licenseId }) => {
      // Safe revoke owns the quarantine transition under its revocation lock.
      // If it could not establish that transition, stop the batch.
      const rows = await store.listPool(tenantId, { limit: 10000 });
      return rows.some(row => row.licenseId === licenseId && row.state === 'quarantined_uncertain_create');
    },
  });
  return results.map((result, index) => replay.get(index) ?? result);
}

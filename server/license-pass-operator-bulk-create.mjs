import { resolveBoundOperatorBulkTargets } from './license-pass-operator-bulk-bind-targets.mjs';
import { executeOperatorBulkSingles, executeOperatorBulkCoordinated } from './license-pass-operator-bulk-executor.mjs';

// Internal owner-bound runner. HTTP authentication, audit and idempotency must
// be bound before this is exposed to a client.
export async function executeBoundBulkCreates({ env = {}, context, ids, widgetId, tenantId, subjectId, walletAddress,
  dryRun = true, store, feature, getProviderSession, readLicensePassBulkTarget, readLeaseCode, pacedWrite, now = Date.now } = {}) {
  if ((!dryRun && env.NODEHUB_LICENSE_PASS_BULK_ENABLED !== '1') || !Array.isArray(ids) || typeof dryRun !== 'boolean'
    || typeof feature?.ownerBulkCreateCandidate !== 'function' || typeof pacedWrite !== 'function') throw new TypeError('BULK_CREATE_UNAVAILABLE');
  const targets = await resolveBoundOperatorBulkTargets({ action: 'create', ids, tenantId, subjectId, walletAddress,
    store, getProviderSession, readLicensePassBulkTarget, readLeaseCode, now });
  if (dryRun) return targets.map(target => ({ id: target.id, status: 'skipped', reason: target.status === 'eligible' ? 'dry_run' : target.reason }));
  const coordinated = env.NODEHUB_LICENSE_PASS_BULK_RPC_ENABLED === '1' && typeof feature.createOperatorCreateBatch === 'function';
  return (coordinated ? executeOperatorBulkCoordinated : executeOperatorBulkSingles)({ env, action: 'create', targets, pacedWrite,
    ...(coordinated ? { batchFactory: ({ ids: licenseIds, pacedWrite: pace }) => feature.createOperatorCreateBatch({ tenantId, subjectId, walletAddress, widgetId, ids: licenseIds, pacedWrite: pace }) } : {}),
    runSingle: async ({ licenseId, pacedWrite: pace, rpcBatch }) => feature.ownerBulkCreateCandidate(context, { widgetId, licenseId, dryRun: false },
      { bulkExecution: { pacedWrite: pace, readPoint: readLicensePassBulkTarget, ...(rpcBatch ? { rpcBatch } : {}) } }),
    quarantine: async ({ licenseId }) => {
      const rows = await store.listPool(tenantId, { widgetId, limit: 10000 });
      const row = rows.find(candidate => candidate.licenseId === licenseId);
      if (row?.state === 'quarantined_uncertain_create') return true;
      if (!row || typeof store.quarantineUncertainCreate !== 'function') return false;
      return store.quarantineUncertainCreate({ tenantId, entryId: row.entryId, reservationId: null, updatedAt: new Date(now()).toISOString() });
    },
  });
}

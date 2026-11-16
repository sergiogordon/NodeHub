import { executeBoundBulkRevokes } from './license-pass-operator-bulk-revoke.mjs';

const hash = async value => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value)))), byte => byte.toString(16).padStart(2, '0')).join('');
const ID = /^[A-Za-z0-9_.:-]{1,128}$/;

// Owner identity is resolved from the durable reservation by the caller. A
// failed or interrupted audit or key reservation never permits a dispatch.
export async function executeAuditedBulkRevokes({ ids, idempotencyKey, targetKind = 'license', reason, dryRun = true,
  ledger, resolveOwner, pacedWriteForTenant, now = Date.now, ...options } = {}) {
  if (!Array.isArray(ids) || typeof idempotencyKey !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(idempotencyKey)
    || !['license', 'lead'].includes(targetKind) || typeof dryRun !== 'boolean' || typeof resolveOwner !== 'function'
    || typeof pacedWriteForTenant !== 'function' || !ledger
    || ['beginAudit', 'reserve', 'finish', 'finishAudit'].some(name => typeof ledger[name] !== 'function')) throw new TypeError('BULK_AUDIT_UNAVAILABLE');
  const results = [], seen = new Set();
  for (const id of ids) {
    let owner = null, resolutionFailed = false;
    if (typeof id === 'string' && ID.test(id) && !seen.has(id)
      && (dryRun || options.env?.NODEHUB_LICENSE_PASS_BULK_ENABLED === '1')) {
      try { owner = await resolveOwner({ id, targetKind }); } catch { resolutionFailed = true; }
    }
    const keyHash = await hash(['bulk-revoke-key-v1', idempotencyKey, targetKind, id]);
    const targetHash = await hash(['bulk-revoke-target-v1', targetKind, id, reason, owner?.tenantId ?? null, owner?.subjectId ?? null, owner?.walletAddress ?? null]);
    const auditId = crypto.randomUUID(), at = () => new Date(now()).toISOString();
    let result = { id, status: 'unknown_retry' }, started = false;
    try {
      started = await ledger.beginAudit({ auditId, keyHash, targetHash, dryRun, at: at() });
      if (!started) throw new Error('BULK_AUDIT_UNAVAILABLE');
      if (typeof id !== 'string' || !ID.test(id)) result = { id, status: 'skipped', reason: 'invalid_id' };
      else if (seen.has(id)) result = { id, status: 'skipped', reason: 'duplicate' };
      else {
        seen.add(id);
        if (!dryRun && options.env?.NODEHUB_LICENSE_PASS_BULK_ENABLED !== '1') result = { id, status: 'refused' };
        else if (resolutionFailed) result = { id, status: 'unknown_retry' };
        else {
          if (!owner) {
            result = { id, status: 'skipped', reason: 'not_found' };
            if (!dryRun) {
              const reservation = await ledger.reserve({ keyHash, targetHash, at: at() });
              if (!reservation.acquired) result = { id, status: reservation.status, ...(reservation.status === 'skipped' ? { reason: reservation.reason } : {}) };
              else if (!await ledger.finish({ keyHash, targetHash, status: 'skipped', reason: 'not_found', at: at() })) result = { id, status: 'unknown_retry' };
            }
          }
          else {
            let acquired = false;
            if (!dryRun) {
              const reservation = await ledger.reserve({ keyHash, targetHash, at: at() });
              acquired = reservation.acquired === true;
              if (!acquired) result = { id, status: reservation.status, ...(reservation.status === 'skipped' ? { reason: reservation.reason } : {}) };
            }
            if (dryRun || acquired) {
              const [item] = await executeBoundBulkRevokes({ ...options, ...owner, ids: [id], targetKind, reason, idempotencyKey, dryRun,
                pacedWrite: await pacedWriteForTenant(owner.tenantId), now });
              result = item ?? result;
              if (acquired) {
                const terminal = ['revoked', 'refused', 'skipped'].includes(result.status) ? result.status : 'unknown_retry';
                if (!await ledger.finish({ keyHash, targetHash, status: terminal, reason: result.reason, at: at() })) result = { id, status: 'unknown_retry' };
              }
            }
          }
        }
      }
    } catch { result = { id, status: 'unknown_retry' }; }
    if (started) {
      try { if (!await ledger.finishAudit({ auditId, status: result.status, at: at() })) result = { id, status: 'unknown_retry' }; }
      catch { result = { id, status: 'unknown_retry' }; }
    }
    results.push(result);
  }
  return results;
}

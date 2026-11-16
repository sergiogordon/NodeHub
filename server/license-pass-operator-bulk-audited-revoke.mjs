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
  const entries = [], seen = new Set(), at = () => new Date(now()).toISOString();
  for (const id of ids) {
    const valid = typeof id === 'string' && ID.test(id), duplicate = valid && seen.has(id);
    if (valid && !duplicate) seen.add(id);
    let owner = null, resolutionFailed = false;
    if (valid && !duplicate
      && (dryRun || options.env?.NODEHUB_LICENSE_PASS_BULK_ENABLED === '1')) {
      try { owner = await resolveOwner({ id, targetKind }); } catch { resolutionFailed = true; }
    }
    const keyHash = await hash(['bulk-revoke-key-v1', idempotencyKey, targetKind, id]);
    const targetHash = await hash(['bulk-revoke-target-v1', targetKind, id, reason, owner?.tenantId ?? null, owner?.subjectId ?? null, owner?.walletAddress ?? null]);
    const entry = { id, owner, keyHash, targetHash, auditId: crypto.randomUUID(), started: false, acquired: false,
      pending: false, result: { id, status: 'unknown_retry' } };
    entries.push(entry);
    try {
      entry.started = await ledger.beginAudit({ auditId: entry.auditId, keyHash, targetHash, dryRun, at: at() });
      if (!entry.started) continue;
      if (!valid) entry.result = { id, status: 'skipped', reason: 'invalid_id' };
      else if (duplicate) entry.result = { id, status: 'skipped', reason: 'duplicate' };
      else {
        if (!dryRun && options.env?.NODEHUB_LICENSE_PASS_BULK_ENABLED !== '1') entry.result = { id, status: 'refused' };
        else if (resolutionFailed) entry.result = { id, status: 'unknown_retry' };
        else {
          if (!dryRun) {
            const reservation = await ledger.reserve({ keyHash, targetHash, at: at() });
            entry.acquired = reservation.acquired === true;
            if (!entry.acquired) entry.result = { id, status: reservation.status, ...(reservation.status === 'skipped' ? { reason: reservation.reason } : {}) };
          }
          if (dryRun || entry.acquired) {
            if (!owner) entry.result = { id, status: 'skipped', reason: 'not_found' };
            else entry.pending = true;
          }
        }
      }
    } catch { entry.result = { id, status: 'unknown_retry' }; }
  }
  const pending = entries.filter(entry => entry.pending);
  for (let start = 0; start < pending.length;) {
    const owner = pending[start].owner, group = [];
    while (start < pending.length && pending[start].owner.tenantId === owner.tenantId
      && pending[start].owner.subjectId === owner.subjectId && pending[start].owner.walletAddress === owner.walletAddress) group.push(pending[start++]);
    try {
      const rows = await executeBoundBulkRevokes({ ...options, ...owner, ids: group.map(entry => entry.id), targetKind, reason, idempotencyKey, dryRun,
        pacedWrite: await pacedWriteForTenant(owner.tenantId), now });
      group.forEach((entry, index) => { entry.result = rows[index] ?? entry.result; });
    } catch { /* Each pending item retains its unknown result and fence. */ }
  }
  for (const entry of entries) {
    if (entry.started && entry.acquired) {
      try {
        const status = ['revoked', 'refused', 'skipped'].includes(entry.result.status) ? entry.result.status : 'unknown_retry';
        if (!await ledger.finish({ keyHash: entry.keyHash, targetHash: entry.targetHash, status, reason: entry.result.reason, at: at() })) entry.result = { id: entry.id, status: 'unknown_retry' };
      } catch { entry.result = { id: entry.id, status: 'unknown_retry' }; }
    }
    if (entry.started) {
      try { if (!await ledger.finishAudit({ auditId: entry.auditId, status: entry.result.status, at: at() })) entry.result = { id: entry.id, status: 'unknown_retry' }; }
      catch { entry.result = { id: entry.id, status: 'unknown_retry' }; }
    }
  }
  return entries.map(entry => entry.result);
}

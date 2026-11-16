import { executeBoundBulkCreates } from './license-pass-operator-bulk-create.mjs';

const hash = async value => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value)))), byte => byte.toString(16).padStart(2, '0')).join('');
const ID = /^[A-Za-z0-9_.:-]{1,128}$/;

// The caller must authenticate the owner and supply a durable ledger before
// exposing this helper. A started audit and an unexpired key fence precede
// every possible mutation. A missing completion never authorizes a retry.
export async function executeAuditedBulkCreates({ ids, idempotencyKey, tenantId, widgetId, dryRun = true, ledger, now = Date.now, ...options } = {}) {
  if (!Array.isArray(ids) || typeof idempotencyKey !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(idempotencyKey)
    || typeof tenantId !== 'string' || !tenantId || typeof widgetId !== 'string' || !widgetId || typeof dryRun !== 'boolean'
    || !ledger || ['beginAudit', 'reserve', 'finish', 'finishAudit'].some(name => typeof ledger[name] !== 'function')) throw new TypeError('BULK_AUDIT_UNAVAILABLE');
  const results = [], seen = new Set();
  for (const id of ids) {
    const keyHash = await hash(['bulk-create-key-v1', tenantId, idempotencyKey, id]);
    const targetHash = await hash(['bulk-create-target-v1', tenantId, widgetId, id]);
    const auditId = crypto.randomUUID(), at = () => new Date(now()).toISOString();
    let result = { id, status: 'unknown_retry' }, acquired = false, started = false;
    try {
      started = await ledger.beginAudit({ auditId, keyHash, targetHash, dryRun, at: at() });
      if (!started) throw new Error('BULK_AUDIT_UNAVAILABLE');
      if (typeof id !== 'string' || !ID.test(id)) result = { id, status: 'skipped', reason: 'invalid_id' };
      else if (seen.has(id)) result = { id, status: 'skipped', reason: 'duplicate' };
      else if (!dryRun && options.env?.NODEHUB_LICENSE_PASS_BULK_ENABLED !== '1') {
        seen.add(id);
        result = { id, status: 'refused' };
      }
      else {
        seen.add(id);
        if (!dryRun) {
          const reservation = await ledger.reserve({ keyHash, targetHash, at: at() });
          acquired = reservation.acquired === true;
          if (!acquired) result = { id, status: reservation.status };
        }
        if (dryRun || acquired) {
          const [item] = await executeBoundBulkCreates({ ...options, ids: [id], tenantId, widgetId, dryRun, now });
          result = item ?? result;
          // An ineligible target has not dispatched; preserve a conservative
          // permanent fence rather than retrying without an audit trail.
          if (acquired) {
            const terminal = ['created', 'refused'].includes(result.status) ? result.status : 'unknown_retry';
            if (!await ledger.finish({ keyHash, targetHash, status: terminal, at: at() })) result = { id, status: 'unknown_retry' };
          }
        }
      }
    } catch { result = { id, status: 'unknown_retry' }; }
    if (started) {
      try {
        if (!await ledger.finishAudit({ auditId, status: result.status, at: at() })) result = { id, status: 'unknown_retry' };
      } catch { result = { id, status: 'unknown_retry' }; }
    }
    results.push(result);
  }
  return results;
}

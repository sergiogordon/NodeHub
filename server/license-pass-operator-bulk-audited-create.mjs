import { executeBoundBulkCreates } from './license-pass-operator-bulk-create.mjs';

const hash = async value => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value)))), byte => byte.toString(16).padStart(2, '0')).join('');
const ID = /^[A-Za-z0-9_.:-]{1,128}$/;

// The caller must authenticate the owner and supply a durable ledger before
// exposing this helper. Every item is audited and fenced before any dispatch.
export async function executeAuditedBulkCreates({ ids, idempotencyKey, tenantId, widgetId, dryRun = true, ledger, now = Date.now, ...options } = {}) {
  if (!Array.isArray(ids) || typeof idempotencyKey !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(idempotencyKey)
    || typeof tenantId !== 'string' || !tenantId || typeof widgetId !== 'string' || !widgetId || typeof dryRun !== 'boolean'
    || !ledger || ['beginAudit', 'reserve', 'finish', 'finishAudit'].some(name => typeof ledger[name] !== 'function')) throw new TypeError('BULK_AUDIT_UNAVAILABLE');
  const entries = [], seen = new Set(), at = () => new Date(now()).toISOString();
  for (const id of ids) {
    const valid = typeof id === 'string' && ID.test(id), duplicate = valid && seen.has(id);
    if (valid && !duplicate) seen.add(id);
    const keyHash = await hash(['bulk-create-key-v1', tenantId, idempotencyKey, id]);
    const targetHash = await hash(['bulk-create-target-v1', tenantId, widgetId, id]);
    const entry = { id, keyHash, targetHash, auditId: crypto.randomUUID(), started: false, acquired: false,
      pending: false, result: { id, status: 'unknown_retry' } };
    entries.push(entry);
    try {
      entry.started = await ledger.beginAudit({ auditId: entry.auditId, keyHash, targetHash, dryRun, at: at() });
      if (!entry.started) continue;
      if (!valid) entry.result = { id, status: 'skipped', reason: 'invalid_id' };
      else if (duplicate) entry.result = { id, status: 'skipped', reason: 'duplicate' };
      else if (!dryRun && options.env?.NODEHUB_LICENSE_PASS_BULK_ENABLED !== '1') entry.result = { id, status: 'refused' };
      else {
        if (!dryRun) {
          const reservation = await ledger.reserve({ keyHash, targetHash, at: at() });
          entry.acquired = reservation.acquired === true;
          if (!entry.acquired) entry.result = { id, status: reservation.status, ...(reservation.status === 'skipped' ? { reason: reservation.reason } : {}) };
        }
        if (dryRun || entry.acquired) entry.pending = true;
      }
    } catch { entry.result = { id, status: 'unknown_retry' }; }
  }
  const pending = entries.filter(entry => entry.pending);
  if (pending.length) {
    try {
      const rows = await executeBoundBulkCreates({ ...options, ids: pending.map(entry => entry.id), tenantId, widgetId, dryRun, now });
      pending.forEach((entry, index) => { entry.result = rows[index] ?? entry.result; });
    } catch { /* Each pending item retains its unknown result and fence. */ }
  }
  for (const entry of entries) {
    if (entry.started && entry.acquired) {
      try {
        const status = ['created', 'refused', 'skipped'].includes(entry.result.status) ? entry.result.status : 'unknown_retry';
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

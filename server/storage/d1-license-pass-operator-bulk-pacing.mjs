import { createBulkWritePacer } from '../license-pass-operator-bulk-pacing.mjs';
import { reserveAdminAliasWrite } from './d1-license-pass-admin-terms.mjs';

// Reuse the existing durable owner write schedule so alias and bulk writes
// share their provider-account pacing. The caller authenticates tenantId.
export function createD1OperatorBulkWritePacer({ db, tenantId, sleep, now = Date.now } = {}) {
  if (!db || typeof db.prepare !== 'function' || typeof tenantId !== 'string' || !tenantId
    || typeof sleep !== 'function' || typeof now !== 'function') throw new TypeError('BULK_PACER_UNAVAILABLE');
  return createBulkWritePacer({ now, sleep,
    reserve: at => reserveAdminAliasWrite(db, tenantId, at),
    defer: async until => {
      const row = await db.prepare(`UPDATE license_pass_admin_write_pacing SET next_write_at = MAX(next_write_at, ?)
        WHERE tenant_id = ? RETURNING tenant_id`).bind(until, tenantId).first();
      if (!row) throw new Error('BULK_PACER_UNAVAILABLE');
    },
  });
}

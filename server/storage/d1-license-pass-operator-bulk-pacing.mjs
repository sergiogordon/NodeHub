// A durable in-flight fence covers preflight and the provider write. A crash
// leaves it held: manual review is required before clearing it, because the
// provider may still have received a request. It has no automatic expiry.
const IN_FLIGHT = Number.MAX_SAFE_INTEGER;
const MIN_INTERVAL_MS = 2000;
const MAX_WAIT_MS = 60000;

export function createD1OperatorBulkWritePacer({ db, tenantId, sleep, now = Date.now, wait = true } = {}) {
  if (!db || typeof db.prepare !== 'function' || typeof tenantId !== 'string' || !tenantId
    || typeof sleep !== 'function' || typeof now !== 'function' || typeof wait !== 'boolean') throw new TypeError('BULK_PACER_UNAVAILABLE');
  let blocked = false;
  return async function pacedWrite(write) {
    if (blocked || typeof write !== 'function') throw new Error('BULK_PACER_UNAVAILABLE');
    let waited = 0;
    while (true) {
      let row;
      try {
        row = await db.prepare(`INSERT INTO license_pass_admin_write_pacing (tenant_id, next_write_at) VALUES (?, ?)
          ON CONFLICT(tenant_id) DO UPDATE SET next_write_at = excluded.next_write_at
          WHERE license_pass_admin_write_pacing.next_write_at <= ? RETURNING tenant_id`)
          .bind(tenantId, IN_FLIGHT, now()).first();
      } catch { blocked = true; throw new Error('BULK_PACER_UNAVAILABLE'); }
      if (row) break;
      if (!wait) throw new Error('BULK_PACER_BUSY');
      if (waited >= MAX_WAIT_MS) throw new Error('BULK_PACER_UNAVAILABLE');
      await sleep(MIN_INTERVAL_MS);
      waited += MIN_INTERVAL_MS;
    }
    let outcome, failure, failed = false, retryAfter = 0;
    try { outcome = await write(); }
    catch (error) {
      failed = true; failure = error;
      if (error?.status === 429 || error?.code === 'PROVIDER_HTTP_429') {
        retryAfter = Number.isFinite(error.retryAfterMs) ? Math.max(0, Math.min(86400000, error.retryAfterMs)) : 0;
      }
    }
    try {
      const row = await db.prepare(`UPDATE license_pass_admin_write_pacing SET next_write_at = ?
        WHERE tenant_id = ? AND next_write_at = ? RETURNING tenant_id`)
        .bind(now() + Math.max(MIN_INTERVAL_MS, retryAfter), tenantId, IN_FLIGHT).first();
      if (!row) throw new Error('BULK_PACER_UNAVAILABLE');
    } catch { blocked = true; throw new Error('BULK_PACER_UNAVAILABLE'); }
    if (failed) throw failure;
    return outcome;
  };
}

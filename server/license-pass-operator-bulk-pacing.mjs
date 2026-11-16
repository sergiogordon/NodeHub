// The reservation and deferral callbacks must use durable, atomic storage
// shared by every writer in the provider account. Reserve consumes a write
// slot even if dispatch later fails. This wrapper never retries a provider
// write: an ambiguous result must be quarantined by the caller.
export function createBulkWritePacer({ reserve, defer, sleep, now = Date.now } = {}) {
  if ([reserve, defer, sleep, now].some(fn => typeof fn !== 'function')) throw new TypeError('BULK_PACER_UNAVAILABLE');
  let blocked = false;
  return async function pacedWrite(write) {
    if (blocked || typeof write !== 'function') throw new Error('BULK_PACER_UNAVAILABLE');
    // A failed reservation means another writer holds the interval. Never
    // dispatch unless an atomic reservation succeeds.
    while (true) {
      let acquired;
      try { acquired = await reserve(now()); } catch { blocked = true; throw new Error('BULK_PACER_UNAVAILABLE'); }
      if (acquired === true) break;
      if (acquired !== false) { blocked = true; throw new Error('BULK_PACER_UNAVAILABLE'); }
      await sleep(2000);
    }
    try {
      return await write();
    } catch (error) {
      if (error?.status === 429 || error?.code === 'PROVIDER_HTTP_429') {
        const delay = Number.isFinite(error.retryAfterMs) ? Math.max(2000, error.retryAfterMs) : 2000;
        try { await defer(now() + delay); }
        catch { blocked = true; throw new Error('BULK_PACER_UNAVAILABLE'); }
      }
      throw error;
    }
  };
}

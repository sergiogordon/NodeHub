import { classifyBulkEndResponse, classifyBulkResponse, LICENSE_PASS_BULK_MAX } from './license-pass-bulk.mjs';

// Internal rendezvous for a single provider account and one set of create
// terms. Every participant must already hold its durable mutation fence and
// retain it until its submit promise settles. Its revalidate callback must
// repeat the action's ownership, eligibility, attribution and feature gates.
// The caller must call done(id) in a finally block when a participant exits
// without submitting. No provider code is logged or returned by a route.
export function createLockedBulkRpcBatch({ action, ids, pacedWrite, send } = {}) {
  const limit = action === 'create' ? LICENSE_PASS_BULK_MAX : 10;
  if (!['create', 'revoke'].includes(action) || !Array.isArray(ids) || !ids.length || ids.length > limit
    || ids.some(id => typeof id !== 'string' || !id) || new Set(ids).size !== ids.length
    || typeof pacedWrite !== 'function' || typeof send !== 'function') throw new TypeError('BULK_RPC_BATCH_INVALID');
  const expected = new Set(ids), pending = new Map(), finished = new Set();
  let started = false;
  const complete = (id, result) => { const item = pending.get(id); if (item) { pending.delete(id); item.resolve(result); } };
  const flush = async () => {
    if (started || pending.size + finished.size !== expected.size) return;
    started = true;
    const active = [...pending.entries()], valid = [];
    if (!active.length) return;
    try {
      await pacedWrite(async () => {
        for (const [id, item] of active) {
          try {
            if (await item.revalidate() === true) valid.push(id);
            else complete(id, { outcome: 'excluded' });
          } catch { complete(id, { outcome: 'unknown' }); }
        }
        if (!valid.length) return;
        // send must make exactly one non-retrying RPC. The caller binds its
        // own session, action-specific body, timeout and homogeneous terms.
        const value = await send(valid);
        const rows = action === 'create' ? classifyBulkResponse(value, valid) : classifyBulkEndResponse(value, valid);
        for (const row of rows) complete(row.licenseId, row);
      });
    } catch {
      for (const id of valid) complete(id, { outcome: 'unknown' });
      // A pacing failure before validation cannot prove any item dispatched.
      // Treat those conservatively as unknown too, leaving settlement to the
      // lock-owning caller.
      for (const [id] of active) complete(id, { outcome: 'unknown' });
    }
  };
  const check = id => {
    if (!expected.has(id) || pending.has(id) || finished.has(id) || started) throw new TypeError('BULK_RPC_PARTICIPANT_INVALID');
  };
  return Object.freeze({
    submit(id, revalidate) {
      check(id);
      if (typeof revalidate !== 'function') throw new TypeError('BULK_RPC_PARTICIPANT_INVALID');
      const promise = new Promise(resolve => pending.set(id, { revalidate, resolve }));
      void flush();
      return promise;
    },
    done(id) { check(id); finished.add(id); void flush(); },
  });
}

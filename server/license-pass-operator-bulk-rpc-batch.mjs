import { classifyBulkEndResponse, classifyBulkResponse, LICENSE_PASS_BULK_MAX } from './license-pass-bulk.mjs';

// Internal rendezvous for a single provider account. Participants with
// different group keys are dispatched separately. Every participant must
// already hold its durable mutation fence and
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
    const active = [...pending.entries()];
    if (!active.length) return;
    const groups = new Map();
    for (const pair of active) {
      const key = pair[1].groupKey;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(pair);
    }
    for (const [groupKey, group] of groups) {
      const valid = [], outcomes = new Map();
      try {
        await pacedWrite(async () => {
          for (const [id, item] of group) {
            try {
              if (await item.revalidate() === true) valid.push(id);
              else outcomes.set(id, { outcome: 'excluded' });
            } catch { outcomes.set(id, { outcome: 'unknown' }); }
          }
          if (!valid.length) return;
          // send makes exactly one non-retrying RPC for this terms group.
          const value = await send(valid, groupKey);
          const rows = action === 'create' ? classifyBulkResponse(value, valid) : classifyBulkEndResponse(value, valid);
          for (const row of rows) outcomes.set(row.licenseId, row);
        });
        // Do not release the per-item fences until the shared write fence has
        // durably settled. A lost pacing receipt leaves every item uncertain.
        for (const [id] of group) complete(id, outcomes.get(id) ?? { outcome: 'unknown' });
      } catch {
        for (const [id] of group) complete(id, { outcome: 'unknown' });
      }
    }
  };
  const check = id => {
    if (!expected.has(id) || pending.has(id) || finished.has(id) || started) throw new TypeError('BULK_RPC_PARTICIPANT_INVALID');
  };
  return Object.freeze({
    submit(id, revalidate, groupKey = '') {
      check(id);
      if (typeof revalidate !== 'function' || typeof groupKey !== 'string') throw new TypeError('BULK_RPC_PARTICIPANT_INVALID');
      const promise = new Promise(resolve => pending.set(id, { revalidate, groupKey, resolve }));
      void flush();
      return promise;
    },
    done(id) { check(id); finished.add(id); void flush(); },
  });
}

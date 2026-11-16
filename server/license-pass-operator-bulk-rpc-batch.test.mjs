import test from 'node:test';
import assert from 'node:assert/strict';
import { createLockedBulkRpcBatch } from './license-pass-operator-bulk-rpc-batch.mjs';
import { createBulkWritePacer } from './license-pass-operator-bulk-pacing.mjs';

const noWait = async write => write();

test('locked end batch excludes flagged participants and classifies mixed and missing rows', async () => {
  const writes = [], checks = [];
  const batch = createLockedBulkRpcBatch({ action: 'revoke', ids: ['a', 'b', 'c', 'flagged'], pacedWrite: noWait,
    send: async ids => { writes.push(ids); return [{ license_id: 'a', success: true, error: null }, { license_id: 'b', success: false, error: 'rejected' }]; } });
  const run = id => batch.submit(id, async () => { checks.push(id); return id !== 'flagged'; });
  const rows = await Promise.all(['a', 'b', 'c', 'flagged'].map(run));
  assert.deepEqual(checks, ['a', 'b', 'c', 'flagged']);
  assert.deepEqual(writes, [['a', 'b', 'c']]);
  assert.deepEqual(rows.map(row => row.outcome), ['success', 'error', 'missing', 'excluded']);
});

test('locked create batch keeps response codes internal and treats null as unknown', async () => {
  const batches = [];
  for (const response of [[{ license_id: 'a', success: true, lease_id: 'synthetic-code', error: null }, { license_id: 'b', success: false, error: 'rejected' }], null]) {
    const batch = createLockedBulkRpcBatch({ action: 'create', ids: ['a', 'b', 'c'], pacedWrite: noWait,
      send: async ids => { batches.push(ids); return response; } });
    const rows = await Promise.all(['a', 'b', 'c'].map(id => batch.submit(id, async () => true)));
    assert.deepEqual(rows.map(row => row.outcome), response ? ['success', 'error', 'missing'] : ['unknown', 'unknown', 'unknown']);
    if (response) assert.equal(rows[0].code, 'synthetic-code');
  }
  assert.deepEqual(batches, [['a', 'b', 'c'], ['a', 'b', 'c']]);
});

test('an exited participant cannot hold the other locks indefinitely', async () => {
  const batch = createLockedBulkRpcBatch({ action: 'revoke', ids: ['a', 'b'], pacedWrite: noWait,
    send: async ids => ids.map(license_id => ({ license_id, success: true, error: null })) });
  const result = batch.submit('a', async () => true);
  batch.done('b');
  assert.equal((await result).outcome, 'success');
});

test('a failed revalidation is uncertain and a null end response confirms nothing', async () => {
  const sent = [];
  const batch = createLockedBulkRpcBatch({ action: 'revoke', ids: ['read-failed', 'null-row'], pacedWrite: noWait,
    send: async ids => { sent.push(ids); return null; } });
  const results = await Promise.all([
    batch.submit('read-failed', async () => { throw new Error('unavailable'); }),
    batch.submit('null-row', async () => true),
  ]);
  assert.deepEqual(sent, [['null-row']]);
  assert.deepEqual(results.map(row => row.outcome), ['unknown', 'unknown']);
});

test('different create terms use separate paced provider writes', async () => {
  let clock = 0, next = 0; const calls = [];
  const pacedWrite = createBulkWritePacer({ now: () => clock, reserve: async at => { if (at < next) return false; next = at + 2000; return true; },
    defer: async until => { next = Math.max(next, until); }, sleep: async ms => { clock += ms; } });
  const batch = createLockedBulkRpcBatch({ action: 'create', ids: ['a', 'b', 'c'], pacedWrite,
    send: async (ids, key) => { calls.push([ids, key, clock]); return ids.map(license_id => ({ license_id, success: true, lease_id: `synthetic-${license_id}`, error: null })); } });
  const results = await Promise.all([batch.submit('a', async () => true, 'terms-a'), batch.submit('b', async () => true, 'terms-b'), batch.submit('c', async () => true, 'terms-a')]);
  assert.deepEqual(results.map(row => row.outcome), ['success', 'success', 'success']);
  assert.deepEqual(calls, [[['a', 'c'], 'terms-a', 0], [['b'], 'terms-b', 2000]]);
});

test('item results wait for the durable pacing receipt and become unknown if it fails', async () => {
  let entered, release, resolved = false;
  const waiting = new Promise(resolve => { entered = resolve; }), gate = new Promise(resolve => { release = resolve; });
  const batch = createLockedBulkRpcBatch({ action: 'revoke', ids: ['a'],
    pacedWrite: async write => { await write(); entered(); await gate; throw new Error('lost receipt'); },
    send: async () => [{ license_id: 'a', success: true, error: null }] });
  const result = batch.submit('a', async () => true).then(value => { resolved = true; return value; });
  await waiting;
  assert.equal(resolved, false);
  release();
  assert.equal((await result).outcome, 'unknown');
});

test('429 defers the next batch and every dispatched item is unknown', async () => {
  let now = 0, next = 0; const calls = [];
  const pacedWrite = createBulkWritePacer({ now: () => now, reserve: async at => { if (at < next) return false; next = at + 2000; return true; },
    defer: async until => { next = Math.max(next, until); }, sleep: async ms => { now += ms; } });
  const first = createLockedBulkRpcBatch({ action: 'revoke', ids: ['a', 'b'], pacedWrite,
    send: async ids => { calls.push([ids, now]); throw Object.assign(new Error('limited'), { status: 429, retryAfterMs: 7000 }); } });
  assert.deepEqual((await Promise.all(['a', 'b'].map(id => first.submit(id, async () => true)))).map(row => row.outcome), ['unknown', 'unknown']);
  const second = createLockedBulkRpcBatch({ action: 'revoke', ids: ['c'], pacedWrite,
    send: async ids => { calls.push([ids, now]); return [{ license_id: 'c', success: true, error: null }]; } });
  assert.equal((await second.submit('c', async () => true)).outcome, 'success');
  assert.deepEqual(calls, [[['a', 'b'], 0], [['c'], 8000]]);
});

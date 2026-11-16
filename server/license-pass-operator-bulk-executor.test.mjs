import test from 'node:test';
import assert from 'node:assert/strict';
import { executeOperatorBulkSingles, executeOperatorBulkCoordinated, operatorBulkBatchSize } from './license-pass-operator-bulk-executor.mjs';
import { createBulkWritePacer } from './license-pass-operator-bulk-pacing.mjs';
import { createProviderHttp } from './provider-http.mjs';
import { createLockedBulkRpcBatch } from './license-pass-operator-bulk-rpc-batch.mjs';
const targets = ['a', 'b', 'c', 'd'].map(id => ({ id, licenseId: id, status: 'eligible' }));

test('single operations preserve per-item outcomes and quarantine uncertainty', async () => {
  let clock = 0, next = 0; const dispatched = [], quarantined = [];
  const pacedWrite = createBulkWritePacer({ now: () => clock, reserve: async at => { if (at < next) return false; next = at + 2000; return true; },
    defer: async until => { next = Math.max(next, until); }, sleep: async ms => { clock += ms; } });
  const result = await executeOperatorBulkSingles({ env: { NODEHUB_LICENSE_PASS_BULK_ENABLED: '1' }, action: 'create', targets,
    pacedWrite, quarantine: async ({ licenseId }) => { quarantined.push(licenseId); return true; },
    runSingle: async ({ licenseId, pacedWrite: pace }) => pace(async () => {
      dispatched.push([licenseId, clock]);
      if (licenseId === 'b') throw Object.assign(new Error(), { status: 429, retryAfterMs: 5000 });
      if (licenseId === 'c') return { status: 'refused' };
      if (licenseId === 'd') return null;
      return { status: 'created', extra: 'private' };
    }),
  });
  assert.deepEqual(result.map(row => row.status), ['created', 'unknown_retry', 'refused', 'unknown_retry']);
  assert.deepEqual(quarantined, ['b', 'd']);
  assert.deepEqual(dispatched.map(x => x[1]), [0, 2000, 8000, 10000]);
  assert.deepEqual(Object.keys(result[0]), ['id', 'status']);
});

test('disabled feature and failed quarantine prevent further writes', async () => {
  let calls = 0;
  const options = { action: 'revoke', targets, pacedWrite: async fn => fn(), runSingle: async () => { calls++; throw new Error(); }, quarantine: async () => false };
  assert.ok((await executeOperatorBulkSingles(options)).every(row => row.status === 'refused'));
  const result = await executeOperatorBulkSingles({ ...options, env: { NODEHUB_LICENSE_PASS_BULK_ENABLED: '1' } });
  assert.equal(calls, 1);
  assert.deepEqual(result.map(row => row.status), ['unknown_retry', 'skipped', 'skipped', 'skipped']);
});

test('batch size is bounded', () => {
  assert.equal(operatorBulkBatchSize(), 10);
  assert.equal(operatorBulkBatchSize({ NODEHUB_LICENSE_PASS_BULK_BATCH_SIZE: '2' }), 2);
  assert.equal(operatorBulkBatchSize({ NODEHUB_LICENSE_PASS_BULK_BATCH_SIZE: '999' }), 10);
  assert.equal(operatorBulkBatchSize({ NODEHUB_LICENSE_PASS_BULK_BATCH_SIZE: '0' }), 10);
});

test('a returned rate-limit result is uncertain and cannot be a final refusal', async () => {
  const quarantined = [];
  const result = await executeOperatorBulkSingles({ env: { NODEHUB_LICENSE_PASS_BULK_ENABLED: '1' }, action: 'revoke', targets: targets.slice(0, 1),
    pacedWrite: async fn => fn(), runSingle: async () => ({ status: 'refused', code: 'PROVIDER_HTTP_429' }),
    quarantine: async ({ licenseId }) => { quarantined.push(licenseId); return true; },
  });
  assert.deepEqual(result, [{ id: 'a', status: 'unknown_retry' }]);
  assert.deepEqual(quarantined, ['a']);
});

for (const action of ['create', 'revoke']) {
  test(`HTTP 429 in a ${action} batch defers the next provider write`, async () => {
    let clock = 0, next = 0; const calls = [], quarantined = [];
    const pacedWrite = createBulkWritePacer({ now: () => clock,
      reserve: async at => { if (at < next) return false; next = at + 2000; return true; },
      defer: async until => { next = Math.max(next, until); }, sleep: async ms => { clock += ms; } });
    const path = action === 'create' ? '/rest/v1/rpc/licenses_bulk_create_license_leases' : '/rest/v1/rpc/licenses_bulk_end_license_leases';
    const request = createProviderHttp({ fetchImpl: async (_url, options) => {
      const [id] = JSON.parse(options.body).license_ids; calls.push([id, clock]);
      if (id === 'b') return new Response('limited', { status: 429, headers: { 'retry-after': '7' } });
      return Response.json([{ license_id: id, success: true, error: null }]);
    } });
    const rows = await executeOperatorBulkSingles({ env: { NODEHUB_LICENSE_PASS_BULK_ENABLED: '1' }, action, targets: targets.slice(0, 3), pacedWrite,
      runSingle: async ({ licenseId, pacedWrite: pace }) => pace(async () => {
        await request(path, { method: 'POST', requireStatus200: action === 'revoke', body: { license_ids: [licenseId] } });
        return { status: action === 'create' ? 'created' : 'revoked' };
      }), quarantine: async ({ licenseId }) => { quarantined.push(licenseId); return true; } });
    assert.deepEqual(rows.map(row => row.status), [action === 'create' ? 'created' : 'revoked', 'unknown_retry', action === 'create' ? 'created' : 'revoked']);
    assert.deepEqual(quarantined, ['b']);
    assert.deepEqual(calls, [['a', 0], ['b', 2000], ['c', 10000]]);
  });
}

test('coordinated executor retains outcomes for a dispatched group if quarantine fails', async () => {
  const sent = [];
  const result = await executeOperatorBulkCoordinated({ env: { NODEHUB_LICENSE_PASS_BULK_ENABLED: '1' }, action: 'revoke', targets,
    pacedWrite: async write => write(), quarantine: async () => false,
    batchFactory: ({ ids, pacedWrite }) => createLockedBulkRpcBatch({ action: 'revoke', ids, pacedWrite,
      send: async licenseIds => { sent.push(licenseIds); return licenseIds.map(license_id => ({ license_id, success: true, error: null })); } }),
    runSingle: async ({ licenseId, rpcBatch }) => {
      if (licenseId === 'a') throw new Error('preflight failed');
      return { status: (await rpcBatch.submit(licenseId, async () => true)).outcome === 'success' ? 'revoked' : 'unknown_retry' };
    } });
  assert.deepEqual(result.map(row => row.status), ['unknown_retry', 'revoked', 'revoked', 'skipped']);
  assert.deepEqual(sent, [['b', 'c']]);
});

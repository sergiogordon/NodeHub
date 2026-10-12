import test from 'node:test';
import assert from 'node:assert/strict';
import { createOwnerBetaProductionScheduler, createOwnerBetaProductionWorker } from './owner-beta-production-scheduler.mjs';

const OWNER = Object.freeze({ tenantId: 'acct_0a61587b405e4210b9fce96dbf3b498b', subjectId: 'owner-subject', walletAddress: '0x' + '12'.repeat(20) });
const productionEnv = extra => ({
  NODE_ENV: 'production', NODEHUB_DEPLOYMENT: 'cloudflare-workers', BFF_MODE: 'live',
  UNETWORK_ALLOWED_ORIGINS: 'https://manage.unetworknodes.io', OWNER_MANUAL_BETA_ENABLED: '1',
  DB: { prepare() {} }, BETA_PROOF_DB: { prepare() {} }, OWNER_MANUAL_BETA_CONTEXT: { tick() {} }, ...extra,
});

test('the production cron bridge forwards one pinned beta-context tick per invocation', async () => {
  const calls = [], identityCalls = [];
  const scheduler = createOwnerBetaProductionScheduler({
    env: productionEnv({ OWNER_MANUAL_BETA_CONTEXT: { tick() {} } }),
    now: () => 123456,
    resolveOwner: async () => { identityCalls.push('resolve'); return OWNER; },
    rpcCall: async (binding, method, owner, event) => { calls.push({ binding, method, owner, event }); return { state: 'disabled', processed: 0 }; },
  });
  const result = await scheduler.scheduled({ scheduledTime: 123000 });
  assert.deepEqual(result, { state: 'disabled', processed: 0 });
  assert.deepEqual(identityCalls, ['resolve']);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'tick');
  assert.deepEqual(calls[0].owner, OWNER);
  assert.deepEqual(calls[0].event, { scheduledTime: 123000 });
});

test('beta, retired staging, incomplete production config, and absent context do not tick', async () => {
  for (const env of [
    productionEnv({ NODEHUB_RELEASE_CHANNEL: 'beta' }),
    productionEnv({ NODEHUB_DEPLOYMENT: 'single-process' }),
    productionEnv({ OWNER_MANUAL_BETA_ENABLED: '0' }),
    productionEnv({ OWNER_MANUAL_BETA_CONTEXT: undefined }),
  ]) {
    let resolves = 0, calls = 0;
    const scheduler = createOwnerBetaProductionScheduler({ env,
      resolveOwner: async () => { resolves++; return OWNER; },
      rpcCall: async () => { calls++; },
    });
    assert.deepEqual(await scheduler.scheduled({ scheduledTime: 123000 }), { state: 'disabled' });
    assert.equal(resolves, 0);
    assert.equal(calls, 0);
  }
});

test('private production entrypoint tracks one beta tick and invokes each existing Worker handler once', async () => {
  const calls = [], waits = [];
  const productionWorker = {
    fetch: (...args) => { calls.push(['fetch', ...args]); return 'fetch-response'; },
    scheduled: (...args) => { calls.push(['scheduled', ...args]); return 'scheduled-response'; },
    queue: (...args) => { calls.push(['queue', ...args]); return 'queue-response'; },
  };
  const worker = createOwnerBetaProductionWorker({ productionWorker,
    createScheduler: ({ env }) => ({ scheduled: async controller => { calls.push(['beta-tick', env, controller]); return { state: 'disabled' }; } }),
  });
  const env = {}, controller = { scheduledTime: 123000 }, context = { waitUntil: promise => waits.push(promise) };
  assert.equal(await worker.fetch('request', env, context), 'fetch-response');
  assert.equal(await worker.scheduled(controller, env, context), 'scheduled-response');
  assert.equal(await worker.queue('batch', env, context), 'queue-response');
  assert.equal(waits.length, 1);
  await Promise.all(waits);
  assert.equal(calls.filter(([name]) => name === 'beta-tick').length, 1);
  assert.equal(calls.filter(([name]) => name === 'scheduled').length, 1);
  assert.deepEqual(calls.find(([name]) => name === 'beta-tick'), ['beta-tick', env, controller]);
});

test('a failed beta tick is redacted and does not skip the existing production cron', async () => {
  const logs = [], calls = [];
  const worker = createOwnerBetaProductionWorker({
    productionWorker: { fetch() {}, scheduled: () => { calls.push('production'); }, queue() {} },
    createScheduler: () => ({ scheduled: async () => { throw new Error('private database detail'); } }),
    logError: value => logs.push(value),
  });
  await worker.scheduled({}, {}, {});
  assert.deepEqual(calls, ['production']);
  assert.deepEqual(logs, [JSON.stringify({ event: 'owner_beta_cron_tick_failed', code: 'OWNER_BETA_CRON_TICK_FAILED' })]);
});

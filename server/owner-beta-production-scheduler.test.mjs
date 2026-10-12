import test from 'node:test';
import assert from 'node:assert/strict';
import { createOwnerBetaProductionScheduler } from './owner-beta-production-scheduler.mjs';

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

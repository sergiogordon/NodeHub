import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import { privateKeyToAccount } from 'viem/accounts';
import { createBffRequestHandler } from './bff.mjs';
import { runNodeHandler } from './runtime/http-bridge.mjs';
import { createSqliteD1 } from './storage/d1-sqlite-shim.mjs';
import { readMigrationSql } from './storage/migration-fixtures.mjs';
import { d1ReadyHarness, openWalletPass, START } from './test-fixtures/license-pass-burst.mjs';

const ORIGIN = 'http://localhost:5173';

test('owner bulk create route sends a coordinated fake RPC and replays without exposing codes', async t => {
  const logs = [];
  t.mock.method(console, 'log', (...args) => logs.push(args));
  t.mock.method(console, 'info', (...args) => logs.push(args));
  t.mock.method(console, 'error', (...args) => logs.push(args));
  const db = createSqliteD1(); t.after(() => db.close()); db.exec(readMigrationSql());
  const account = privateKeyToAccount(`0x${randomBytes(32).toString('hex')}`), wallet = account.address.toLowerCase(), subject = 'synthetic-create-owner';
  const env = { DB: db, NODEHUB_STORAGE_KEY: randomBytes(32).toString('hex'), NODE_ENV: 'development', BFF_MODE: 'live', UNETWORK_ALLOWED_ORIGINS: ORIGIN,
    NODEHUB_LICENSE_PASS_ADMIN_TOOLS_ENABLED: '1', NODEHUB_LICENSE_PASS_BULK_ENABLED: '1', NODEHUB_LICENSE_PASS_BULK_RPC_ENABLED: '1',
    NODEHUB_LICENSE_PASS_ISSUING: '1', NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: '1', NODEHUB_LICENSE_PASS_CREATE_HARDENING: '1',
    NODEHUB_LICENSE_PASS_EXISTING_CODES_ONLY: '0', NODEHUB_GROK_LICENSE_PASS_READY_POOL: '1', UNETWORK_LIVE_MUTATIONS: '1' };
  const leases = new Map(), bulkCalls = [];
  const upstreamFetch = async (input, options) => {
    const url = new URL(input);
    if (url.searchParams.has('grant_type')) return Response.json({ access_token: 'synthetic-session', refresh_token: 'synthetic-refresh', expires_in: 3600, token_type: 'bearer', user: { id: subject } });
    if (url.pathname.endsWith('/user')) return Response.json({ id: subject, identities: [{ id: `web3:ethereum:${wallet}`, provider: 'web3', user_id: subject, identity_data: { sub: `web3:ethereum:${wallet}` } }] });
    if (url.pathname.endsWith('licenses_get_licenses')) {
      const id = JSON.parse(options.body).licenseId;
      return Response.json([{ id, ownerWalletAddress: wallet, isBound: false, isLeased: false, leaseState: 'not_leased', leaseFrom: null, leaseTo: null,
        flagged: false, inTransit: false, deviceId: null }]);
    }
    if (url.pathname.endsWith('get_lease_id_by_license')) return Response.json(leases.get(JSON.parse(options.body).licenseid) ?? null);
    if (url.pathname.endsWith('licenses_save_license_settings')) return Response.json(true);
    if (url.pathname.endsWith('licenses_bulk_create_license_leases')) {
      const body = JSON.parse(options.body); bulkCalls.push(body.license_ids);
      const startAt = new Date().toISOString(), endAt = new Date(Date.now() + body.durationMonths * 365.25 / 12 * 86400000).toISOString();
      return Response.json(body.license_ids.map(id => {
        const leaseCode = `synthetic-private-code-${id}`;
        leases.set(id, { licenseId: id, leaseCode, startAt, endAt, sharePercentage: body.sharePercentage, minUptimePercentage: body.minUptimePercentage });
        return { license_id: id, success: true, lease_id: leaseCode, error: null };
      }));
    }
    throw new Error('UNEXPECTED_FAKE_PROVIDER_REQUEST');
  };
  const handler = createBffRequestHandler({ env, upstreamFetch });
  const call = (path, body, cookie = '') => runNodeHandler(handler, new Request(ORIGIN + path, { method: 'POST',
    headers: { host: 'localhost:5173', origin: ORIGIN, 'content-type': 'application/json', cookie }, body: JSON.stringify(body) }));
  const challengeResponse = await call('/api/auth/challenge', { address: account.address, chainId: 1 });
  const challenge = await challengeResponse.json();
  const verified = await call('/api/auth/verify', { message: challenge.message, signature: await account.signMessage({ message: challenge.message }) }, challengeResponse.headers.getSetCookie()[0].split(';')[0]);
  assert.equal(verified.status, 200);
  const cookie = verified.headers.getSetCookie()[0].split(';')[0];
  const tenantId = (await db.prepare('SELECT account_id FROM organization_members WHERE subject_id = ?').bind(subject).first()).account_id;
  const h = d1ReadyHarness({ dbOverride: db, preMigrated: true, storageKey: env.NODEHUB_STORAGE_KEY, tenantId, ownerSubjectId: subject, ownerWallet: wallet, licenseCount: 2 });
  h.advance(Date.now() - START);
  const pass = await openWalletPass(h.feature, { tenantId, inventoryLimit: 2 });
  await h.feature.setReadyLeaseLimitAutomation({ tenantId, widgetName: pass.widget.name, readyLeaseLimit: 2, expectedRevision: pass.widget.revision });
  const ids = (await h.store.listPool(tenantId, { widgetId: pass.widget.widgetId, limit: 10 })).map(row => row.licenseId);
  const body = { ids, widgetId: pass.widget.widgetId, idempotencyKey: 'synthetic-create-batch-route', dryRun: false };
  const response = await call('/api/license-pass/admin/bulk-create', body, cookie), text = await response.text();
  assert.equal(response.status, 200, text);
  assert.deepEqual(JSON.parse(text).results, ids.map(id => ({ id, status: 'created' })));
  assert.deepEqual(bulkCalls.map(group => [...group].sort()), [[...ids].sort()]);
  assert.equal(text.includes('synthetic-private-code'), false);
  const replay = await call('/api/license-pass/admin/bulk-create', body, cookie);
  assert.deepEqual((await replay.json()).results, ids.map(id => ({ id, status: 'created' })));
  assert.equal(bulkCalls.length, 1);
  assert.equal(JSON.stringify(logs).includes('synthetic-private-code'), false);
});

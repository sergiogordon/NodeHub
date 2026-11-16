import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import { privateKeyToAccount } from 'viem/accounts';
import { createBffRequestHandler } from './bff.mjs';
import { runNodeHandler } from './runtime/http-bridge.mjs';
import { createSqliteD1 } from './storage/d1-sqlite-shim.mjs';
import { readMigrationSql } from './storage/migration-fixtures.mjs';
import { d1ReadyHarness, openWalletPass, SITE, START } from './test-fixtures/license-pass-burst.mjs';

const ORIGIN = 'http://localhost:5173';

test('operator bulk revoke route executes once with fake provider and replays its audited result', async t => {
  t.mock.method(console, 'log', () => {});
  const db = createSqliteD1(); t.after(() => db.close()); db.exec(readMigrationSql());
  const account = privateKeyToAccount(`0x${randomBytes(32).toString('hex')}`), wallet = account.address.toLowerCase();
  const subject = 'synthetic-bulk-owner', credential = 'synthetic-bulk-revoke-capability';
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(credential))), byte => byte.toString(16).padStart(2, '0')).join('');
  const env = { DB: db, NODEHUB_STORAGE_KEY: randomBytes(32).toString('hex'), NODE_ENV: 'development', BFF_MODE: 'live',
    UNETWORK_ALLOWED_ORIGINS: ORIGIN, UNETWORK_LIVE_MUTATIONS: '1', NODEHUB_LICENSE_PASS_OPERATOR_REVOKE_ENABLED: '1',
    NODEHUB_OPERATOR_REVOKE_TOKEN_SHA256: hash, NODEHUB_LICENSE_PASS_REVOKE_ENABLED: '1', NODEHUB_LICENSE_PASS_BULK_ENABLED: '1',
    NODEHUB_LICENSE_PASS_BULK_RPC_ENABLED: '1', NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: '1' };
  const leases = new Map(), ended = new Set();
  let endCalls = 0, licenseIds = [];
  const upstreamFetch = async (input, options) => {
    const url = new URL(input);
    if (url.searchParams.has('grant_type')) return Response.json({ access_token: 'synthetic-session', refresh_token: 'synthetic-refresh', expires_in: 3600, token_type: 'bearer', user: { id: subject } });
    if (url.pathname.endsWith('/user')) return Response.json({ id: subject, identities: [{ id: `web3:ethereum:${wallet}`, provider: 'web3', user_id: subject, identity_data: { sub: `web3:ethereum:${wallet}` } }] });
    if (url.pathname.endsWith('licenses_get_licenses')) {
      const id = JSON.parse(options.body).licenseId, lease = leases.get(id);
      return Response.json([{ id, ownerWalletAddress: wallet, isBound: false,
        isLeased: false, leaseState: 'not_leased', leaseFrom: lease?.startAt ?? null, leaseTo: ended.has(id) ? new Date(Date.now() - 1000).toISOString() : lease?.endAt,
        flagged: false, inTransit: false, deviceId: null }]);
    }
    if (url.pathname.endsWith('get_lease_id_by_license')) return Response.json(leases.get(JSON.parse(options.body).licenseid) ?? null);
    if (url.pathname.endsWith('licenses_bulk_end_license_leases')) {
      const body = JSON.parse(options.body); assert.deepEqual([...body.license_ids].sort(), licenseIds);
      endCalls++;
      for (const id of licenseIds) { leases.delete(id); ended.add(id); }
      return Response.json(licenseIds.map(license_id => ({ license_id, success: true, error: null })));
    }
    throw new Error('UNEXPECTED_FAKE_PROVIDER_REQUEST');
  };
  const handler = createBffRequestHandler({ env, upstreamFetch });
  const call = (path, body, headers = {}) => runNodeHandler(handler, new Request(ORIGIN + path, { method: 'POST',
    headers: { host: 'localhost:5173', origin: ORIGIN, 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }));
  const challengeResponse = await call('/api/auth/challenge', { address: account.address, chainId: 1 });
  const challenge = await challengeResponse.json();
  const verified = await call('/api/auth/verify', { message: challenge.message, signature: await account.signMessage({ message: challenge.message }) },
    { cookie: challengeResponse.headers.getSetCookie()[0].split(';')[0] });
  assert.equal(verified.status, 200);
  const tenantId = (await db.prepare('SELECT account_id FROM organization_members WHERE subject_id = ?').bind(subject).first()).account_id;
  const h = d1ReadyHarness({ dbOverride: db, preMigrated: true, storageKey: env.NODEHUB_STORAGE_KEY, tenantId, ownerSubjectId: subject, ownerWallet: wallet, licenseCount: 2 });
  h.advance(Date.now() - START);
  const pass = await openWalletPass(h.feature, { tenantId, inventoryLimit: 2 });
  await h.feature.setReadyLeaseLimitAutomation({ tenantId, widgetName: pass.widget.name, readyLeaseLimit: 2, expectedRevision: pass.widget.revision });
  const config = await h.store.readConfigByWidget(pass.widget.widgetId), entries = await h.store.listPool(tenantId, { widgetId: pass.widget.widgetId, limit: 10 });
  for (const [index, entry] of entries.entries()) {
    const licenseId = entry.licenseId;
    const lease = { licenseId, leaseCode: `synthetic-private-lease-${index}`, startAt: new Date(h.now()).toISOString(), endAt: new Date(h.now() + 365.25 * 86400000).toISOString(), sharePercentage: 45, minUptimePercentage: 50 };
    leases.set(licenseId, lease);
    assert.equal(await h.store.importReadyLease({ tenantId, widgetId: pass.widget.widgetId, entryId: entry.entryId, licenseId, leaseCode: lease.leaseCode,
      leaseStartAt: lease.startAt, leaseEndAt: lease.endAt, sharePercentage: 45, minUptimePercentage: 50, durationMonths: 12, marketplaceOn: false, verifiedAt: lease.startAt }), true);
  }
  for (let index = 0; index < entries.length; index++) {
    const requestKey = `${String(index + 1).padStart(8, '0')}-1111-4111-8111-111111111111`, email = `synthetic-${index}@example.invalid`;
    h.admissions.set(requestKey, { email, tenantId, widgetId: pass.widget.widgetId, tokenHash: config.tokenHash });
    await h.feature.request({ widgetId: pass.widget.widgetId, token: pass.token, requestKey, email }, { origin: SITE, clientKey: 'synthetic' });
  }
  licenseIds = (await db.prepare('SELECT license_id FROM license_pass_reservations ORDER BY license_id').all()).results.map(row => row.license_id);
  let clock = Date.now(); const realSetTimeout = globalThis.setTimeout;
  t.mock.method(Date, 'now', () => clock);
  t.mock.method(globalThis, 'setTimeout', (callback, delay, ...args) => {
    if (delay >= 30000 && delay <= 35000) { clock += delay; return realSetTimeout(callback, 0, ...args); }
    return realSetTimeout(callback, delay, ...args);
  });
  const body = { ids: licenseIds, reason: 'ADMIN', idempotencyKey: 'synthetic-bulk-revoke-route', dryRun: false };
  const headers = { authorization: `Bearer ${credential}` };
  const response = await call('/api/operator/license-pass/bulk-revoke', body, headers);
  const text = await response.text();
  assert.equal(response.status, 200, text);
  assert.deepEqual(JSON.parse(text).results, licenseIds.map(id => ({ id, status: 'revoked' })));
  assert.equal(text.includes('synthetic-private-lease'), false);
  const replay = await call('/api/operator/license-pass/bulk-revoke', body, headers);
  assert.deepEqual((await replay.json()).results, licenseIds.map(id => ({ id, status: 'revoked' })));
  assert.equal(endCalls, 1);
  const audit = (await db.prepare('SELECT status FROM license_pass_bulk_item_audit ORDER BY rowid').all()).results;
  assert.deepEqual(audit.map(row => row.status), ['revoked', 'revoked', 'revoked', 'revoked']);
});

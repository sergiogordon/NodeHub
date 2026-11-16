import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveBoundOperatorBulkTargets } from './license-pass-operator-bulk-bind-targets.mjs';
const wallet = '0x1111111111111111111111111111111111111111';
const session = { tenantId: 'tenant', subjectId: 'owner', walletAddress: wallet, accessToken: 'synthetic' };
function fixture() {
  const calls = [];
  const args = { action: 'create', ids: ['a', 'b'], tenantId: 'tenant', subjectId: 'owner', walletAddress: wallet,
    store: { listPool: async () => ['a', 'b'].map(licenseId => ({ tenantId: 'tenant', ownerSubjectId: 'owner', ownerWalletAddress: wallet, licenseId, state: 'available' })),
      listReadyCreateCooldownLicenseIds: async (_tenant, { licenseIds }) => licenseIds[0] === 'b' ? ['b'] : [] },
    getProviderSession: async () => session,
    readLicensePassBulkTarget: async (_s, id) => { calls.push(['row', id]); return { id, ownerWalletAddress: wallet, isLeased: false, isBound: false, flagged: false, inTransit: false, leaseState: 'not_leased' }; },
    readLeaseCode: async (_s, id, options) => { calls.push(['lease', id, options]); return null; }, now: () => 0 };
  return { args, calls };
}
test('bound resolution uses strict per-license reads and excludes cooldown', async () => {
  const { args, calls } = fixture();
  const result = await resolveBoundOperatorBulkTargets(args);
  assert.deepEqual(result.map(row => row.status), ['eligible', 'skipped']);
  assert.equal(result[1].reason, 'local_ineligible');
  assert.deepEqual(calls.filter(row => row[0] === 'row').map(row => row[1]), ['a', 'b']);
  assert.ok(calls.filter(row => row[0] === 'lease').every(row => row[2].requireJsonBody && row[2].requireLiteralNull));
});
test('bound resolution refuses mismatched provider sessions and ambiguous rows', async () => {
  const { args } = fixture();
  args.getProviderSession = async () => ({ ...session, tenantId: 'other' });
  assert.ok((await resolveBoundOperatorBulkTargets(args)).every(row => row.reason === 'read_unavailable'));
  args.getProviderSession = async () => session;
  args.readLicensePassBulkTarget = async () => { throw new Error('ambiguous'); };
  assert.equal((await resolveBoundOperatorBulkTargets(args))[0].reason, 'read_unavailable');
});

test('live adapter makes point reads only and leaves missing facts unknown', async () => {
  const { createLiveData } = await import('./live-data.mjs');
  const paths = [];
  const live = createLiveData({ request: async path => {
    paths.push(path);
    if (path.endsWith('licenses_get_licenses')) return [{ id: 'a', ownerWalletAddress: wallet, flagged: false, isLeased: false, isBound: false }];
    throw new Error('unexpected provider call');
  } });
  const row = await live.readLicensePassBulkTarget(session, 'a');
  assert.equal(row.inTransit, null);
  assert.equal(paths.length, 1);
  assert.ok(paths[0].endsWith('licenses_get_licenses'));
  await assert.rejects(() => live.readLicensePassBulkTarget(session, 'different'));
});

test('issuer point-only validation never falls back to the account catalog', async () => {
  const { createLiveData } = await import('./live-data.mjs');
  const paths = [];
  const live = createLiveData({ request: async path => {
    paths.push(path);
    if (path.endsWith('licenses_get_licenses')) return [{ id: 'a', ownerWalletAddress: wallet, isLeased: false, isBound: false }];
    throw new Error('unexpected provider call');
  } });
  const result = await live.validateLicensePassSelection(session, { licenseId: 'a', ownerWalletAddress: wallet, includeWalletSettings: false, pointOnly: true });
  assert.equal(result.target.flagged, null);
  assert.equal(result.target.inTransit, null);
  assert.equal(paths.length, 1);
});

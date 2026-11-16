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
    readOwnedLicenses: async (_s, ids) => { calls.push(['row', ids]); return [{ id: ids[0], ownerWalletAddress: wallet, isLeased: false, isBound: false, flagged: false, inTransit: false, leaseState: 'not_leased' }]; },
    readLeaseCode: async (_s, id, options) => { calls.push(['lease', id, options]); return null; }, now: () => 0 };
  return { args, calls };
}
test('bound resolution uses strict per-license reads and excludes cooldown', async () => {
  const { args, calls } = fixture();
  const result = await resolveBoundOperatorBulkTargets(args);
  assert.deepEqual(result.map(row => row.status), ['eligible', 'skipped']);
  assert.equal(result[1].reason, 'local_ineligible');
  assert.deepEqual(calls.filter(row => row[0] === 'row').map(row => row[1]), [['a'], ['b']]);
  assert.ok(calls.filter(row => row[0] === 'lease').every(row => row[2].requireJsonBody && row[2].requireLiteralNull));
});
test('bound resolution refuses mismatched provider sessions and ambiguous rows', async () => {
  const { args } = fixture();
  args.getProviderSession = async () => ({ ...session, tenantId: 'other' });
  assert.ok((await resolveBoundOperatorBulkTargets(args)).every(row => row.reason === 'read_unavailable'));
  args.getProviderSession = async () => session;
  args.readOwnedLicenses = async (_s, [id]) => [{ id }, { id }];
  assert.equal((await resolveBoundOperatorBulkTargets(args))[0].reason, 'not_owned');
});

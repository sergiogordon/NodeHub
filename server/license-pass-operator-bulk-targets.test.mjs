import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveOperatorBulkTargets } from './license-pass-operator-bulk-targets.mjs';

const wallet = '0x1111111111111111111111111111111111111111';
const row = id => ({ id, ownerWalletAddress: wallet, flagged: false, inTransit: false, isBound: false, isLeased: false, leaseState: 'not_leased' });

test('create resolves each explicit target through fresh point reads and excludes unsafe rows', async () => {
  const calls = [];
  const result = await resolveOperatorBulkTargets({ action: 'create', ids: ['ok', 'flagged', 'pending', 'held', 'cooldown', 'missing', 'ok'], ownerWalletAddress: wallet,
    readLocal: async id => ({ state: id === 'cooldown' ? 'cooldown' : 'available' }),
    readOwnedRow: async id => { calls.push(['row', id]); return id === 'missing' ? null : { ...row(id), ...(id === 'flagged' ? { flagged: true } : {}), ...(id === 'pending' ? { leaseState: 'awaiting_claim' } : {}), ...(id === 'held' ? { leaseUserId: 'holder' } : {}) }; },
    readLease: async id => { calls.push(['lease', id]); return null; },
  });
  assert.deepEqual(result.map(x => x.status), ['eligible', 'skipped', 'skipped', 'skipped', 'skipped', 'skipped', 'skipped']);
  assert.equal(result[1].reason, 'ineligible');
  assert.equal(result[6].reason, 'duplicate');
  assert.equal(calls.length, 12);
});

test('revoke resolves leads to owned licenses without returning provider lease data', async () => {
  const result = await resolveOperatorBulkTargets({ action: 'revoke', targetKind: 'lead', ids: ['lead', 'unknown'], ownerWalletAddress: wallet,
    resolveLead: async id => id === 'lead' ? 'license' : null,
    readLocal: async () => ({ state: 'assigned' }), readOwnedRow: async id => row(id),
    readLease: async () => ({ opaque: 'private' }),
  });
  assert.deepEqual(result, [{ id: 'lead', licenseId: 'license', status: 'eligible' }, { id: 'unknown', status: 'skipped', reason: 'not_found' }]);
});

test('failed and ambiguous reads fail closed', async () => {
  const result = await resolveOperatorBulkTargets({ action: 'create', ids: ['throw', 'undefined'], ownerWalletAddress: wallet,
    readLocal: async () => ({ state: 'available' }), readOwnedRow: async id => row(id),
    readLease: async id => { if (id === 'throw') throw new Error('failed'); return undefined; },
  });
  assert.deepEqual(result.map(x => x.reason), ['read_unavailable', 'ineligible']);
});

 test('revoke excludes awaiting claim and duplicate resolved licenses', async () => {
  const result = await resolveOperatorBulkTargets({ action: 'revoke', targetKind: 'lead', ids: ['one', 'two', 'three'], ownerWalletAddress: wallet,
    resolveLead: async id => id === 'three' ? 'pending' : 'same',
    readLocal: async () => ({ state: 'assigned' }),
    readOwnedRow: async id => ({ ...row(id), ...(id === 'pending' ? { leaseState: 'awaiting_claim' } : {}) }),
    readLease: async () => ({ present: true }),
  });
  assert.deepEqual(result.map(x => x.status), ['eligible', 'skipped', 'skipped']);
  assert.deepEqual(result.slice(1).map(x => x.reason), ['duplicate', 'ineligible']);
});

test('license targets do not use lead lookup and unknown lease flags fail closed', async () => {
  const result = await resolveOperatorBulkTargets({ action: 'revoke', ids: ['license:one', 'license.two'], ownerWalletAddress: wallet,
    resolveLead: async () => { throw new Error('unexpected'); },
    readLocal: async () => ({ state: 'assigned' }),
    readOwnedRow: async id => ({ ...row(id), ...(id === 'license.two' ? { isLeased: null } : {}) }),
    readLease: async () => ({ present: true }),
  });
  assert.deepEqual(result.map(x => x.status), ['eligible', 'skipped']);
});

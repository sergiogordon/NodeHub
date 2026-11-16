import test from 'node:test';
import assert from 'node:assert/strict';
import { executeAuditedBulkRevokes } from './license-pass-operator-bulk-audited-revoke.mjs';

test('interleaved tenants do not resume a tenant after quarantine fails', async () => {
  const wallets = { a: `0x${'a'.repeat(40)}`, b: `0x${'b'.repeat(40)}` }, calls = [], audit = [];
  const ownerFor = id => id.startsWith('a') ? 'a' : 'b';
  const store = {
    listPool: async tenantId => ['a1', 'a2', 'b1'].filter(id => ownerFor(id) === tenantId)
      .map(id => ({ tenantId, licenseId: id, state: 'assigned', ownerSubjectId: `owner-${tenantId}`, ownerWalletAddress: wallets[tenantId] })),
    listReadyCreateCooldownLicenseIds: async () => [],
  };
  const ledger = { beginAudit: async () => true, reserve: async () => ({ acquired: true }), finish: async () => true,
    finishAudit: async item => { audit.push(item.status); return true; } };
  const results = await executeAuditedBulkRevokes({ env: { NODEHUB_LICENSE_PASS_BULK_ENABLED: '1' }, ids: ['a1', 'b1', 'a2'],
    idempotencyKey: 'synthetic-interleaved-key', reason: 'ADMIN', dryRun: false, ledger, store,
    resolveOwner: async ({ id }) => { const tenantId = ownerFor(id); return { tenantId, subjectId: `owner-${tenantId}`, walletAddress: wallets[tenantId] }; },
    getProviderSession: async tenantId => ({ tenantId, subjectId: `owner-${tenantId}`, walletAddress: wallets[tenantId], accessToken: 'synthetic' }),
    readLicensePassBulkTarget: async (_session, id) => ({ id, ownerWalletAddress: wallets[ownerFor(id)], flagged: false, inTransit: false,
      isBound: false, isLeased: false, leaseState: 'not_leased' }), readLeaseCode: async () => ({}),
    pacedWriteForTenant: async () => async write => write(),
    feature: { operatorRevoke: async ({ licenseId }) => { calls.push(licenseId); return { status: licenseId === 'a1' ? 'unknown_retry' : 'revoked' }; } },
  });
  assert.deepEqual(results, [{ id: 'a1', status: 'unknown_retry' }, { id: 'b1', status: 'revoked' }, { id: 'a2', status: 'skipped', reason: 'quarantine_unavailable' }]);
  assert.deepEqual(calls, ['a1', 'b1']);
  assert.deepEqual(audit, ['unknown_retry', 'revoked', 'skipped']);
});

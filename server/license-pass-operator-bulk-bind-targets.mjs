import { normalizedWalletAddress } from './license-pass-policy.mjs';
import { resolveOperatorBulkTargets } from './license-pass-operator-bulk-targets.mjs';

// Identity must come from the authenticated owner or the operator's resolved
// reservation, never from the submitted request. The mutation path must
// repeat all checks while holding its durable per-item lock.
export async function resolveBoundOperatorBulkTargets({ action, ids, targetKind = 'license', tenantId, subjectId, walletAddress,
  store, getProviderSession, readOwnedLicenses, readLeaseCode, now = Date.now } = {}) {
  const wallet = normalizedWalletAddress(walletAddress);
  if (!tenantId || !subjectId || !wallet || !store || typeof getProviderSession !== 'function'
    || typeof readOwnedLicenses !== 'function' || typeof readLeaseCode !== 'function'
    || typeof store.listPool !== 'function' || typeof store.listReadyCreateCooldownLicenseIds !== 'function') {
    throw new TypeError('BULK_TARGET_BINDING_UNAVAILABLE');
  }
  const session = async () => {
    const value = await getProviderSession(tenantId);
    if (value?.tenantId !== tenantId || value.subjectId !== subjectId || normalizedWalletAddress(value.walletAddress) !== wallet
      || typeof value.accessToken !== 'string' || !value.accessToken) throw new Error('BULK_OWNER_UNVERIFIED');
    return value;
  };
  return resolveOperatorBulkTargets({ action, ids, targetKind, ownerWalletAddress: wallet,
    resolveLead: async leadId => {
      if (typeof store.resolveOperatorRevoke !== 'function' || typeof store.readReservationByIdForTenant !== 'function') throw new Error('BULK_LOOKUP_UNAVAILABLE');
      const found = await store.resolveOperatorRevoke({ leadId });
      if (!found || found.tenantId !== tenantId) return null;
      const reservation = await store.readReservationByIdForTenant({ tenantId, reservationId: found.reservationId });
      return reservation?.licenseId ?? null;
    },
    readLocal: async licenseId => {
      const [rows, cooldown] = await Promise.all([
        store.listPool(tenantId, { limit: 10000 }),
        store.listReadyCreateCooldownLicenseIds(tenantId, { licenseIds: [licenseId], nowAt: new Date(now()).toISOString() }),
      ]);
      if (!Array.isArray(rows) || !Array.isArray(cooldown)) throw new Error('BULK_STORAGE_UNAVAILABLE');
      if (cooldown.includes(licenseId)) return { state: 'cooldown' };
      const matches = rows.filter(row => row?.tenantId === tenantId && row.licenseId === licenseId);
      return matches.length === 1 && matches[0].ownerSubjectId === subjectId
        && normalizedWalletAddress(matches[0].ownerWalletAddress) === wallet ? matches[0] : null;
    },
    readOwnedRow: async licenseId => {
      const rows = await readOwnedLicenses(await session(), [licenseId], { timeoutMs: 2500, requireRawRevokeFields: true });
      if (!Array.isArray(rows)) throw new Error('BULK_READ_UNAVAILABLE');
      const matches = rows.filter(row => row?.id === licenseId);
      return matches.length === 1 ? matches[0] : null;
    },
    readLease: async licenseId => readLeaseCode(await session(), licenseId, { timeoutMs: 2500, requireJsonBody: true, requireLiteralNull: true }),
  });
}

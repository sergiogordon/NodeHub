import { ProviderError } from './provider-http.mjs';
import { validatedPassTerms, normalizedWalletAddress } from './license-pass-policy.mjs';

// Live contract observed in local Comet, 2026-10-25: exactly three licenses.
// A successful HTTP response is an array of per-license outcomes, not a batch
// success flag. No retry is implemented here or authorized by a response error.
export const LICENSE_PASS_BULK_MAX = 3;
export const LICENSE_PASS_BULK_COMMAND = Object.freeze({
  path: '/rest/v1/rpc/licenses_bulk_create_license_leases', method: 'POST',
});
export const LICENSE_PASS_BULK_END_COMMAND = Object.freeze({
  path: '/rest/v1/rpc/licenses_bulk_end_license_leases', method: 'POST',
});
const CODE = /^[^\x00-\x1f\x7f]{1,256}$/;
const ID = /^[A-Za-z0-9_-]{1,128}$/;

export function bulkReadyTenantEnabled(env, tenantId) {
  return typeof tenantId === 'string' && String(env.NODEHUB_LICENSE_PASS_BULK_TENANTS ?? '')
    .split(',').map(value => value.trim()).filter(Boolean).includes(tenantId);
}

export function buildBulkLeaseBody(licenseIds, selection) {
  if (!Array.isArray(licenseIds) || !licenseIds.length || licenseIds.length > LICENSE_PASS_BULK_MAX
    || new Set(licenseIds).size !== licenseIds.length || licenseIds.some(id => typeof id !== 'string' || !ID.test(id))) {
    throw new ProviderError('LICENSE_PASS_BULK_TARGET_INVALID', 400);
  }
  const t = validatedPassTerms(selection);
  return { license_ids: [...licenseIds], sharePercentage: t.sharePercentage,
    minUptimePercentage: t.minUptimePercentage, durationMonths: t.durationMonths,
    leaseDefaultSharePercentage: t.sharePercentage, leaseDefaultMinUptimePercentage: t.minUptimePercentage,
    leaseDefaultDurationMonths: t.durationMonths, marketplaceOn: t.marketplaceOn };
}

export function assertFreshBulkTarget(row, licenseId, ownerWalletAddress) {
  if (!row || row.id !== licenseId || normalizedWalletAddress(row.ownerWalletAddress) !== normalizedWalletAddress(ownerWalletAddress)
    || row.isLeased !== false || row.isBound !== false || row.flagged !== false || row.inTransit !== false
    || row.revoked === true || row.leaseId || row.leaseUserId || row.deviceId
    || row.leaseFrom !== null || row.leaseTo !== null || row.activationStartAt || row.activationEndAt) {
    throw new ProviderError('LICENSE_PASS_BULK_TARGET_NOT_FRESH', 409);
  }
}

export function classifyBulkResponse(value, ids) {
  const unknown = () => ids.map(licenseId => ({ licenseId, outcome: 'unknown', code: null, reason: 'LICENSE_PASS_BULK_RESPONSE_INVALID' }));
  if (!Array.isArray(value) || value.length > ids.length) return unknown();
  const rows = new Map();
  const codes = new Set();
  for (const row of value) {
    if (!row || !ids.includes(row.license_id) || rows.has(row.license_id)
      || typeof row.success !== 'boolean') return unknown();
    rows.set(row.license_id, row);
    if (typeof row.lease_id === 'string') {
      if (codes.has(row.lease_id)) return unknown();
      codes.add(row.lease_id);
    }
  }
  return ids.map(licenseId => {
    const row = rows.get(licenseId);
    if (!row) return { licenseId, outcome: 'missing', code: null, reason: 'LICENSE_PASS_BULK_RESULT_MISSING' };
    if (row.success === false && row.lease_id == null) return { licenseId, outcome: 'error', code: null, reason: 'LICENSE_PASS_BULK_ITEM_REJECTED' };
    if (row.success === true && row.error == null && typeof row.lease_id === 'string' && CODE.test(row.lease_id)) {
      return { licenseId, outcome: 'success', code: row.lease_id, reason: null };
    }
    return { licenseId, outcome: 'unknown', code: null, reason: 'LICENSE_PASS_BULK_RESPONSE_INVALID' };
  });
}

// Source-observed shape only; a success still requires the safe revoke
// path's independent readbacks before it may release local inventory.
export function classifyBulkEndResponse(value, ids) {
  const unknown = () => ids.map(licenseId => ({ licenseId, outcome: 'unknown' }));
  if (!Array.isArray(value) || value.length > ids.length) return unknown();
  const rows = new Map();
  for (const row of value) {
    if (!row || !ids.includes(row.license_id) || rows.has(row.license_id)
      || typeof row.success !== 'boolean') return unknown();
    rows.set(row.license_id, row);
  }
  return ids.map(licenseId => {
    const row = rows.get(licenseId);
    return { licenseId, outcome: !row ? 'missing' : row.success === true && row.error == null
      ? 'success' : row.success === false ? 'error' : 'unknown' };
  });
}

export function verifyBulkLeaseReadback(value, { licenseId, terms, egressAt, nowMs, expectedCode }) {
  const start = Date.parse(value?.startAt), end = Date.parse(value?.endAt), egress = Date.parse(egressAt);
  if (!value || (value.licenseId !== undefined && value.licenseId !== licenseId)
    || typeof value.leaseCode !== 'string' || !CODE.test(value.leaseCode)
    || (expectedCode !== undefined && value.leaseCode !== expectedCode)
    || !Number.isFinite(egress) || !Number.isFinite(start) || !Number.isFinite(end)
    || start < egress - 5000 || start > nowMs || start > egress + 20_000 || end <= nowMs
    || value.sharePercentage !== terms.sharePercentage || value.minUptimePercentage !== terms.minUptimePercentage
    || Math.abs(end - start - terms.durationMonths * 365.25 / 12 * 86400000) > 3.5 * 86400000) {
    throw new ProviderError('LEASE_CODE_READBACK_MISMATCH', 502);
  }
  return { code: value.leaseCode, startAt: new Date(start).toISOString(), endAt: new Date(end).toISOString(),
    sharePercentage: value.sharePercentage, minUptimePercentage: value.minUptimePercentage };
}

export function verifyBulkLeaseSettings(target, terms) {
  const settings = target?.leaseSettings;
  if (!settings || settings.sharePercentage !== terms.sharePercentage || settings.durationMonths !== terms.durationMonths
    || settings.minUptimePercentage !== terms.minUptimePercentage || settings.marketplaceOn !== terms.marketplaceOn) {
    throw new ProviderError('LEASE_CODE_READBACK_MISMATCH',502);
  }
}

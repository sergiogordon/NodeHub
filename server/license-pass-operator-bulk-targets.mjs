import { deriveLicenseLeaseState } from "./license-pass-provider.mjs";
import { normalizedWalletAddress } from "./license-pass-policy.mjs";

// These callbacks must perform fresh, owner-scoped point reads. The lease read
// must reject an empty HTTP body and return null only for literal JSON null.
// This resolver does not grant a write: the executor must revalidate under its
// durable mutation lock immediately before dispatch.
export async function resolveOperatorBulkTargets({ action, ids, targetKind = "license", ownerWalletAddress, resolveLead, readLocal,
  readOwnedRow, readLease } = {}) {
  if (!['create', 'revoke'].includes(action) || !Array.isArray(ids)
    || !['license', 'lead'].includes(targetKind) || (targetKind === 'lead' && (action !== 'revoke' || typeof resolveLead !== 'function'))
    || typeof readLocal !== 'function' || typeof readOwnedRow !== 'function' || typeof readLease !== 'function') {
    throw new TypeError('BULK_TARGET_INPUT_INVALID');
  }
  const owner = normalizedWalletAddress(ownerWalletAddress);
  if (!owner) throw new TypeError('BULK_OWNER_INVALID');
  const seen = new Set();
  const seenLicenses = new Set();
  const results = [];
  for (const id of ids) {
    const skip = reason => results.push({ id, status: 'skipped', reason });
    if (typeof id !== 'string' || !/^[A-Za-z0-9_.:-]{1,128}$/.test(id)) { skip('invalid_id'); continue; }
    if (seen.has(id)) { skip('duplicate'); continue; }
    seen.add(id);
    let licenseId = id, local, row, lease;
    try {
      if (targetKind === 'lead') licenseId = await resolveLead(id);
      if (typeof licenseId !== 'string' || !/^[A-Za-z0-9_.:-]{1,128}$/.test(licenseId)) { skip('not_found'); continue; }
      if (seenLicenses.has(licenseId)) { skip('duplicate'); continue; }
      seenLicenses.add(licenseId);
      local = await readLocal(licenseId);
      row = await readOwnedRow(licenseId);
      lease = await readLease(licenseId);
    } catch { skip('read_unavailable'); continue; }
    if (!local || (action === 'create' ? local.state !== 'available' : local.state !== 'assigned')) { skip('local_ineligible'); continue; }
    if (!row || row.id !== licenseId || normalizedWalletAddress(row.ownerWalletAddress) !== owner) { skip('not_owned'); continue; }
    if (row.flagged !== false || row.inTransit !== false || row.isBound !== false || typeof row.isLeased !== 'boolean' || row.leaseState === 'awaiting_claim' || row.leaseUserId || row.nodeId || row.deviceId) { skip('ineligible'); continue; }
    if (action === 'create') {
      if (lease !== null || row.isLeased !== false || deriveLicenseLeaseState(row) !== 'not_leased') { skip('ineligible'); continue; }
    } else if (!lease || typeof lease !== 'object' || Array.isArray(lease)) { skip('ineligible'); continue; }
    // Provider lease data may contain a code; never return it to callers.
    results.push({ id, licenseId, status: 'eligible' });
  }
  return results;
}

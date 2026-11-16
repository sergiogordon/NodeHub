// This runner is deliberately independent of HTTP routes. The bound single
// operation must use the existing hardened issuer or safe revoke, acquire its
// durable per-item fence, revalidate immediately before dispatch, and send
// every provider write through pacedWrite. It returns only confirmed outcomes.
export function operatorBulkBatchSize(env = {}) {
  const raw = env.NODEHUB_LICENSE_PASS_BULK_BATCH_SIZE;
  if (typeof raw !== 'string' || !/^[1-9][0-9]*$/.test(raw)) return 10;
  return Math.min(10, Number(raw) || 10);
}

export async function executeOperatorBulkSingles({ env = {}, action, targets, runSingle, quarantine, pacedWrite } = {}) {
  if (!['create', 'revoke'].includes(action) || !Array.isArray(targets)
    || typeof runSingle !== 'function' || typeof quarantine !== 'function' || typeof pacedWrite !== 'function') {
    throw new TypeError('BULK_EXECUTOR_INVALID');
  }
  if (env.NODEHUB_LICENSE_PASS_BULK_ENABLED !== '1') {
    return targets.map(({ id }) => ({ id, status: 'refused', reason: 'bulk_disabled' }));
  }
  const output = [];
  let halted = false;
  const batchSize = operatorBulkBatchSize(env);
  for (let start = 0; start < targets.length; start += batchSize) {
    for (const target of targets.slice(start, start + batchSize)) {
      if (target?.status !== 'eligible') {
        output.push({ id: target?.id, status: 'skipped', reason: target?.reason ?? 'ineligible' });
        continue;
      }
      if (halted) { output.push({ id: target.id, status: 'skipped', reason: 'quarantine_unavailable' }); continue; }
      let outcome;
      try { outcome = await runSingle({ action, licenseId: target.licenseId, pacedWrite }); }
      catch { outcome = null; }
      if (outcome?.status === (action === 'create' ? 'created' : 'revoked')) {
        output.push({ id: target.id, status: outcome.status });
      } else if (outcome?.status === 'refused' && outcome?.httpStatus !== 429 && outcome?.code !== 'PROVIDER_HTTP_429') {
        output.push({ id: target.id, status: 'refused' });
      } else {
        // A write may have landed even when the response was lost. Never retry
        // it here or expose provider response data in the result.
        try { if (await quarantine({ action, licenseId: target.licenseId }) !== true) halted = true; }
        catch { halted = true; }
        output.push({ id: target.id, status: 'unknown_retry' });
      }
    }
  }
  return output;
}

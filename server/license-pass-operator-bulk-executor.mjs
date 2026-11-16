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

// The supplied factory coordinates one tenant's lock-owning operations. Each
// item signals an early exit so its peers can dispatch without it. Small groups
// respect the create RPC contract and leave time for revoke confirmation.
export async function executeOperatorBulkCoordinated({ env = {}, action, targets, runSingle, quarantine, pacedWrite, batchFactory } = {}) {
  if (!['create', 'revoke'].includes(action) || !Array.isArray(targets) || typeof runSingle !== 'function'
    || typeof quarantine !== 'function' || typeof pacedWrite !== 'function' || typeof batchFactory !== 'function') throw new TypeError('BULK_EXECUTOR_INVALID');
  if (env.NODEHUB_LICENSE_PASS_BULK_ENABLED !== '1') return targets.map(({ id }) => ({ id, status: 'refused', reason: 'bulk_disabled' }));
  const output = [], size = Math.min(3, operatorBulkBatchSize(env));
  let halted = false;
  for (let start = 0; start < targets.length; start += size) {
    const haltedBeforeGroup = halted;
    const group = targets.slice(start, start + size), eligible = group.filter(item => item?.status === 'eligible');
    let outcomes = new Map();
    if (!halted && eligible.length) {
      let batch;
      try { batch = batchFactory({ ids: eligible.map(item => item.licenseId), pacedWrite }); }
      catch { batch = null; }
      if (batch) {
        const settled = await Promise.all(eligible.map(async target => {
          let submitted = false;
          const rpcBatch = { submit: (...args) => { submitted = true; return batch.submit(...args); } };
          try { return [target, await runSingle({ action, licenseId: target.licenseId, pacedWrite, rpcBatch })]; }
          catch { return [target, null]; }
          finally { if (!submitted) batch.done(target.licenseId); }
        }));
        outcomes = new Map(settled);
      }
    }
    for (const target of group) {
      if (target?.status !== 'eligible') { output.push({ id: target?.id, status: 'skipped', reason: target?.reason ?? 'ineligible' }); continue; }
      if (haltedBeforeGroup) { output.push({ id: target.id, status: 'skipped', reason: 'quarantine_unavailable' }); continue; }
      const result = outcomes.get(target);
      if (result?.status === (action === 'create' ? 'created' : 'revoked')) output.push({ id: target.id, status: result.status });
      else if (result?.status === 'refused' && result?.httpStatus !== 429 && result?.code !== 'PROVIDER_HTTP_429') output.push({ id: target.id, status: 'refused' });
      else {
        try { if (await quarantine({ action, licenseId: target.licenseId }) !== true) halted = true; }
        catch { halted = true; }
        output.push({ id: target.id, status: 'unknown_retry' });
      }
    }
  }
  return output;
}

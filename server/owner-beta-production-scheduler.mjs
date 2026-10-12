import { createOwnerManualCanonicalStores } from './owner-manual-canonical-store.mjs';
import { ownerBetaRpcCall } from './owner-beta-rpc.mjs';

const PRODUCTION_ORIGIN = 'https://manage.unetworknodes.io';

/** The production Worker remains the only cron executor. Its existing cron
 * may forward one tick to the beta context; the beta context still checks its
 * own scheduler flag, owner opt-in, current session/Terms, cutover and pins. */
export function createOwnerBetaProductionScheduler({ env, now = Date.now, resolveOwner = null, rpcCall = ownerBetaRpcCall } = {}) {
  const productionOwnerFeature = !['beta', 'retired-staging'].includes(env?.NODEHUB_RELEASE_CHANNEL)
    && env?.OWNER_MANUAL_BETA_ENABLED === '1'
    && env?.NODE_ENV === 'production' && env?.NODEHUB_DEPLOYMENT === 'cloudflare-workers'
    && env?.BFF_MODE === 'live' && env?.UNETWORK_ALLOWED_ORIGINS === PRODUCTION_ORIGIN
    && env?.DB?.prepare && env?.BETA_PROOF_DB?.prepare && env.DB !== env.BETA_PROOF_DB;

  async function scheduled(controller = {}) {
    if (!productionOwnerFeature || typeof env.OWNER_MANUAL_BETA_CONTEXT?.tick !== 'function') return { state: 'disabled' };
    const identity = resolveOwner
      ? await resolveOwner()
      : await createOwnerManualCanonicalStores({ db: env.DB, storageKey: env.NODEHUB_STORAGE_KEY, now }).resolveOwner();
    const scheduledTime = controller.scheduledTime === undefined ? now() : controller.scheduledTime;
    return rpcCall(env.OWNER_MANUAL_BETA_CONTEXT, 'tick', identity, { scheduledTime });
  }

  return Object.freeze({ scheduled });
}

/** Keep the beta tick on the private production entrypoint, leaving the
 * public HTTP/cron/queue module graph unchanged. The existing production
 * Worker remains the sole cron source and its handlers run exactly once. */
export function createOwnerBetaProductionWorker({ productionWorker, createScheduler = createOwnerBetaProductionScheduler, logError = console.error } = {}) {
  if (typeof productionWorker?.fetch !== 'function' || typeof productionWorker?.scheduled !== 'function'
    || typeof productionWorker?.queue !== 'function' || typeof createScheduler !== 'function') {
    throw new TypeError('OWNER_BETA_PRODUCTION_WORKER_INVALID');
  }
  return Object.freeze({
    fetch(request, env, executionContext) {
      return productionWorker.fetch(request, env, executionContext);
    },
    async scheduled(controller, env, executionContext) {
      const work = Promise.resolve().then(() => createScheduler({ env }).scheduled(controller)).catch(error => {
        const code = typeof error?.code === 'string' && /^[A-Z0-9_:-]{1,96}$/.test(error.code)
          ? error.code : 'OWNER_BETA_CRON_TICK_FAILED';
        logError(JSON.stringify({ event: 'owner_beta_cron_tick_failed', code }));
      });
      if (typeof executionContext?.waitUntil === 'function') executionContext.waitUntil(work);
      else await work;
      return productionWorker.scheduled(controller, env, executionContext);
    },
    queue(batch, env, executionContext) {
      return productionWorker.queue(batch, env, executionContext);
    },
  });
}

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

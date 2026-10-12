import { WorkerEntrypoint } from 'cloudflare:workers';
export { OwnerBetaOCR } from './owner-beta-ocr-worker.mjs';
export { OwnerCommunityApi } from './broadcast-community-production-worker.mjs';
import productionWorker from './cloudflare-worker.mjs';
import { createOwnerManualApi } from './owner-manual-api.mjs';
import { ownerBetaRpcCall, ownerBetaRpcReply } from './owner-beta-rpc.mjs';
import { ProviderError } from './provider-http.mjs';

// The existing production handler object retains HTTP, cron and queue behavior.
// The existing production key is used only inside this Worker. No secret crosses
// the service connection, and no RPC exposes env, stores or generic operations.
export default productionWorker;

function manualApi(env) {
  if (env.OWNER_MANUAL_BETA_ENABLED !== '1' || env.NODE_ENV !== 'production'
    || env.NODEHUB_DEPLOYMENT !== 'cloudflare-workers' || env.BFF_MODE !== 'live'
    || env.UNETWORK_ALLOWED_ORIGINS !== 'https://manage.unetworknodes.io'
    || !env.DB?.prepare || !env.BETA_PROOF_DB?.prepare
    || env.DB === env.BETA_PROOF_DB || typeof env.OWNER_MANUAL_BETA_CONTEXT?.snapshot !== 'function') {
    throw new ProviderError('OWNER_MANUAL_NOT_CONNECTED', 503);
  }
  return createOwnerManualApi({
    canonicalDb: env.DB, betaDb: env.BETA_PROOF_DB,
    storageKey: env.NODEHUB_STORAGE_KEY,
    knowledgeCapability: {
      snapshot: (...args) => ownerBetaRpcCall(env.OWNER_MANUAL_BETA_CONTEXT, 'snapshot', ...args),
      setTesting: (...args) => ownerBetaRpcCall(env.OWNER_MANUAL_BETA_CONTEXT, 'setTesting', ...args),
      scheduleStatus: (...args) => ownerBetaRpcCall(env.OWNER_MANUAL_BETA_CONTEXT, 'scheduleStatus', ...args),
      setSchedule: (...args) => ownerBetaRpcCall(env.OWNER_MANUAL_BETA_CONTEXT, 'setSchedule', ...args),
    },
  });
}
const invoke = (env, method, ...args) => ownerBetaRpcReply(() => manualApi(env)[method](...args));

export class OwnerManualDraftApi extends WorkerEntrypoint {
  status(credentials) { return invoke(this.env, 'status', credentials); }
  setTesting(credentials, body) { return invoke(this.env, 'setTesting', credentials, body); }
  create(credentials, body) { return invoke(this.env, 'create', credentials, body); }
  get(credentials, runId) { return invoke(this.env, 'get', credentials, runId); }
  feedback(credentials, runId, body) { return invoke(this.env, 'feedback', credentials, runId, body); }
  copied(credentials, runId) { return invoke(this.env, 'copied', credentials, runId); }
  scheduleStatus(credentials) { return invoke(this.env, 'scheduleStatus', credentials); }
  setSchedule(credentials, body) { return invoke(this.env, 'setSchedule', credentials, body); }
}

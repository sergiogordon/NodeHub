export { OwnerCommunityApi } from './owner-context72-community-worker.mjs';
export { OwnerBetaOCR } from './owner-beta-ocr-worker.mjs';
import { WorkerEntrypoint } from 'cloudflare:workers';
import productionWorker from './cloudflare-worker.mjs';
import { createOwnerManualApi } from './owner-manual-api.mjs';
import { createOwnerManualApi as createOwnerContext72ManualApi } from './owner-context72-owner-manual-api.mjs';
import { selectOwnerContextFactory } from './owner-context72-production-select.mjs';
import { ownerBetaRpcCall, ownerBetaRpcReply } from './owner-beta-rpc.mjs';
import { ProviderError } from './provider-http.mjs';
import { storageKeyFromEnv } from './storage/cloudflare-crypto.mjs';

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
  return selectOwnerContextFactory(env, createOwnerManualApi, createOwnerContext72ManualApi)({
    canonicalDb: env.DB, betaDb: env.BETA_PROOF_DB,
    // The same old/new key resolution as the main handler, so this entrypoint
    // reads v2 rows during and after a storage key rotation.
    storageKey: storageKeyFromEnv(env),
    knowledgeCapability: {
      snapshot: (...args) => ownerBetaRpcCall(env.OWNER_MANUAL_BETA_CONTEXT, 'snapshot', ...args),
      setTesting: (...args) => ownerBetaRpcCall(env.OWNER_MANUAL_BETA_CONTEXT, 'setTesting', ...args),
    },
  });
}
const invoke = (env, method, ...args) => ownerBetaRpcReply(() => manualApi(env)[method](...args));

export class OwnerManualDraftApi extends WorkerEntrypoint {
  setTesting(credentials, body) { return invoke(this.env, 'setTesting', credentials, body); }
  status(credentials) { return invoke(this.env, 'status', credentials); }
  create(credentials, body) { return invoke(this.env, 'create', credentials, body); }
  get(credentials, runId) { return invoke(this.env, 'get', credentials, runId); }
  feedback(credentials, runId, body) { return invoke(this.env, 'feedback', credentials, runId, body); }
  copied(credentials, runId) { return invoke(this.env, 'copied', credentials, runId); }
}

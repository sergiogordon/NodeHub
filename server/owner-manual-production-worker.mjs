export { OwnerCommunityApi } from './owner-context72-community-worker.mjs';
export { OwnerBetaOCR } from './owner-beta-ocr-worker.mjs';
import { WorkerEntrypoint } from 'cloudflare:workers';
import productionWorker from './cloudflare-worker.mjs';
import { createOwnerManualApi } from './owner-manual-api.mjs';
import { createOwnerManualApi as createOwnerContext72ManualApi } from './owner-context72-owner-manual-api.mjs';
import { selectOwnerContextFactory } from './owner-context72-production-select.mjs';
import { createOwnerBetaApi } from './owner-beta-api.mjs';
import { createOwnerBetaProductionWorker } from './owner-beta-production-scheduler.mjs';
import { ownerBetaRpcCall, ownerBetaRpcReply } from './owner-beta-rpc.mjs';
import { ProviderError } from './provider-http.mjs';

// The existing production object retains HTTP and queue behavior. Its single
// cron is extended only in this private entrypoint. The production key remains
// inside this Worker; no RPC exposes env, stores or generic operations.
export default createOwnerBetaProductionWorker({ productionWorker });

function assertManualApiEnvironment(env) {
  if (env.OWNER_MANUAL_BETA_ENABLED !== '1' || env.NODE_ENV !== 'production'
    || env.NODEHUB_DEPLOYMENT !== 'cloudflare-workers' || env.BFF_MODE !== 'live'
    || env.UNETWORK_ALLOWED_ORIGINS !== 'https://manage.unetworknodes.io'
    || !env.DB?.prepare || !env.BETA_PROOF_DB?.prepare
    || env.DB === env.BETA_PROOF_DB || typeof env.OWNER_MANUAL_BETA_CONTEXT?.snapshot !== 'function') {
    throw new ProviderError('OWNER_MANUAL_NOT_CONNECTED', 503);
  }
}

function contextCapability(env) {
  return {
    snapshot: (...args) => ownerBetaRpcCall(env.OWNER_MANUAL_BETA_CONTEXT, 'snapshot', ...args),
    setTesting: (...args) => ownerBetaRpcCall(env.OWNER_MANUAL_BETA_CONTEXT, 'setTesting', ...args),
    scheduleStatus: (...args) => ownerBetaRpcCall(env.OWNER_MANUAL_BETA_CONTEXT, 'scheduleStatus', ...args),
    setSchedule: (...args) => ownerBetaRpcCall(env.OWNER_MANUAL_BETA_CONTEXT, 'setSchedule', ...args),
  };
}

function manualApi(env) {
  assertManualApiEnvironment(env);
  return selectOwnerContextFactory(env, createOwnerManualApi, createOwnerContext72ManualApi)({
    canonicalDb: env.DB, betaDb: env.BETA_PROOF_DB,
    storageKey: env.NODEHUB_STORAGE_KEY,
    knowledgeCapability: contextCapability(env),
  });
}
function scheduledApi(env) {
  assertManualApiEnvironment(env);
  return createOwnerBetaApi({ canonicalDb: env.DB, betaDb: env.BETA_PROOF_DB,
    storageKey: env.NODEHUB_STORAGE_KEY, knowledgeCapability: contextCapability(env) });
}
const invoke = (env, method, ...args) => ownerBetaRpcReply(() => manualApi(env)[method](...args));
const invokeScheduled = (env, method, ...args) => ownerBetaRpcReply(() => scheduledApi(env)[method](...args));
async function invokeStatus(env, credentials) {
  const result = await invoke(env, 'status', credentials);
  if (result?.ok !== true || !result.data || typeof result.data !== 'object' || Array.isArray(result.data)) return result;
  const scheduler = await invokeScheduled(env, 'scheduleStatus', credentials);
  const schedulerConnected = scheduler?.ok === true && scheduler.data?.executionContext === 'owner-beta-native'
    && typeof scheduler.data.executionAvailable === 'boolean';
  return { ...result, data: { ...result.data, schedulerConnected } };
}

export class OwnerManualDraftApi extends WorkerEntrypoint {
  status(credentials) { return invokeStatus(this.env, credentials); }
  setTesting(credentials, body) { return invoke(this.env, 'setTesting', credentials, body); }
  create(credentials, body) { return invoke(this.env, 'create', credentials, body); }
  get(credentials, runId) { return invoke(this.env, 'get', credentials, runId); }
  feedback(credentials, runId, body) { return invoke(this.env, 'feedback', credentials, runId, body); }
  copied(credentials, runId) { return invoke(this.env, 'copied', credentials, runId); }
  scheduleStatus(credentials) { return invokeScheduled(this.env, 'scheduleStatus', credentials); }
  setSchedule(credentials, body) { return invokeScheduled(this.env, 'setSchedule', credentials, body); }
  assertSchedulerAuthority(credentials, pin) { return invokeScheduled(this.env, 'assertSchedulerAuthority', credentials, pin); }
  createScheduledNativeRun(credentials, body) { return invokeScheduled(this.env, 'createScheduledNativeRun', credentials, body); }
}

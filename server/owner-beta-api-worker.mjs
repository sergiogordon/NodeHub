import { WorkerEntrypoint } from 'cloudflare:workers';
import { ownerBetaRpcCall, ownerBetaRpcReply } from './owner-beta-rpc.mjs';
import { createOwnerBetaApi } from './owner-beta-api.mjs';
const api = env => createOwnerBetaApi({ canonicalDb: env.CANONICAL_DB, betaDb: env.BETA_PROOF_DB, storageKey: env.NODEHUB_STORAGE_KEY,
  knowledgeCapability: {
    snapshot: (...args) => ownerBetaRpcCall(env.BETA_CONTEXT, 'snapshot', ...args),
    scheduleStatus: (...args) => ownerBetaRpcCall(env.BETA_CONTEXT, 'scheduleStatus', ...args),
    setSchedule: (...args) => ownerBetaRpcCall(env.BETA_CONTEXT, 'setSchedule', ...args),
  }, releaseSha: env.OWNER_BETA_SOURCE_SHA, manifestSha256: env.OWNER_BETA_MANIFEST_SHA256 });
const call = (env, method, ...args) => ownerBetaRpcReply(() => api(env)[method](...args));
export class OwnerBetaApi extends WorkerEntrypoint {
  status(credentials) { return call(this.env, 'status', credentials); }
  create(credentials, body) { return call(this.env, 'create', credentials, body); }
  get(credentials, runId) { return call(this.env, 'get', credentials, runId); }
  feedback(credentials, runId, body) { return call(this.env, 'feedback', credentials, runId, body); }
  copied(credentials, runId) { return call(this.env, 'copied', credentials, runId); }
  scheduleStatus(credentials) { return call(this.env, 'scheduleStatus', credentials); }
  setSchedule(credentials, body) { return call(this.env, 'setSchedule', credentials, body); }
  assertSchedulerAuthority(credentials, pin) { return call(this.env, 'assertSchedulerAuthority', credentials, pin); }
  createScheduledNativeRun(credentials, body) { return call(this.env, 'createScheduledNativeRun', credentials, body); }
}
export default {
  fetch() { return new Response(null, { status: 403, headers: { 'cache-control': 'no-store' } }); },
  async scheduled(event, env, ctx) {
    // This legacy Worker entrypoint has no cron in the reviewed release graph.
    // The existing production nodehub cron is the sole beta scheduler executor.
    ctx.waitUntil((async () => {
      try {
        const owner = await (await import('./owner-beta-canonical-store.mjs')).createOwnerBetaCanonicalStores({ db: env.CANONICAL_DB, storageKey: env.NODEHUB_STORAGE_KEY }).resolveOwner();
        await ownerBetaRpcCall(env.BETA_CONTEXT, 'tick', owner, { scheduledTime: event.scheduledTime });
      } catch { /* No credential, account payload, or raw RPC exception logging. */ }
    })());
  },
};

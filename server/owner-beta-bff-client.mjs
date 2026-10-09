import { ownerBetaRpcCall } from './owner-beta-rpc.mjs';
import { ProviderError } from './provider-http.mjs';
import { BETA_ORIGIN, isRestrictedRelease } from './beta-policy.mjs';

export const OWNER_BETA_STATUS_ROUTE = '/api/owner-beta/status';
export const OWNER_BETA_SCHEDULE_ROUTE = '/api/owner-beta/schedule';
export function createOwnerBetaBffClient({ env, walletSessions, flushStorage } = {}) {
  const available = isRestrictedRelease(env) && env.NODEHUB_RELEASE_CHANNEL === 'beta' && env.UNETWORK_ALLOWED_ORIGINS === BETA_ORIGIN
    && typeof env.OWNER_BETA_API?.status === 'function';
  async function invoke(method, session, ...args) {
    if (!available || typeof env.OWNER_BETA_API[method] !== 'function') throw new ProviderError('OWNER_BETA_NOT_CONNECTED', 503);
    if (session?.origin !== BETA_ORIGIN) throw new ProviderError('AUTH_ORIGIN_INVALID', 403);
    await flushStorage();
    const { id } = walletSessions.tenantSessionProof(session.tenantId, session);
    // Bearer and opaque handle only cross the approved private service binding.
    // They never appear in browser JSON, logs, persisted copied credentials or URLs.
    return ownerBetaRpcCall(env.OWNER_BETA_API, method, { sessionId: id, accessToken: session.accessToken }, ...args);
  }
  const service = Object.freeze({
    create: ({ session, ...body }) => invoke('create', session, body),
    get: ({ session, runId }) => invoke('get', session, runId),
    feedback: ({ session, runId, ...body }) => invoke('feedback', session, runId, body),
    copied: ({ session, runId }) => invoke('copied', session, runId),
  });
  return Object.freeze({ available, service, status: session => invoke('status', session), scheduleStatus: session => invoke('scheduleStatus', session), setSchedule: (session, body) => invoke('setSchedule', session, body) });
}

import { readOwnerBetaTesting } from './owner-beta-testing.mjs';
import { ownerBetaRpcCall } from './owner-beta-rpc.mjs';
import { ProviderError } from './provider-http.mjs';
import { BETA_ORIGIN, isRestrictedRelease } from './beta-policy.mjs';

export const OWNER_BETA_CONTEXT_CONSENT_ROUTE = '/api/owner-beta/context-consent';
export const OWNER_BETA_TESTING_ROUTE = '/api/owner-beta/testing';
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
  const contextConsentAvailable=available && env.OWNER_BETA_CONTEXT_72H_ENABLED==='1';
  const setContextConsent=(session,body)=>{
    if(!contextConsentAvailable)throw new ProviderError('OWNER_BETA_CONTEXT_NOT_ACTIVATED',409);
    if(!body||Array.isArray(body)||Object.keys(body).sort().join(',')!=='decision,disclosureHash,disclosureVersion,expectedRevision,mutationId'||!['accept','revoke'].includes(body.decision))throw new ProviderError('OWNER_BETA_CONTEXT_CONSENT_INVALID',400);
    return invoke('setTesting',session,{action:'context_consent',...body});
  };
  const setTesting=(session,body)=>{
    if(!body||Array.isArray(body)||Object.keys(body).sort().join(',')!=='expectedRevision,mutationId,paused'||typeof body.paused!=='boolean'||typeof body.mutationId!=='string'||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(body.mutationId)||body.expectedRevision!==null&&(typeof body.expectedRevision!=='string'||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(body.expectedRevision)))throw new ProviderError('OWNER_BETA_TESTING_INVALID',400);
    return invoke('setTesting',session,body);
  };
  const assertDrafting = async session => {
    if ((await readOwnerBetaTesting(env.DB, session.tenantId)).paused) throw new ProviderError('OWNER_BETA_PAUSED', 423);
  };
  const service = Object.freeze({
    create: async ({ session, ...body }) => {
      await assertDrafting(session);
      return invoke('create', session, body);
    },
    get: ({ session, runId }) => invoke('get', session, runId),
    feedback: ({ session, runId, ...body }) => invoke('feedback', session, runId, body),
    copied: ({ session, runId }) => invoke('copied', session, runId),
  });
  return Object.freeze({ available, contextConsentAvailable, setContextConsent, service, assertDrafting, setTesting, status: session => invoke('status', session), scheduleStatus: session => invoke('scheduleStatus', session), setSchedule: (session, body) => invoke('setSchedule', session, body) });
}

import { readOwnerBetaTesting, assertOwnerBetaTesting } from './owner-beta-testing.mjs';
import { OWNER_MANUAL_KEY_PREFIX } from './owner-manual-run-boundary.mjs';
import { createOwnerManualCanonicalStores } from './owner-manual-canonical-store.mjs';
import { createOwnerBetaSessionProof } from './owner-manual-session-proof.mjs';
import { createLunaSettings, LUNA_CONTEXT_72H_TERMS_VERSION } from './support-ai-settings.mjs';
import { createKnowledgeService, retrieveKnowledge } from './luna-knowledge.mjs';
import { createSupportRuns, parseSupportRunCreate, supportConversationScope } from './support-runs.mjs';
import { createSupportBrain } from './support-brain.mjs';
import { createSupportDecisionLayer } from './owner-manual-decision.mjs';
import { createOpenAIResponsesProvider } from './support-providers/owner-manual-openai-responses.mjs';
import { createProviderHttp, ProviderError } from './owner-manual-provider-http.mjs';
import { createLiveData } from './live-data.mjs';
import { createGuideService } from './luna-guides.mjs';
import { betaReadOnlyFetch } from './beta-policy.mjs';
import { supportBrainEvidenceForTarget } from './support-target-evidence.mjs';
import { ownerBetaSafeFetch } from './owner-beta-safe-fetch.mjs';

const fail = (code, status = 503) => new ProviderError(code, status);
const modelUrls = new Set(['https://api.openai.com/v1/responses', 'https://api.openai.com/v1/responses/input_tokens']);
const shape = (body, keys) => body && typeof body === 'object' && !Array.isArray(body) && Object.keys(body).every(k => keys.includes(k));

/** Internal factory only. Public RPC exposes an explicit command allowlist and
 * receives no database, transport, settings runtime or arbitrary URL method. */
export function createOwnerManualApi({ canonicalDb, betaDb, storageKey, knowledgeCapability, fetchImpl = fetch, now = Date.now } = {}) {
  const safeFetch = ownerBetaSafeFetch(fetchImpl);
  const readFetch = betaReadOnlyFetch(safeFetch);
  const request = createProviderHttp({ redactTransportErrors: true, fetchImpl: readFetch });
  const proofService = createOwnerBetaSessionProof({ db: betaDb, requestUser: createProviderHttp({ redactTransportErrors: true, fetchImpl: readFetch, maxBytes: 65536 }), now });
  async function operation(credentials, command, { runId = null, drafting = false } = {}) {
    let current, durableGuard = async () => {}, settings, validateResult;
    const storeGuard = async ({ operation: writeOperation } = {}) => {
      if (!current) throw fail('OWNER_BETA_PROOF_REQUIRED', 403);
      await current();
      if (writeOperation === 'claim') { await settings.runtime(session); await dispatchGuard(); }
      await durableGuard();
    };
    let stores = createOwnerManualCanonicalStores({ db: canonicalDb, storageKey, now, guard: async () => {
      if (!current) throw fail('OWNER_BETA_PROOF_REQUIRED', 403);
      await current();
    } });
    const owner = await stores.resolveOwner();
    const proof = await proofService.authorize(credentials, owner);
    const testing = drafting ? await assertOwnerBetaTesting(betaDb, proof.betaAccountId, null, now) : null;
    const dispatchGuard = async () => { if (drafting) await assertOwnerBetaTesting(betaDb, proof.betaAccountId, testing.revision, now); };
    const session = { ...owner, accessToken: credentials.accessToken };
    const ownerCheck = s => { if (s.tenantId !== owner.tenantId || s.subjectId !== owner.subjectId || s.walletAddress !== owner.walletAddress) throw fail('OWNER_BETA_OWNER_REQUIRED', 403); };
    stores = createOwnerManualCanonicalStores({ db: canonicalDb, storageKey, now, betaAccountId: proof.betaAccountId, guard: storeGuard });
    const existingRun = runId ? await stores.runStore.getRun(owner.tenantId, runId) : null;
    settings = createLunaSettings({ store: stores.settingsStore, now, assertOwner: ownerCheck, ...(!existingRun || existingRun.historyWindow?.hours===72 ? {requiredTermsVersion:LUNA_CONTEXT_72H_TERMS_VERSION} : {}) });
    const guides = createGuideService({ store: stores.guideStore, assertOwner: ownerCheck, now, textOnly: true });
    const knowledge = createKnowledgeService({ store: stores.knowledgeStore, assertOwner: ownerCheck, now, textOnly: true, readGuidePolicies: (s, refs) => guides.policies(s, refs) });
    current = async () => { await stores.assertOwner(session); await proofService.assertCurrent(proof, owner); };
    const privateSnapshot = async () => {
      if (!knowledgeCapability?.snapshot) throw fail('OWNER_BETA_KNOWLEDGE_NOT_CONNECTED');
      await current();
      const result = await knowledgeCapability.snapshot(credentials, owner);
      if (!shape(result, ['snapshotId', 'sharedRevisionId', 'tenantRevisionId', 'policies', 'guideRefs']) || typeof result.snapshotId !== 'string' || typeof result.sharedRevisionId !== 'string' || !Array.isArray(result.policies) || result.policies.length > 300) throw fail('OWNER_BETA_KNOWLEDGE_INVALID');
      return result;
    };
    validateResult = async result => {
      await current();
      if (result?.runId && result.settingsRevision) await settings.runtime(session, result.settingsRevision);
      else if (result?.settingsRevision) {
        const freshStatus = await settings.status(session);
        if (freshStatus.revision !== result.settingsRevision || freshStatus.enabled !== result.enabled || freshStatus.keyConfigured !== result.keyConfigured) throw fail('LUNA_SETTINGS_CHANGED', 409);
      }
      if (result?.provenance?.knowledgeSnapshot) await knowledge.assertSnapshot(session, result.provenance.knowledgeSnapshot);
      if (result?.provenance?.betaKnowledgeSnapshot) {
        const fresh = await privateSnapshot(), expected = result.provenance.betaKnowledgeSnapshot;
        if (fresh.snapshotId !== expected.snapshotId || fresh.sharedRevisionId !== expected.sharedRevisionId || fresh.tenantRevisionId !== expected.tenantRevisionId) throw fail('KNOWLEDGE_CHANGED', 409);
      }
    };
    const live = createLiveData({ request: async (...args) => { await current(); return request(...args); }, sessions: { requireSession: async () => { await current(); return session; } } });
    const brain = { async prepare(input) {
      await current();
      const runtime = await settings.runtime(session);
      const canonical = await knowledge.snapshot(session), beta = await privateSnapshot();
      const guard = async () => {
        await current(); await input.assertContextCurrent?.(); await settings.runtime(session, runtime.revision); await knowledge.assertSnapshot(session, canonical);
        const latest = await privateSnapshot();
        if (latest.snapshotId !== beta.snapshotId || latest.sharedRevisionId !== beta.sharedRevisionId || latest.tenantRevisionId !== beta.tenantRevisionId) throw fail('KNOWLEDGE_CHANGED', 409);
      };
      durableGuard = guard;
      const betaPolicies = beta.policies.filter(p => !p.policyId?.startsWith('shared-')).map(p => ({ ...p, policyId: 'tenant-beta-' + p.policyId }));
      const policies = retrieveKnowledge({ ...canonical, policies: [...canonical.policies, ...betaPolicies] }, input.messages);
      const providerFetch = async (url, init) => {
        if (!modelUrls.has(String(url)) || init?.method !== 'POST' || init?.redirect !== 'manual') throw fail('OWNER_BETA_MODEL_OPERATION_DENIED', 403);
        await guard(); await dispatchGuard(); return safeFetch(url, init);
      };
      const result = await createSupportBrain({ now, decisionLayer: createSupportDecisionLayer(), exampleRetrievalEnabled: false, groundedModelContext: true,
        draftProvider: createOpenAIResponsesProvider({ apiKey: runtime.apiKey, fetchImpl: providerFetch }), policyPack: policies }).prepare(input);
      await guard();
      return { ...result, settingsRevision: runtime.revision, provenance: { ...result.provenance,
        knowledgeSnapshot: { snapshotId: canonical.snapshotId, sharedRevisionId: canonical.sharedRevisionId, tenantRevisionId: canonical.tenantRevisionId },
        betaKnowledgeSnapshot: { snapshotId: beta.snapshotId, sharedRevisionId: beta.sharedRevisionId, tenantRevisionId: beta.tenantRevisionId } } };
    } };
    const guardedStore = Object.fromEntries(Object.entries(stores.runStore).map(([key, fn]) => [key, async (...args) => {
      await current();
      if (key === 'claimRun') await settings.runtime(session);
      if (key === 'completeRun' || key === 'saveRun') {
        const value = args[0];
        await validateResult(value);
        durableGuard = () => validateResult(value);
      }
      const result = await fn(...args);
      if (key === 'getRun' || key === 'findRunByIdempotency') await validateResult(result);
      return result;
    }]));
    const runs = createSupportRuns({ store: guardedStore, brain, now, contextHours:72, maxDailyRuns: 10, manualSendEnabled: false,
      loadTarget: async (s, selection) => { await current(); const t = await live.readOwnedMessagingTarget(s, selection); return { ...t, supportEvidence: supportBrainEvidenceForTarget(t) }; },
      loadConversation: async (s, target) => { await current(); return live.readMessagingConversation(s, target); },
      loadSupportData: async (s, target, window) => { await current(); return live.readOwnedSupportData(s, target, window); } });
    await current();
    const result = await command({ session, settings, knowledge, privateSnapshot, runs, current, owner, proof });
    await current();
    await validateResult(result);
    if (result?.runId) {
      const stored = await guardedStore.getRun(owner.tenantId, result.runId);
      if (!stored) throw fail('SUPPORT_RUN_NOT_FOUND', 404);
      const betaRef = supportConversationScope([proof.betaAccountId, stored.subjectId, stored.participantId, stored.licenseId, stored.leaseId, stored.conversationId]);
      const { ownerBetaCapability: _capability, ownerBetaSchedulerAuthority: _authority, ownerManualBetaAccountId: _betaAccount, ...publicResult } = result;
      return { ...publicResult, scopeId: betaRef, conversationRef: betaRef };
    }
    return result;
  }
  return Object.freeze({
    status: credentials => operation(credentials, async c => {
      const testing = await readOwnerBetaTesting(betaDb, c.proof.betaAccountId, now);
      const status = await c.settings.status(c.session), canonical = await c.knowledge.snapshot(c.session), beta = await c.privateSnapshot();
      return { testing, enabled: status.enabled, keyConfigured: status.keyConfigured, usedRuns: status.usedRuns, remainingRuns: status.remainingRuns, terms: { ...status.terms, maxDailyRuns: 10 },
        settingsRevision: status.revision, canonicalKnowledgeRevision: canonical.tenantRevisionId, privateBetaKnowledgeRevision: beta.tenantRevisionId, schedulerConnected: false };
    }),
    setTesting: (credentials, body) => operation(credentials, async c => {
      if (typeof knowledgeCapability?.setTesting !== 'function') throw fail('OWNER_BETA_TESTING_UNAVAILABLE');
      await c.current();
      return knowledgeCapability.setTesting(credentials, c.owner, body);
    }),
    create: (credentials, body) => {
      parseSupportRunCreate(body);
      if (body.idempotencyKey.startsWith('owner-beta-v1:')) throw fail('OWNER_BETA_MANUAL_KEY_INVALID', 400);
      return operation(credentials, async c => {
        await c.settings.runtime(c.session);
        const bytes = new TextEncoder().encode(JSON.stringify([c.proof.betaAccountId, body.idempotencyKey]));
        const hashed = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), value => value.toString(16).padStart(2,'0')).join('');
        return c.runs.create({ ...body, idempotencyKey: OWNER_MANUAL_KEY_PREFIX + hashed, session: c.session });
      }, { drafting: true });
    },
    get: (credentials, runId) => operation(credentials, c => c.runs.get({ session: c.session, runId }), { runId }),
    feedback: (credentials, runId, body) => operation(credentials, c => {
      if (!shape(body, ['decision', 'finalReply'])) throw fail('SUPPORT_RUN_FEEDBACK_INVALID', 400);
      return c.runs.feedback({ ...body, session: c.session, runId });
    }, { runId }),
    copied: (credentials, runId) => operation(credentials, c => c.runs.copied({ session: c.session, runId }), { runId }),
  });
}

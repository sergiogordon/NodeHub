import { readOwnerBetaContextConsent, assertOwnerBetaContextConsent, assertOwnerBetaContextFinalization } from './owner-beta-context-consent.mjs';
import { createHash } from 'node:crypto';
import { readOwnerBetaTesting, assertOwnerBetaTesting } from './owner-beta-testing.mjs';
import { OWNER_MANUAL_KEY_PREFIX } from './owner-manual-run-boundary.mjs';
import { createOwnerManualCanonicalStores } from './owner-manual-canonical-store.mjs';
import { createOwnerBetaSessionProof } from './owner-manual-session-proof.mjs';
import { createLunaSettings } from './support-ai-settings.mjs';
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
const SCHEDULE_UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
function ownerBetaScheduleStatus(value) {
  const keys = ['enabled', 'revision', 'executionContext', 'nextMessageRun', 'scheduleTimezone', 'executionAvailable', 'executionGateCode', 'cutoverRevision'];
  if (!shape(value, keys) || typeof value.enabled !== 'boolean'
    || !(value.revision === null || typeof value.revision === 'string' && SCHEDULE_UUID.test(value.revision))
    || value.executionContext !== 'owner-beta-native'
    || !(value.nextMessageRun === null || typeof value.nextMessageRun === 'string' && Number.isFinite(Date.parse(value.nextMessageRun)))
    || value.scheduleTimezone !== 'America/Chicago' || typeof value.executionAvailable !== 'boolean'
    || !(value.executionGateCode === null || typeof value.executionGateCode === 'string' && /^[A-Z0-9_]{1,96}$/.test(value.executionGateCode))
    || value.executionAvailable && value.executionGateCode !== null
    || !value.executionAvailable && (value.executionGateCode === null || value.nextMessageRun !== null)
    || value.cutoverRevision !== undefined && (typeof value.cutoverRevision !== 'string' || !SCHEDULE_UUID.test(value.cutoverRevision))) {
    throw fail('OWNER_BETA_SCHEDULE_INVALID', 502);
  }
  return value;
}

/** Internal factory only. Public RPC exposes an explicit command allowlist and
 * receives no database, transport, settings runtime or arbitrary URL method. */
export function createOwnerManualApi({ canonicalDb, betaDb, storageKey, knowledgeCapability, fetchImpl = fetch, now = Date.now } = {}) {
  const safeFetch = ownerBetaSafeFetch(fetchImpl);
  const readFetch = betaReadOnlyFetch(safeFetch);
  const request = createProviderHttp({ redactTransportErrors: true, fetchImpl: readFetch });
  const proofService = createOwnerBetaSessionProof({ db: betaDb, requestUser: createProviderHttp({ redactTransportErrors: true, fetchImpl: readFetch, maxBytes: 65536 }), now });
  async function operation(credentials, command, { runId = null, drafting = false, identityOnly = false } = {}) {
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
    const proof = await (identityOnly ? proofService.authorizeIdentity : proofService.authorize)(credentials, owner);
    const contextConsent = drafting ? await assertOwnerBetaContextConsent(betaDb,proof,null,now) : null;
    const testing = drafting ? await assertOwnerBetaTesting(betaDb, proof.betaAccountId, null, now) : null;
    const dispatchGuard = async () => { if (drafting) await assertOwnerBetaTesting(betaDb, proof.betaAccountId, testing.revision, now); };
    const session = { ...owner, accessToken: credentials.accessToken };
    const ownerCheck = s => { if (s.tenantId !== owner.tenantId || s.subjectId !== owner.subjectId || s.walletAddress !== owner.walletAddress) throw fail('OWNER_BETA_OWNER_REQUIRED', 403); };
    stores = createOwnerManualCanonicalStores({ db: canonicalDb, storageKey, now, betaAccountId: proof.betaAccountId, guard: storeGuard });
    const originalRun = runId ? await stores.runStore.getRun(owner.tenantId,runId) : null;
    settings = createLunaSettings({ store: stores.settingsStore, now, assertOwner: ownerCheck });
    const guides = createGuideService({ store: stores.guideStore, assertOwner: ownerCheck, now, textOnly: true });
    const knowledge = createKnowledgeService({ store: stores.knowledgeStore, assertOwner: ownerCheck, now, textOnly: true, readGuidePolicies: (s, refs) => guides.policies(s, refs) });
    const consentCurrent = async value => {
      if (value?.historyWindow?.hours === 72 && value?.availability === 'generated') {
        if (!value.contextConsent?.revision || value.contextConsent.acceptanceRevision !== proof.acceptanceRevision) throw fail('OWNER_BETA_CONTEXT_CONSENT_CHANGED',409);
        await assertOwnerBetaContextConsent(betaDb,proof,value.contextConsent.revision,now);
      }
    };
    current = async () => {
      await stores.assertOwner(session);
      await (identityOnly ? proofService.assertCurrentIdentity : proofService.assertCurrent)(proof, owner);
    };
    const privateSnapshot = async () => {
      if (!knowledgeCapability?.snapshot) throw fail('OWNER_BETA_KNOWLEDGE_NOT_CONNECTED');
      await current();
      const result = await knowledgeCapability.snapshot(credentials, owner);
      if (!shape(result, ['snapshotId', 'sharedRevisionId', 'tenantRevisionId', 'policies', 'guideRefs']) || typeof result.snapshotId !== 'string' || typeof result.sharedRevisionId !== 'string' || !Array.isArray(result.policies) || result.policies.length > 300) throw fail('OWNER_BETA_KNOWLEDGE_INVALID');
      return result;
    };
    validateResult = async result => {
      await current();
      await consentCurrent(result);
      if (result?.runId && result.settingsRevision) await settings.runtime(session, result.settingsRevision);
      else if (result?.settingsRevision) {
        const freshStatus = await settings.status(session);
        if (freshStatus.revision !== result.settingsRevision || (freshStatus.enabled && (result.contextConsent ? (await readOwnerBetaContextConsent(betaDb,proof,now,{allowUnavailable:true})).accepted : true)) !== result.enabled || freshStatus.keyConfigured !== result.keyConfigured) throw fail('LUNA_SETTINGS_CHANGED', 409);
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
        await current(); await assertOwnerBetaContextConsent(betaDb,proof,contextConsent.revision,now); await input.assertContextCurrent?.(); await settings.runtime(session, runtime.revision); await knowledge.assertSnapshot(session, canonical);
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
      return { ...result, contextConsent:{revision:contextConsent.revision,acceptanceRevision:proof.acceptanceRevision,disclosureVersion:contextConsent.disclosure.version,disclosureHash:contextConsent.disclosure.hash}, settingsRevision: runtime.revision, provenance: { ...result.provenance,
        knowledgeSnapshot: { snapshotId: canonical.snapshotId, sharedRevisionId: canonical.sharedRevisionId, tenantRevisionId: canonical.tenantRevisionId },
        betaKnowledgeSnapshot: { snapshotId: beta.snapshotId, sharedRevisionId: beta.sharedRevisionId, tenantRevisionId: beta.tenantRevisionId } } };
    } };
    const guardedStore = Object.fromEntries(Object.entries(stores.runStore).map(([key, fn]) => [key, async (...args) => {
      await current();
      if (key === 'claimRun') { await settings.runtime(session); await assertOwnerBetaContextConsent(betaDb,proof,contextConsent.revision,now); }
      if (key === 'completeRun' || key === 'saveRun') {
        const value = args[0];
        await validateResult(value);
        if (key==='completeRun' && value.historyWindow?.hours===72 && value.availability==='generated') {
          const finalBody={action:'context_finalize',runId:value.runId,expectedRevision:value.contextConsent.revision,contextHash:value.conversationContextHash,knowledgeHash:createHash('sha256').update(JSON.stringify([value.provenance?.knowledgeSnapshot,value.provenance?.betaKnowledgeSnapshot])).digest('hex')};
          if(typeof knowledgeCapability?.setTesting!=='function')throw fail('OWNER_BETA_CONTEXT_FINALIZATION_UNAVAILABLE',503);
          await knowledgeCapability.setTesting(credentials,owner,finalBody);
          durableGuard=async()=>{await validateResult(value);await assertOwnerBetaContextFinalization(betaDb,proof,finalBody,now);};
        } else durableGuard = () => validateResult(value);
      }
      let result = await fn(...args);
      if ((key==='getRun'||key==='findRunByIdempotency') && result?.historyWindow?.hours===72 && result?.availability==='generated') {
        try { await consentCurrent(result); } catch { result={...result,customerDraft:null,finalReply:null,approvedAt:null,copiedAt:null,availability:'unavailable',deliveryPermission:'prohibited',reason:'OWNER_BETA_CONTEXT_CONSENT_CHANGED',summary:'The 72-hour beta consent is no longer current. This saved draft cannot be reused.'}; }
      }
      if (key === 'getRun' || key === 'findRunByIdempotency' || key==='saveRun' || key==='completeRun') await validateResult(result);
      return result;
    }]));
    const runs = createSupportRuns({ store: guardedStore, brain, now, contextHours:originalRun?.historyWindow?.hours===48?48:72, maxDailyRuns: 10, manualSendEnabled: false,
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
  async function scheduleStatus(credentials, owner) {
    if (typeof knowledgeCapability?.scheduleStatus !== 'function') throw fail('OWNER_BETA_SCHEDULER_UNAVAILABLE');
    return ownerBetaScheduleStatus(await knowledgeCapability.scheduleStatus(credentials, owner));
  }
  return Object.freeze({
    status: credentials => operation(credentials, async c => {
      const contextConsent=await readOwnerBetaContextConsent(betaDb,c.proof,now,{allowUnavailable:true});
      const testing = await readOwnerBetaTesting(betaDb, c.proof.betaAccountId, now);
      const status = await c.settings.status(c.session), canonical = await c.knowledge.snapshot(c.session), beta = await c.privateSnapshot();
      const scheduler = typeof knowledgeCapability?.scheduleStatus === 'function'
        ? await scheduleStatus(credentials, c.owner) : null;
      const schedulerConnected = scheduler?.executionContext === 'owner-beta-native'
        && typeof scheduler.executionAvailable === 'boolean';
      return { testing, contextConsent, enabled: status.enabled && contextConsent.accepted, keyConfigured: status.keyConfigured, usedRuns: status.usedRuns, remainingRuns: status.remainingRuns, terms: { ...status.terms, maxDailyRuns: 10 },
        settingsRevision: status.revision, canonicalKnowledgeRevision: canonical.tenantRevisionId, privateBetaKnowledgeRevision: beta.tenantRevisionId, schedulerConnected };
    }),
    setTesting: (credentials, body) => operation(credentials, async c => {
      if (typeof knowledgeCapability?.setTesting !== 'function') throw fail('OWNER_BETA_TESTING_UNAVAILABLE');
      await c.current();
      return knowledgeCapability.setTesting(credentials, c.owner, body);
    }),
    scheduleStatus: credentials => operation(credentials, async c => {
      await c.current();
      return scheduleStatus(credentials, c.owner);
    }, { identityOnly: true }),
    setSchedule: (credentials, body) => {
      if (!shape(body, ['enabled', 'expectedRevision', 'mutationId']) || Object.keys(body).length !== 3
        || typeof body.enabled !== 'boolean' || !(body.expectedRevision === null || typeof body.expectedRevision === 'string' && SCHEDULE_UUID.test(body.expectedRevision))
        || typeof body.mutationId !== 'string' || !SCHEDULE_UUID.test(body.mutationId)) throw fail('OWNER_BETA_SCHEDULE_INVALID', 400);
      return operation(credentials, async c => {
        if (typeof knowledgeCapability?.setSchedule !== 'function') throw fail('OWNER_BETA_SCHEDULER_UNAVAILABLE');
        await c.current();
        await knowledgeCapability.setSchedule(credentials, c.owner, body);
        return scheduleStatus(credentials, c.owner);
      }, { identityOnly: !body.enabled });
    },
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

import { createOwnerBetaCanonicalStores } from './owner-beta-canonical-store.mjs';
import { createOwnerBetaSessionProof } from './owner-beta-session-proof.mjs';
import { createLunaSettings } from './support-ai-settings.mjs';
import { createKnowledgeService, retrieveKnowledge } from './luna-knowledge.mjs';
import { createSupportRuns, parseSupportRunCreate, supportConversationScope } from './support-runs.mjs';
import { createSupportBrain } from './support-brain.mjs';
import { createSupportDecisionLayer } from './typesafe-jev.mjs';
import { createOpenAIResponsesProvider } from './support-providers/openai-responses.mjs';
import { createProviderHttp, ProviderError } from './provider-http.mjs';
import { createLiveData } from './live-data.mjs';
import { createGuideService } from './luna-guides.mjs';
import { betaReadOnlyFetch } from './beta-policy.mjs';
import { supportBrainEvidenceForTarget } from './support-target-evidence.mjs';
import { ownerBetaSafeFetch } from './owner-beta-safe-fetch.mjs';
import { assertOwnerBetaCanonicalCutover } from './owner-beta-scheduler.mjs';

const fail = (code, status = 503) => new ProviderError(code, status);
const modelUrls = new Set(['https://api.openai.com/v1/responses', 'https://api.openai.com/v1/responses/input_tokens']);
const shape = (body, keys) => body && typeof body === 'object' && !Array.isArray(body) && Object.keys(body).every(k => keys.includes(k));

/** Internal factory only. Public RPC exposes an explicit command allowlist and
 * receives no database, transport, settings runtime or arbitrary URL method. */
export function createOwnerBetaApi({ canonicalDb, betaDb, storageKey, knowledgeCapability, fetchImpl = fetch, now = Date.now, releaseSha, manifestSha256 } = {}) {
  const safeFetch = ownerBetaSafeFetch(fetchImpl);
  const readFetch = betaReadOnlyFetch(safeFetch);
  const request = createProviderHttp({ redactTransportErrors: true, fetchImpl: readFetch });
  const proofService = createOwnerBetaSessionProof({ db: betaDb, requestUser: createProviderHttp({ redactTransportErrors: true, fetchImpl: readFetch, maxBytes: 65536 }), now });
  function resolvePins(value) {
    if (!shape(value, ['releaseSha', 'manifestSha256']) || Object.keys(value).length !== 2
      || !/^[a-f0-9]{40}$/.test(value.releaseSha ?? '') || !/^[a-f0-9]{64}$/.test(value.manifestSha256 ?? '')
      || releaseSha && value.releaseSha !== releaseSha || manifestSha256 && value.manifestSha256 !== manifestSha256) {
      throw fail('OWNER_BETA_CUTOVER_CHANGED', 409);
    }
    return { releaseSha: value.releaseSha, manifestSha256: value.manifestSha256 };
  }
  const cutover = (expectedRevision, pins = null) => {
    const expected = pins ? resolvePins(pins) : { releaseSha, manifestSha256 };
    return assertOwnerBetaCanonicalCutover({ canonicalDb, expectedSourceSha: expected.releaseSha, expectedManifestDigest: expected.manifestSha256, expectedRevision, now });
  };
  async function scheduleMetadata(credentials, method, body) {
    // This narrowly separate path can read/disable metadata after Terms change.
    // It never constructs a brain, provider, native run store command or budget.
    const stores = createOwnerBetaCanonicalStores({ db: canonicalDb, storageKey, now });
    const owner = await stores.resolveOwner();
    const proof = await proofService.authorizeIdentity(credentials, owner);
    const check = async () => { await stores.assertOwner(owner); await proofService.assertCurrentIdentity(proof, owner); };
    await check();
    if (typeof knowledgeCapability?.[method] !== 'function') throw fail('OWNER_BETA_SCHEDULER_NOT_CONNECTED');
    const result = method === 'setSchedule' ? await knowledgeCapability.setSchedule(credentials, owner, body) : await knowledgeCapability.scheduleStatus(credentials, owner);
    await check(); return result;
  }
  async function operation(credentials, command, { scheduledRevision = null, scheduledPins = null, runId = null } = {}) {
    let current, durableGuard = async () => {}, settings, validateResult;
    const storeGuard = async ({ operation: writeOperation } = {}) => {
      if (!current) throw fail('OWNER_BETA_PROOF_REQUIRED', 403);
      await current();
      if (writeOperation === 'claim') await settings.runtime(session);
      await durableGuard();
    };
    let stores = createOwnerBetaCanonicalStores({ db: canonicalDb, storageKey, now, guard: async () => {
      if (!current) throw fail('OWNER_BETA_PROOF_REQUIRED', 403);
      await current();
    } });
    const owner = await stores.resolveOwner();
    const proof = await proofService.authorize(credentials, owner);
    const session = { ...owner, accessToken: credentials.accessToken };
    const ownerCheck = s => { if (s.tenantId !== owner.tenantId || s.subjectId !== owner.subjectId || s.walletAddress !== owner.walletAddress) throw fail('OWNER_BETA_OWNER_REQUIRED', 403); };
    let schedulerAuthority = null;
    if (runId) {
      const saved = await stores.runStore.getRun(owner.tenantId, runId);
      if (saved?.ownerBetaSchedulerAuthority && saved.reason !== 'OWNER_BETA_CUTOVER_REVOKED') scheduledRevision = saved.ownerBetaSchedulerAuthority.cutoverRevision;
    }
    if (scheduledRevision) {
      const approved = await cutover(scheduledRevision, scheduledPins);
      schedulerAuthority = { cutoverRevision: approved.cutoverRevision, sourceSha: approved.sourceSha, manifestSha256: approved.manifestSha256 };
    }
    stores = createOwnerBetaCanonicalStores({ db: canonicalDb, storageKey, now, ...(schedulerAuthority ? { schedulerAuthority } : {}), guard: storeGuard });
    settings = createLunaSettings({ store: stores.settingsStore, now, assertOwner: ownerCheck });
    const guides = createGuideService({ store: stores.guideStore, assertOwner: ownerCheck, now, textOnly: true });
    const knowledge = createKnowledgeService({ store: stores.knowledgeStore, assertOwner: ownerCheck, now, textOnly: true, readGuidePolicies: (s, refs) => guides.policies(s, refs) });
    current = async () => { await stores.assertOwner(session); await proofService.assertCurrent(proof, owner); if (schedulerAuthority) await cutover(schedulerAuthority.cutoverRevision, schedulerAuthority); };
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
      if (result?.cutoverRevision) await cutover(result.cutoverRevision, schedulerAuthority ?? scheduledPins);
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
        await current(); await settings.runtime(session, runtime.revision); await knowledge.assertSnapshot(session, canonical);
        const latest = await privateSnapshot();
        if (latest.snapshotId !== beta.snapshotId || latest.sharedRevisionId !== beta.sharedRevisionId || latest.tenantRevisionId !== beta.tenantRevisionId) throw fail('KNOWLEDGE_CHANGED', 409);
      };
      durableGuard = guard;
      const betaPolicies = beta.policies.filter(p => !p.policyId?.startsWith('shared-')).map(p => ({ ...p, policyId: 'tenant-beta-' + p.policyId }));
      const policies = retrieveKnowledge({ ...canonical, policies: [...canonical.policies, ...betaPolicies] }, input.messages);
      const providerFetch = async (url, init) => {
        if (!modelUrls.has(String(url)) || init?.method !== 'POST' || init?.redirect !== 'manual') throw fail('OWNER_BETA_MODEL_OPERATION_DENIED', 403);
        await guard(); return safeFetch(url, init);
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
    const runs = createSupportRuns({ store: guardedStore, brain, now, maxDailyRuns: 10, manualSendEnabled: false,
      loadTarget: async (s, selection) => { await current(); const t = await live.readOwnedMessagingTarget(s, selection); return { ...t, supportEvidence: supportBrainEvidenceForTarget(t) }; },
      loadConversation: async (s, target) => { await current(); return live.readMessagingConversation(s, target); },
      loadSupportData: async (s, target, window) => { await current(); return live.readOwnedSupportData(s, target, window); } });
    await current();
    const result = await command({ session, settings, knowledge, privateSnapshot, runs, current, owner, proof, cutover, schedulerAuthority });
    await current();
    await validateResult(result);
    if (result?.runId) {
      const stored = await guardedStore.getRun(owner.tenantId, result.runId);
      if (!stored) throw fail('SUPPORT_RUN_NOT_FOUND', 404);
      const betaRef = supportConversationScope([proof.betaAccountId, stored.subjectId, stored.participantId, stored.licenseId, stored.leaseId, stored.conversationId]);
      const { ownerBetaCapability: _capability, ownerBetaSchedulerAuthority: _authority, ...publicResult } = result;
      return { ...publicResult, scopeId: betaRef, conversationRef: betaRef };
    }
    return result;
  }
  return Object.freeze({
    status: credentials => operation(credentials, async c => {
      const status = await c.settings.status(c.session), canonical = await c.knowledge.snapshot(c.session), beta = await c.privateSnapshot();
      return { enabled: status.enabled, keyConfigured: status.keyConfigured, usedRuns: status.usedRuns, remainingRuns: status.remainingRuns, terms: { ...status.terms, maxDailyRuns: 10 },
        settingsRevision: status.revision, canonicalKnowledgeRevision: canonical.tenantRevisionId, privateBetaKnowledgeRevision: beta.tenantRevisionId, schedulerConnected: typeof knowledgeCapability?.scheduleStatus === 'function' && (await knowledgeCapability.scheduleStatus(credentials, c.owner)).executionAvailable === true };
    }),
    create: (credentials, body) => {
      parseSupportRunCreate(body);
      if (body.idempotencyKey.startsWith('owner-beta-v1:')) throw fail('OWNER_BETA_MANUAL_KEY_INVALID', 400);
      return operation(credentials, async c => { await c.settings.runtime(c.session); return c.runs.create({ ...body, session: c.session }); });
    },
    get: (credentials, runId) => operation(credentials, c => c.runs.get({ session: c.session, runId }), { runId }),
    feedback: (credentials, runId, body) => operation(credentials, c => {
      if (!shape(body, ['decision', 'finalReply'])) throw fail('SUPPORT_RUN_FEEDBACK_INVALID', 400);
      return c.runs.feedback({ ...body, session: c.session, runId });
    }, { runId }),
    copied: (credentials, runId) => operation(credentials, c => c.runs.copied({ session: c.session, runId }), { runId }),
    scheduleStatus: credentials => scheduleMetadata(credentials, 'scheduleStatus'),
    setSchedule: (credentials, body) => body?.enabled === false ? scheduleMetadata(credentials, 'setSchedule', body) : operation(credentials, c => {
      if (typeof knowledgeCapability?.setSchedule !== 'function') throw fail('OWNER_BETA_SCHEDULER_NOT_CONNECTED');
      return knowledgeCapability.setSchedule(credentials, c.owner, body);
    }),
    assertSchedulerAuthority: (credentials, pin) => {
      const scheduledPins = resolvePins(pin);
      return operation(credentials, async c => {
      const approved = await cutover(null, scheduledPins), runtime = await c.settings.runtime(c.session);
      return { ...approved, lunaSettingsRevision: runtime.revision };
      }, { scheduledPins });
    },
    createScheduledNativeRun: (credentials, body) => {
      if (!shape(body, ['licenseId', 'conversationId', 'expectedLatestMessageId', 'idempotencyKey', 'cutoverRevision', 'releaseSha', 'manifestSha256'])
        || Object.keys(body).length !== 7 || !/^[a-f0-9-]{36}$/.test(body.cutoverRevision ?? '') || !/^owner-beta-v1:[a-f0-9]{64}$/.test(body.idempotencyKey ?? '')) throw fail('OWNER_BETA_SCHEDULED_RUN_INVALID', 400);
      const { cutoverRevision, releaseSha, manifestSha256, ...input } = body;
      const scheduledPins = resolvePins({ releaseSha, manifestSha256 });
      return operation(credentials, async c => { await c.settings.runtime(c.session); return c.runs.create({ ...input, session: c.session }); }, { scheduledRevision: cutoverRevision, scheduledPins });
    },
  });
}

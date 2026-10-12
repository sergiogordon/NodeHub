import { changeOwnerBetaContextConsent, finalizeOwnerBetaContext } from './owner-beta-context-consent.mjs';
import { changeOwnerBetaTesting } from './owner-beta-testing.mjs';
import { createOwnerBetaSessionProof } from './owner-beta-session-proof.mjs';
import { createProviderHttp, ProviderError } from './provider-http.mjs';
import { betaReadOnlyFetch, assertBetaSafety } from './beta-policy.mjs';
import { createD1KnowledgeStore } from './storage/d1-luna-knowledge.mjs';
import { createD1GuideStore } from './storage/d1-luna-guides.mjs';
import { createKnowledgeService } from './luna-knowledge.mjs';
import { createGuideService } from './luna-guides.mjs';
import { createD1WalletSessionStore } from './storage/d1-session-store.mjs';
import { ownerBetaRpcCall } from './owner-beta-rpc.mjs';
import { ownerBetaSafeFetch } from './owner-beta-safe-fetch.mjs';
import { createLiveData } from './live-data.mjs';
import { createOwnerBetaScheduler, OWNER_BETA_CANONICAL_ACCOUNT } from './owner-beta-scheduler.mjs';

/** Private capability running in beta's existing secret boundary. The broker
 * receives compiled reviewed evidence, never beta storage/session keys. */
export function createOwnerBetaContext({ env, fetchImpl = fetch, now = Date.now } = {}) {
  assertBetaSafety(env);
  if (env.NODEHUB_RELEASE_CHANNEL !== 'beta') throw new ProviderError('OWNER_BETA_CONTEXT_UNAVAILABLE', 503);
  const safeFetch = betaReadOnlyFetch(ownerBetaSafeFetch(fetchImpl));
  const request = createProviderHttp({ redactTransportErrors: true, fetchImpl: safeFetch });
  const proofs = createOwnerBetaSessionProof({ db: env.DB, requestUser: createProviderHttp({ redactTransportErrors: true, fetchImpl: safeFetch, maxBytes: 65536 }), now });
  async function snapshot(credentials, canonicalOwner) {
    const proof = await proofs.authorize(credentials, canonicalOwner);
    const session = { tenantId: proof.betaAccountId, subjectId: canonicalOwner.subjectId, walletAddress: canonicalOwner.walletAddress };
    const assertOwner = s => { if (s.tenantId !== session.tenantId || s.subjectId !== session.subjectId || s.walletAddress !== session.walletAddress) throw new ProviderError('OWNER_BETA_OWNER_REQUIRED', 403); };
    const guides = createGuideService({ store: createD1GuideStore({ db: env.DB, storageKey: env.NODEHUB_STORAGE_KEY }), assertOwner, now, textOnly: true });
    const knowledge = createKnowledgeService({ store: createD1KnowledgeStore({ db: env.DB, storageKey: env.NODEHUB_STORAGE_KEY }), assertOwner, now, textOnly: true, readGuidePolicies: (s, refs) => guides.policies(s, refs) });
    const result = await knowledge.snapshot(session);
    await proofs.assertCurrent(proof, canonicalOwner);
    return result;
  }
  function fixedOwner(owner) {
    if (owner?.tenantId !== OWNER_BETA_CANONICAL_ACCOUNT) throw new ProviderError('OWNER_BETA_OWNER_REQUIRED', 403);
  }
  // A fresh store per read avoids returning a cached bearer after logout or
  // token replacement. The existing beta key never leaves this boundary.
  async function current(handle, owner, supplied = null, identityOnly = false) {
    fixedOwner(owner);
    if (supplied && (!supplied || typeof supplied !== 'object' || Array.isArray(supplied)
      || Object.keys(supplied).sort().join(',') !== 'accessToken,sessionId')) throw new ProviderError('OWNER_BETA_CREDENTIALS_INVALID', 401);
    const db = typeof env.DB.withSession === 'function' ? env.DB.withSession('first-primary') : env.DB;
    const store = createD1WalletSessionStore({ db, storageKey: env.NODEHUB_STORAGE_KEY, now });
    const session = await store.loadSession(handle);
    if (!session || session.origin !== 'https://beta.unetworknodes.io' || session.subjectId !== owner.subjectId
      || session.walletAddress.toLowerCase() !== owner.walletAddress || session.accessExpires <= now() + 30_000 || session.expires <= now() + 30_000
      || supplied && (supplied.sessionId !== handle || supplied.accessToken !== session.accessToken)) throw new ProviderError('OWNER_BETA_SESSION_REQUIRED', 401);
    const credentials = { sessionId: handle, accessToken: session.accessToken };
    const proof = await (identityOnly ? proofs.authorizeIdentity : proofs.authorize)(credentials, owner);
    if (proof.betaAccountId !== session.tenantId) throw new ProviderError('OWNER_BETA_SESSION_REQUIRED', 401);
    return { proof, session, credentials };
  }
  async function scheduler(handle, owner, supplied = null, identityOnly = false) {
    const initial = await current(handle, owner, supplied, identityOnly);
    const issued = new WeakMap();
    const checked = async () => {
      const value = await current(handle, owner, supplied, identityOnly);
      if (value.proof.betaAccountId !== initial.proof.betaAccountId) throw new ProviderError('OWNER_BETA_SESSION_REQUIRED', 401);
      const proof = Object.freeze({ id: handle, betaAccountId: value.proof.betaAccountId, subjectId: owner.subjectId, walletAddress: owner.walletAddress, origin: value.session.origin });
      issued.set(proof, value); return proof;
    };
    const get = async proof => {
      const value = issued.get(proof);
      if (!value) throw new ProviderError('OWNER_BETA_PROOF_REQUIRED', 401);
      await (identityOnly ? proofs.assertCurrentIdentity : proofs.assertCurrent)(value.proof, owner, { verifyProvider: false });
      return value;
    };
    const live = createLiveData({ request });
    const db = typeof env.DB.withSession === 'function' ? env.DB.withSession('first-primary') : env.DB;
    return createOwnerBetaScheduler({ betaDb: db, betaAccountId: initial.proof.betaAccountId,
      releaseSha: env.OWNER_BETA_SOURCE_SHA, manifestSha256: env.OWNER_BETA_MANIFEST_SHA256, now, requireBetaSession: checked,
      executionEnabled: env.NODEHUB_BETA_SCHEDULER_ENABLED === '1',
      broker: {
        async assertSchedulerAuthority(proof, options) {
          const value = await get(proof);
          if (typeof env.OWNER_BETA_API?.assertSchedulerAuthority !== 'function') throw new ProviderError('OWNER_BETA_BROKER_UNAVAILABLE', 503);
          return ownerBetaRpcCall(env.OWNER_BETA_API, 'assertSchedulerAuthority', value.credentials, options);
        },
        async createScheduledNativeRun(proof, command) {
          const value = await get(proof);
          if (typeof env.OWNER_BETA_API?.createScheduledNativeRun !== 'function') throw new ProviderError('OWNER_BETA_BROKER_UNAVAILABLE', 503);
          return ownerBetaRpcCall(env.OWNER_BETA_API, 'createScheduledNativeRun', value.credentials, command);
        },
      },
      async discoverUnreadPage(proof, cursor) {
        const value = await get(proof);
        const page = await live.readUnreadMessagingConversationPage(value.session, { afterId: cursor });
        const candidates = [];
        for (const candidate of page.candidates) {
          await get(proof);
          const target = await live.readOwnedMessagingTarget(value.session, candidate);
          const record = await live.readMessagingConversation(value.session, target);
          await get(proof);
          if (record?.hasMore !== false) throw new ProviderError('OWNER_BETA_CONVERSATION_INCOMPLETE', 503);
          if (target.eligibility?.isEligible !== true || record.isArchived === true || record.conversation.unoBlockedAt || record.conversation.uloBlockedAt) continue;
          const newest = [...record.messages].sort((a,b) => a.sentAt.localeCompare(b.sentAt) || a.id.localeCompare(b.id)).at(-1);
          if (!newest || newest.senderUserId === owner.subjectId || newest.senderUserId !== record.conversation.uloUserId) continue;
          candidates.push({ licenseId: candidate.licenseId, conversationId: candidate.conversationId, latestMessageId: newest.id });
        }
        return { coverage: page.nextCursor ? 'partial' : 'complete', nextCursor: page.nextCursor, candidates };
      },
    });
  }
  async function scheduleStatus(credentials, canonicalOwner) {
    return (await scheduler(credentials?.sessionId, canonicalOwner, credentials, true)).status();
  }
  async function setSchedule(credentials, canonicalOwner, body) {
    const service = await scheduler(credentials?.sessionId, canonicalOwner, credentials, body?.enabled === false);
    await service.setSchedule(body);
    // Mutations and reads share the public verified capability shape.
    return service.status();
  }
  async function tick(canonicalOwner, event = {}) {
    fixedOwner(canonicalOwner);
    const db = typeof env.DB.withSession === 'function' ? env.DB.withSession('first-primary') : env.DB;
    const rows = (await db.prepare("SELECT session_id FROM owner_beta_schedules WHERE canonical_account_id=? AND subject_id=? AND enabled=1 LIMIT 2").bind(canonicalOwner.tenantId, canonicalOwner.subjectId).all()).results;
    if (!rows?.length) return { state: 'disabled', processed: 0 };
    if (rows.length !== 1) throw new ProviderError('OWNER_BETA_SCHEDULE_AMBIGUOUS', 409);
    return (await scheduler(rows[0].session_id, canonicalOwner)).tick(event);
  }
  async function setTesting(credentials, canonicalOwner, body) {
    fixedOwner(canonicalOwner);
    const proof = await proofs.authorize(credentials, canonicalOwner);
    await proofs.assertCurrent(proof, canonicalOwner);
    if (body?.action === 'context_consent' || body?.action === 'context_finalize') {
      if (env.OWNER_BETA_CONTEXT_72H_ENABLED !== '1') throw new ProviderError('OWNER_BETA_CONTEXT_NOT_ACTIVATED',409);
      return body.action === 'context_consent' ? changeOwnerBetaContextConsent(env.DB,proof,body,now) : finalizeOwnerBetaContext(env.DB,proof,body,now);
    }
    return changeOwnerBetaTesting(env.DB, proof, body, now);
  }
  return Object.freeze({ snapshot, scheduleStatus, setSchedule, tick, setTesting });
}

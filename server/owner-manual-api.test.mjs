import { readOwnerBetaTesting, changeOwnerBetaTesting } from './owner-beta-testing.mjs';
import { createOwnerBetaSessionProof } from './owner-beta-session-proof.mjs';
import { createProviderHttp } from './owner-manual-provider-http.mjs';
import { createSupportRun as browserCreateSupportRun } from '../src/lib/bff-client.ts';
import { supportConversationScope } from './support-runs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { parseStorageKey, deriveStorageKey, sealString } from './storage/cloudflare-crypto.mjs';
import { createOwnerManualApi } from './owner-manual-api.mjs';
import { ownerBetaRpcReply, ownerBetaRpcCall } from './owner-beta-rpc.mjs';
import { createOwnerManualCanonicalStores, OWNER_BETA_ACCOUNT_ID } from './owner-manual-canonical-store.mjs';
import { createSqliteD1 } from './storage/d1-sqlite-shim.mjs';
import { readMigrationSql } from './storage/migration-fixtures.mjs';
import { createD1SupportAISettingsStore } from './storage/d1-support-ai-settings.mjs';
import { createD1SupportBrainStore } from './storage/d1-support-brain-store.mjs';
import { createD1KnowledgeStore } from './storage/d1-luna-knowledge.mjs';
import { createD1WalletSessionStore } from './storage/d1-session-store.mjs';
import { createKnowledgeService } from './luna-knowledge.mjs';
import { BETA_CONTEXT_ACCOUNT_ID, BETA_CONTEXT_DISCLOSURE, BETA_CONTEXT_DISCLOSURE_HASH, changeOwnerBetaContextConsent, finalizeOwnerBetaContext } from './owner-beta-context-consent.mjs';
import { readFileSync } from 'node:fs';
import { LUNA_TERMS } from './support-ai-settings.mjs';
import { ACCOUNT_DISCLOSURE } from './owner-manual-account-disclosure.mjs';

// Entirely synthetic identities, bearer, credential and upstream responses.
// Two native databases retain their own encryption keys; no network is used.
const OWNER = Object.freeze({ tenantId: OWNER_BETA_ACCOUNT_ID, subjectId: 'local-broker-owner', walletAddress: '0x' + '12'.repeat(20) });
const BETA_ID = BETA_CONTEXT_ACCOUNT_ID, SESSION_ID = 's'.repeat(43);
const CANONICAL_KEY = 'ab'.repeat(32), BETA_KEY = 'cd'.repeat(32);
const BEARER = 'synthetic-transient-beta-bearer-only', MODEL_KEY = 'sk-local-synthetic-model-key-only';
const TIME = Date.parse('2026-10-09T12:00:00.000Z');
const credentials = Object.freeze({ sessionId: SESSION_ID, accessToken: BEARER });
const input = (key = 'local-native-one') => ({ licenseId: 'local-license', conversationId: 'local-conversation', expectedLatestMessageId: 'local-question', idempotencyKey: key });
const identity = () => { const sub = 'web3:ethereum:' + OWNER.walletAddress; return { id: OWNER.subjectId, identities: [{ id: sub, user_id: OWNER.subjectId, provider: 'web3', identity_data: { sub } }] }; };

async function receipt(db, stamp, { action = 'accept_terms', decision = 'declined', retain = false } = {}) {
  if (!retain) await db.prepare('DELETE FROM account_acceptance_events').run();
  await db.prepare('DELETE FROM account_acceptance').run();
  const revision = randomUUID();
  const values = [BETA_ID, OWNER.subjectId, revision, ACCOUNT_DISCLOSURE.termsVersion, ACCOUNT_DISCLOSURE.privacyVersion, ACCOUNT_DISCLOSURE.googleVersion, decision, stamp, stamp, action];
  await db.prepare('INSERT INTO account_acceptance(account_id,subject_id,revision,terms_version,privacy_version,google_version,google_decision,accepted_at,updated_at,action,mutation_id) VALUES(?,?,?,?,?,?,?,?,?,?,?)').bind(...values, randomUUID()).run();
  await db.prepare('INSERT INTO account_acceptance_events(account_id,subject_id,revision,terms_version,privacy_version,google_version,google_decision,accepted_at,recorded_at,action,id) VALUES(?,?,?,?,?,?,?,?,?,?,?)').bind(...values, randomUUID()).run();
}
async function publish(service, session, text, key) {
  const status = await service.status(session);
  const draft = await service.command(session, { action: 'save', revision: status.revision, text });
  return service.command(session, { action: 'publish', revision: draft.revision, draftId: draft.draft.id, reviewed: true, reviewedIssues: draft.draft.issues, idempotencyKey: key });
}
async function harness(t, { resumed = true } = {}) {
  const canonicalDb = createSqliteD1(), betaDb = createSqliteD1();
  for (const db of [canonicalDb, betaDb]) db.exec(readMigrationSql());
  betaDb.exec(readFileSync(new URL('../owner-beta-migrations/beta/0034_owner_beta_context_consent.sql',import.meta.url),'utf8'));
  t.after(() => { canonicalDb.close(); betaDb.close(); });
  const state = { now: TIME, calls: [], modelPackets: [], tone: true, modelMode: 'safe', onFetch: null, conversationSubject: OWNER.subjectId, licenseWallet: OWNER.walletAddress, messageId: 'local-question', schedule: { enabled: true, revision: randomUUID() } };
  const now = () => state.now, stamp = new Date(TIME - 1000).toISOString();
  for (const [db, id] of [[canonicalDb, OWNER.tenantId], [betaDb, BETA_ID]]) await db.prepare("INSERT INTO accounts(id,unetwork_subject,wallet_address,plan_id,created_at,updated_at) VALUES(?,?,?,'pilot',?,?)").bind(id, OWNER.subjectId, OWNER.walletAddress, stamp, stamp).run();
  const org = 'org_' + '33'.repeat(16);
  for (const [db, id] of [[canonicalDb, OWNER.tenantId], [betaDb, BETA_ID]]) {
    await db.prepare('INSERT INTO organizations(id,account_id,name,created_at) VALUES(?,?,?,?)').bind(org, id, 'Synthetic owner', stamp).run();
    await db.prepare("INSERT INTO organization_members(organization_id,account_id,subject_id,wallet_address,role,created_at) VALUES(?,?,?,?,'owner',?)").bind(org, id, OWNER.subjectId, OWNER.walletAddress, stamp).run();
  }
  const betaSessions = createD1WalletSessionStore({ db: betaDb, storageKey: BETA_KEY, now });
  betaSessions.sessions.set(SESSION_ID, { tenantId: BETA_ID, organizationId: org, subjectId: OWNER.subjectId, walletAddress: OWNER.walletAddress, chainId: 1, origin: 'https://beta.unetworknodes.io', accessToken: BEARER, refreshToken: 'synthetic-beta-refresh-only', accessExpires: TIME + 3600000, expires: TIME + 7200000 });
  betaSessions.persist(); await betaSessions.flush();
  await receipt(betaDb, stamp);
  const settingsStore = createD1SupportAISettingsStore({ db: canonicalDb, storageKey: CANONICAL_KEY });
  let settings = { revision: randomUUID(), updatedAt: stamp, enabled: true, apiKey: MODEL_KEY, termsVersion: LUNA_TERMS.version, accessVerifiedAt: stamp, consentAcceptedAt: stamp };
  await settingsStore.save(OWNER.tenantId, OWNER.subjectId, null, settings);
  const canonicalKnowledge = createKnowledgeService({ store: createD1KnowledgeStore({ db: canonicalDb, storageKey: CANONICAL_KEY }), now, textOnly: true, assertOwner: s => assert.equal(s.tenantId, OWNER.tenantId) });
  const betaKnowledge = createKnowledgeService({ store: createD1KnowledgeStore({ db: betaDb, storageKey: BETA_KEY }), now, textOnly: true, assertOwner: s => assert.equal(s.tenantId, BETA_ID) });
  await publish(canonicalKnowledge, OWNER, 'Restart the app and check your connection.', 'local-canonical-publish');
  await publish(betaKnowledge, { ...OWNER, tenantId: BETA_ID }, 'Check your connection and restart the app.', 'local-beta-publish');
  const conversation = () => ({ id: 'local-conversation', licenseId: 'local-license', leaseId: 'local-lease', unoUserId: state.conversationSubject, uloUserId: 'local-customer', unoBlockedAt: null, uloBlockedAt: null, createdAt: stamp, updatedAt: stamp });
  const fetchImpl = async (url, options = {}) => {
    const parsed = new URL(url), route = parsed.pathname.split('/').at(-1);
    assert.equal(options.redirect, 'manual');
    assert.ok(['api.unityedge.io', 'api.openai.com'].includes(parsed.hostname), 'Unexpected egress is denied by test transport');
    const body = options.body ? JSON.parse(options.body) : undefined;
    state.calls.push({ url: String(url), method: options.method, route, body });
    if (state.onFetch) { const override = await state.onFetch({ route, body, options }); if (override instanceof Response) return override; }
    if (parsed.hostname === 'api.openai.com') {
      assert.equal(options.method, 'POST'); assert.equal(options.headers.authorization, 'Bearer ' + MODEL_KEY);
      assert.ok(['/v1/responses/input_tokens', '/v1/responses'].includes(parsed.pathname));
      if (route === 'input_tokens') return Response.json({ input_tokens: 16000 });
      assert.equal(body.model, 'gpt-6-luna'); assert.equal(body.store, false); assert.equal(body.tools, undefined);
      const packet = JSON.parse(body.input); state.modelPackets.push(packet);
      const policy = packet.policies.find(p => p.policyId.startsWith('tenant-beta-'));
      assert.ok(policy, 'Real isolated beta knowledge participates in grounded policy retrieval');
      const unsafe = state.modelMode === 'unsafe' || state.modelMode === 'unsafe-final' && packet.phase === 'tone_review';
      const draft = unsafe ? 'Please send your password.' : state.modelMode === 'ungrounded' ? 'Your payment will arrive tomorrow.' : policy.content;
      const output = { replyNeeded: true, intent: 'general', issueSummary: 'Local connection question', customerDraft: draft, escalationRecommended: false, escalationReason: null, missingFacts: [], usedPolicyIds: [policy.policyId], claimSupport: [{ claim: draft, sourceIds: [policy.policyId] }], toneCheck: { enthusiastic: state.tone, sympathetic: true, naturalSpokenEnglish: true, personableCare: true, revised: false } };
      return Response.json({ status: 'completed', usage: { input_tokens: 16000, output_tokens: 100 }, output: [{ type: 'message', content: [{ type: 'output_text', text: state.modelMode === 'malformed' ? 'not-json' : JSON.stringify(output) }] }] });
    }
    assert.equal(options.headers.authorization, 'Bearer ' + BEARER);
    if (route === 'user') { assert.equal(options.method, 'GET'); return state.userRedirect ? new Response(null, { status: 302, headers: { location: 'https://forbidden.invalid/' } }) : Response.json(state.user ?? identity()); }
    assert.equal(options.method, 'POST');
    switch (route) {
      case 'licenses_get_all_ids': return Response.json([{ id: 'local-license', alias: 'Local node', isBound: true, isLeased: true, attested: null }]);
      case 'licenses_get_licenses': return Response.json([{ id: 'local-license', alias: 'Local node', ownerWalletAddress: state.licenseWallet, isLeased: true, leaseUserId: 'local-customer', flagged: false, isOnline: true, uptime: 0.98 }]);
      case 'get_lease_id_by_license': return Response.json({ leaseCode: 'local-lease', startAt: '2026-09-01T00:00:00Z', endAt: '2027-09-01T00:00:00Z', sharePercentage: 37, minUptimePercentage: 60 });
      case 'messaging_conversation_get_for_lease': return Response.json(conversation());
      case 'messaging_contact_eligibility_get': return Response.json([{ activeLeaseId: 'local-lease', conversationId: 'local-conversation', isEligible: true, reason: 'OK', unoUserId: OWNER.subjectId, uloUserId: 'local-customer', unoOptedIn: true, uloOptedIn: true }]);
      case 'messaging_conversation_get': return Response.json({ conversation: conversation(), userRole: 'uno', myOptIn: true, theirOptIn: true, isArchived: false, hasMore: false, messages: [{ id: state.messageId, conversationId: 'local-conversation', senderUserId: 'local-customer', body: 'How can I check my connection?', sentAt: new Date(state.messageSentAt ?? state.now - 1000).toISOString(), readAt: null }] });
      case 'statistics_license_daily': case 'rewards_get_withdrawals': return Response.json([]);
      case 'kyc_get_status': return Response.json({ status: 'unknown', isVerified: false });
      default: assert.fail('No synthetic provider contract for ' + route);
    }
  };
  const proofs = createOwnerBetaSessionProof({ db: betaDb, requestUser: createProviderHttp({ fetchImpl }), now });
  const control = async body => { const proof = await proofs.authorize(credentials, OWNER); const row = await betaDb.prepare('SELECT updated_at FROM sessions WHERE id=?').bind(proof.sessionId).first(); const pinned={...proof,sessionUpdatedAt:row.updated_at};return body?.action==='context_consent'?changeOwnerBetaContextConsent(betaDb,pinned,body,now):body?.action==='context_finalize'?finalizeOwnerBetaContext(betaDb,pinned,body,now):changeOwnerBetaTesting(betaDb,pinned,body,now); };
  await control({action:'context_consent',decision:'accept',expectedRevision:null,mutationId:randomUUID(),disclosureVersion:BETA_CONTEXT_DISCLOSURE.version,disclosureHash:BETA_CONTEXT_DISCLOSURE_HASH});
  if (resumed) await control({ paused: false, expectedRevision: null, mutationId: randomUUID() });
  const context = {
    setTesting: (_credentials, _owner, body) => control(body),
    snapshot: () => betaKnowledge.snapshot({ ...OWNER, tenantId: BETA_ID }),
    scheduleStatus: async (_credentials, owner) => {
      assert.equal(owner.tenantId, OWNER.tenantId);
      return { ...state.schedule, executionContext: 'owner-beta-native', nextMessageRun: null, scheduleTimezone: 'America/Chicago', executionAvailable: false, executionGateCode: 'OWNER_BETA_SCHEDULER_DISABLED' };
    },
    setSchedule: async (_credentials, owner, body) => {
      assert.equal(owner.tenantId, OWNER.tenantId);
      if (body.enabled) throw Object.assign(new Error('disabled'), { code: 'OWNER_BETA_SCHEDULER_DISABLED' });
      if (body.expectedRevision !== state.schedule.revision) throw Object.assign(new Error('changed'), { code: 'OWNER_BETA_SCHEDULE_CHANGED' });
      state.schedule = { enabled: false, revision: randomUUID() };
      return state.schedule;
    },
  };
  const api = () => createOwnerManualApi({ canonicalDb, betaDb, storageKey: CANONICAL_KEY, knowledgeCapability: context, fetchImpl, now });
  const stores = createOwnerManualCanonicalStores({ db: canonicalDb, storageKey: CANONICAL_KEY, now, betaAccountId: BETA_ID });
  return { api, control, canonicalDb, betaDb, state, stores, canonicalKnowledge, betaKnowledge, production: createD1SupportBrainStore({ db: canonicalDb, storageKey: CANONICAL_KEY }), async settings(patch = {}) { const previous = settings.revision; settings = { ...settings, ...patch, revision: randomUUID() }; await settingsStore.save(OWNER.tenantId, OWNER.subjectId, previous, settings); }, count: async () => (await stores.counts()).total };
}

test('native two-database broker status is token-free and current Terms authorize Google-declined access', async t => {
  const h = await harness(t), status = await h.api().status(credentials);
  assert.equal(status.enabled, true); assert.equal(status.keyConfigured, true); assert.equal(status.usedRuns, 0); assert.equal(status.remainingRuns, 50);
  assert.equal(status.terms.maxRuns, 50); assert.equal(status.terms.maxDailyRuns, 10); assert.equal(status.schedulerConnected, true);
  assert.ok(status.canonicalKnowledgeRevision); assert.ok(status.privateBetaKnowledgeRevision);
  assert.doesNotMatch(JSON.stringify(status), /synthetic-transient|sk-local|ciphertext|accessToken|storageKey/);
  assert.ok(h.state.calls.every(c => c.route === 'user'));
  await receipt(h.betaDb, new Date(TIME - 1000).toISOString(), { action: 'revoke_google', decision: 'revoked', retain: true });
  assert.equal((await h.api().status(credentials)).enabled, false, 'A changed base acceptance revision needs fresh separate beta scope');
});

test('owner can inspect and clear stale schedule metadata without current Terms while execution stays disabled', async t => {
  for (const consentState of ['missing', 'outdated']) {
    const h = await harness(t);
    if (consentState === 'missing') await h.betaDb.prepare('DELETE FROM account_acceptance').run();
    else await h.betaDb.prepare("UPDATE account_acceptance SET terms_version='old'").run();
    const status = await h.api().scheduleStatus(credentials);
    assert.equal(status.enabled, true);
    assert.equal(status.executionAvailable, false);
    assert.equal(status.executionGateCode, 'OWNER_BETA_SCHEDULER_DISABLED');
    assert.equal(status.nextMessageRun, null);

    const disabled = await h.api().setSchedule(credentials, { enabled: false, expectedRevision: status.revision, mutationId: randomUUID() });
    assert.equal(disabled.enabled, false);
    assert.equal(disabled.executionAvailable, false);
    assert.equal(disabled.executionGateCode, 'OWNER_BETA_SCHEDULER_DISABLED');
    assert.equal(disabled.nextMessageRun, null);
    await assert.rejects(() => h.api().setSchedule(credentials, { enabled: true, expectedRevision: disabled.revision, mutationId: randomUUID() }), { code: 'OWNER_BETA_ACCEPTANCE_REQUIRED' });
    assert.throws(() => h.api().setSchedule(credentials, { enabled: false, expectedRevision: null, mutationId: 'invalid' }), { code: 'OWNER_BETA_SCHEDULE_INVALID' });
  }
  const current = await harness(t), status = await current.api().scheduleStatus(credentials);
  await assert.rejects(() => current.api().setSchedule(credentials, { enabled: true, expectedRevision: status.revision, mutationId: randomUUID() }), { code: 'OWNER_BETA_SCHEDULER_DISABLED' });
});

test('real native target/conversation plus encrypted policies produce copy-only reviewed draft; replay and restart never reserve twice', async t => {
  const h = await harness(t), run = await h.api().create(credentials, input());
  assert.equal(run.availability, 'generated', JSON.stringify(run)); assert.equal(run.deliveryPermission, 'copy_only'); assert.match(run.customerDraft, /connection/);
  assert.equal(run.reason, null); assert.equal(run.verifiedSentAt, null); assert.ok(run.reviewReasons.includes('operator_review'));
  assert.equal(run.pilotBudget.maxRuns, 50); assert.equal(run.pilotBudget.reservationMicroUsd, 100000); assert.equal(run.pilotBudget.settlement, 'reserved_no_refund');
  assert.ok(run.provenance.knowledgeSnapshot); assert.ok(run.provenance.betaKnowledgeSnapshot);
  assert.equal(h.state.modelPackets.length, 2); assert.ok(h.state.modelPackets.every(p => p.transcript.some(m => m.body === 'How can I check my connection?')));
  const replay = await h.api().create(credentials, input()); assert.equal(replay.runId, run.runId); assert.equal(h.state.modelPackets.length, 2); assert.equal(await h.count(), 1);
  await assert.rejects(h.production.getRun(OWNER.tenantId, run.runId), {code:'SUPPORT_RUN_NOT_FOUND'});
  const native = await h.stores.runStore.getRun(OWNER.tenantId, run.runId); assert.equal(native.deliveryPermission, 'copy_only');
  assert.equal((await h.api().get(credentials, run.runId)).customerDraft, run.customerDraft);
  const approved = await h.api().feedback(credentials, run.runId, { decision: 'approved_unchanged', finalReply: run.customerDraft });
  assert.equal(approved.deliveryPermission, 'copy_only'); assert.equal(approved.finalReply, run.customerDraft);
  assert.ok((await h.api().copied(credentials, run.runId)).copiedAt);
  assert.equal(await h.count(), 1);
  for (const db of [h.canonicalDb, h.betaDb]) {
    const rows = await db.prepare('SELECT payload FROM luna_knowledge').all(); assert.doesNotMatch(JSON.stringify(rows), /Restart the app|Check your connection/);
  }
  assert.doesNotMatch(JSON.stringify(await h.canonicalDb.prepare('SELECT payload FROM support_ai_settings UNION ALL SELECT payload FROM support_runs').all()), /sk-local|Check your connection|synthetic-transient/);
  assert.doesNotMatch(JSON.stringify(await h.betaDb.prepare('SELECT encrypted_access_token,encrypted_refresh_token FROM sessions').all()), /synthetic-transient|synthetic-beta-refresh/);
  assert.equal((await h.betaDb.prepare('SELECT COUNT(*) AS n FROM support_runs').first()).n, 0);
});

test('safe grounded final tone failure remains usable with honest owner review warning', async t => {
  const h = await harness(t); h.state.tone = false;
  const run = await h.api().create(credentials, input());
  assert.equal(run.availability, 'generated'); assert.ok(run.customerDraft); assert.equal(run.deliveryPermission, 'copy_only');
  assert.ok(run.reviewReasons.includes('tone_review_required')); assert.equal(run.provenance.toneCheck.enthusiastic, false);
  assert.equal(h.state.modelPackets.length, 2); assert.equal(await h.count(), 1);
});

for (const mode of ['malformed', 'unsafe', 'unsafe-final', 'ungrounded']) test(`native ${mode} model response is blocked and its reservation is never refunded`, async t => {
  const h = await harness(t); h.state.modelMode = mode;
  const failed = await h.api().create(credentials, input());
  assert.equal(failed.availability, 'unavailable'); assert.equal(failed.customerDraft, null); assert.equal(failed.deliveryPermission, 'prohibited'); assert.ok(failed.reason);
  const calls = h.state.modelPackets.length; h.state.modelMode = 'safe';
  assert.equal((await h.api().create(credentials, input())).runId, failed.runId); assert.equal(h.state.modelPackets.length, calls); assert.equal(await h.count(), 1);
});

test('malformed RPC and caller-supplied identity or unsigned receipt never reserve or reach model transport', async t => {
  const h = await harness(t);
  for (const value of [null, [], {}, { ...credentials, tenantId: OWNER.tenantId }, { ...credentials, accepted: true }, { ...credentials, sessionId: 's'.repeat(42) }]) await assert.rejects(h.api().status(value));
  for (const body of [null, [], {}, { ...input(), session: OWNER }, { ...input(), tenantId: OWNER.tenantId }, { ...input(), deliveryPermission: 'manual_send' }]) await assert.rejects(async () => h.api().create(credentials, body), e => e.code === 'SUPPORT_RUN_REQUEST_INVALID');
  assert.equal(await h.count(), 0); assert.equal(h.state.modelPackets.length, 0);
});

test('foreign conversation, license owner and stale selected message are rejected before reservation', async t => {
  const h = await harness(t);
  h.state.conversationSubject = 'foreign-owner'; await assert.rejects(h.api().create(credentials, input()), e => e.code === 'UPSTREAM_SUBJECT_MISMATCH');
  h.state.conversationSubject = OWNER.subjectId; h.state.licenseWallet = '0x' + '34'.repeat(20); await assert.rejects(h.api().create(credentials, input()), e => e.code === 'UPSTREAM_SUBJECT_MISMATCH');
  h.state.licenseWallet = OWNER.walletAddress; await assert.rejects(h.api().create(credentials, { ...input(), expectedLatestMessageId: 'obsolete-message' }), e => e.code === 'SUPPORT_RUN_STALE_INPUT');
  assert.equal(await h.count(), 0); assert.equal(h.state.modelPackets.length, 0);
});

test('missing affirmative Terms ledger, revoked beta session and canonical owner membership block dispatch', async t => {
  const h = await harness(t);
  await h.betaDb.prepare('DELETE FROM account_acceptance_events').run();
  await assert.rejects(h.api().create(credentials, input()), e => e.code === 'OWNER_BETA_ACCEPTANCE_REQUIRED');
  await receipt(h.betaDb, new Date(TIME - 1000).toISOString()); await h.betaDb.prepare('DELETE FROM sessions').run();
  await assert.rejects(h.api().create(credentials, input()), e => e.code === 'OWNER_BETA_SESSION_REQUIRED');
  await h.canonicalDb.prepare("UPDATE organization_members SET role='admin'").run();
  await assert.rejects(h.api().status(credentials), e => e.code === 'OWNER_BETA_OWNER_REQUIRED');
  assert.equal((await h.canonicalDb.prepare('SELECT COUNT(*) AS n FROM support_runs').first()).n, 0); assert.equal(h.state.modelPackets.length, 0);
});

for (const kind of ['settings', 'canonical-knowledge', 'beta-knowledge', 'latest-message']) test(`${kind} revision change during draft discards stale result without refund`, async t => {
  const h = await harness(t); let changed = false;
  h.state.onFetch = async ({ route }) => {
    if (route !== 'responses' || changed) return; changed = true;
    if (kind === 'settings') await h.settings();
    if (kind === 'canonical-knowledge') await publish(h.canonicalKnowledge, OWNER, 'Restart the app and check the connection again.', 'canonical-revision');
    if (kind === 'beta-knowledge') await publish(h.betaKnowledge, { ...OWNER, tenantId: BETA_ID }, 'Check your connection again and restart the app.', 'beta-revision');
    if (kind === 'latest-message') h.state.messageId = 'later-question';
  };
  const run = await h.api().create(credentials, input());
  assert.equal(run.customerDraft, null); assert.equal(run.deliveryPermission, 'prohibited'); assert.equal(run.availability, 'unavailable');
  assert.equal(run.reason, kind === 'settings' ? 'LUNA_SETTINGS_CHANGED' : kind === 'latest-message' ? 'SUPPORT_RUN_STALE_INPUT' : 'KNOWLEDGE_CHANGED');
  assert.equal(await h.count(), 1);
});

test('session revocation during model completion refuses result and retains canonical reservation', async t => {
  const h = await harness(t); let changed = false;
  h.state.onFetch = async ({ route }) => { if (route === 'responses' && !changed) { changed = true; await h.betaDb.prepare('DELETE FROM sessions').run(); } };
  await assert.rejects(h.api().create(credentials, input()), e => e.code === 'OWNER_BETA_SESSION_REQUIRED');
  assert.equal(await h.count(), 1); assert.equal(h.state.modelPackets.length, 1);
  const stored = await h.canonicalDb.prepare('SELECT run_id FROM support_runs').first();
  const native = await h.stores.runStore.getRun(OWNER.tenantId, stored.run_id); assert.equal(native.customerDraft, null); assert.equal(native.deliveryPermission, 'prohibited');
});

test('a fresh acceptance mutation during model completion invalidates the pinned RPC without refund or fake backfill', async t => {
  const h = await harness(t); let changed = false;
  h.state.onFetch = async ({ route }) => { if (route === 'responses' && !changed) { changed = true; await receipt(h.betaDb, new Date(TIME - 500).toISOString(), { action: 'revoke_google', decision: 'revoked', retain: true }); } };
  await assert.rejects(h.api().create(credentials, input()), e => e.code === 'OWNER_BETA_PROOF_CHANGED');
  assert.equal(await h.count(), 1); assert.equal(h.state.modelPackets.length, 1);
  h.state.onFetch = null;
  assert.equal((await h.api().status(credentials)).enabled, false, 'Base Terms remain valid but a changed acceptance revision requires fresh separate72 scope');
  assert.equal((await h.betaDb.prepare('SELECT COUNT(*) AS n FROM account_acceptance_events').first()).n, 2);
});

test('provider actual subject and authenticated web3 wallet override caller metadata and cannot authorize a foreign identity', async t => {
  const h = await harness(t);
  for (const user of [{ id: 'foreign-subject', identities: identity().identities }, { id: OWNER.subjectId, identities: [], user_metadata: { walletAddress: OWNER.walletAddress } }]) {
    h.state.user = user;
    await assert.rejects(h.api().create(credentials, input()), e => e.code === 'OWNER_BETA_IDENTITY_UNVERIFIED');
  }
  assert.equal(await h.count(), 0); assert.equal(h.state.modelPackets.length, 0);
});

const historical = (suffix, when) => ({ ...OWNER, runId: 'local-history-' + suffix, scopeId: 'local-scope-' + suffix, idempotencyKey: 'local-key-' + suffix, conversationId: 'local-conversation', licenseId: 'local-license', reason: 'RUN_IN_PROGRESS', availability: 'unavailable', deliveryPermission: 'prohibited', customerDraft: null, createdAt: new Date(when).toISOString(), updatedAt: new Date(when).toISOString(), leaseExpiresAt: new Date(when + 300000).toISOString() });
test('production and beta share the single ten-per-UTC-day reservation limit with no failure refund', async t => {
  const h = await harness(t);
  for (let i = 0; i < 9; i++) await h.production.claimRun(historical('daily-' + i, TIME));
  h.state.modelMode = 'malformed'; await h.api().create(credentials, input());
  assert.equal(await h.count(), 10); assert.equal((await h.api().status(credentials)).remainingRuns, 40);
  const calls = h.state.modelPackets.length;
  await assert.rejects(h.api().create(credentials, input('daily-over')), e => e.code === 'SUPPORT_RUN_DAILY_LIMIT' && e.status === 429);
  assert.equal(await h.count(), 10); assert.equal(h.state.modelPackets.length, calls);
});

test('forty-nine original native reservations leave exactly one cumulative beta reservation across new API runtimes', async t => {
  const h = await harness(t);
  for (let i = 0; i < 49; i++) await h.production.claimRun(historical('lifetime-' + i, TIME - (Math.floor(i / 10) + 1) * 86400000));
  assert.equal((await h.api().status(credentials)).remainingRuns, 1);
  const last = await h.api().create(credentials, input()); assert.equal(last.availability, 'generated');
  const calls = h.state.modelPackets.length;
  assert.equal((await h.api().create(credentials, input())).runId, last.runId);
  await assert.rejects(h.api().create(credentials, input('lifetime-over')), e => e.code === 'SUPPORT_RUN_PILOT_LIMIT' && e.status === 429);
  assert.equal(await h.count(), 50); assert.equal(h.state.modelPackets.length, calls); assert.equal((await h.api().status(credentials)).remainingRuns, 0);
});

test('disabled native setting remains readable but denies model dispatch without changing its credential or budget', async t => {
  const h = await harness(t); await h.settings({ enabled: false });
  const status = await h.api().status(credentials); assert.equal(status.enabled, false); assert.equal(status.keyConfigured, true);
  await assert.rejects(h.api().create(credentials, input()), e => e.code === 'SUPPORT_ASSIST_DISABLED');
  assert.equal(await h.count(), 0); assert.equal(h.state.modelPackets.length, 0);
});

test('review/copy cannot promote to send and stale conversation invalidates review without spending again', async t => {
  const h = await harness(t), run = await h.api().create(credentials, input());
  for (const body of [{ decision: 'approved_unchanged', finalReply: run.customerDraft, verifiedSentAt: new Date(TIME).toISOString() }, { decision: 'approved_unchanged', finalReply: run.customerDraft, deliveryPermission: 'manual_send' }]) await assert.rejects(h.api().feedback(credentials, run.runId, body), e => e.code === 'SUPPORT_RUN_FEEDBACK_INVALID');
  await h.api().feedback(credentials, run.runId, { decision: 'approved_unchanged', finalReply: run.customerDraft });
  h.state.messageId = 'new-unanswered-message';
  await assert.rejects(h.api().feedback(credentials, run.runId, { decision: 'approved_unchanged', finalReply: run.customerDraft }), e => e.code === 'SUPPORT_RUN_STALE_INPUT');
  await assert.rejects(h.api().copied(credentials, run.runId), e => e.code === 'SUPPORT_RUN_STALE_INPUT');
  assert.equal(await h.count(), 1); assert.equal(h.state.modelPackets.length, 2);
  assert.equal(h.api().send, undefined); assert.equal(h.api().verifiedSent, undefined);
});

test('provider redirects are refused and transport errors never expose transient credentials in errors or logs', async t => {
  const h = await harness(t), logs = [];
  t.mock.method(console, 'error', (...args) => logs.push(args));
  h.state.onFetch = ({ route }) => { if (route === 'user') throw Object.assign(Error(BEARER + ' ' + MODEL_KEY), { cause: Error(BEARER) }); };
  await assert.rejects(h.api().status(credentials), error => error.code === 'OWNER_BETA_IDENTITY_UNVERIFIED' && !String(error).includes(BEARER));
  assert.doesNotMatch(JSON.stringify(logs), /synthetic-transient|sk-local/);
  h.state.onFetch = null; h.state.userRedirect = true;
  await assert.rejects(h.api().status(credentials), e => e.code === 'OWNER_BETA_IDENTITY_UNVERIFIED');
  assert.ok(h.state.calls.every(c => c.url === 'https://api.unityedge.io/auth/v1/user'));
  assert.equal(await h.count(), 0); assert.equal(h.state.modelPackets.length, 0);
});

for (const phase of ['claim', 'complete']) test(`last encrypted ${phase} envelope cannot bypass a newly changed settings revision`, async t => {
  const h = await harness(t); let changed = false;
  const encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
  t.mock.method(crypto.subtle, 'encrypt', async (...args) => {
    const encrypted = await encrypt(...args);
    const plaintext = new TextDecoder().decode(args[2]);
    const target = phase === 'claim' ? plaintext.includes('"reason":"RUN_IN_PROGRESS"') : plaintext.includes('"availability":"generated"');
    if (!changed && target && plaintext.includes('"runId"')) { changed = true; await h.settings({ enabled: phase !== 'claim' }); }
    return encrypted;
  });
  await assert.rejects(h.api().create(credentials, input()), e => ['SUPPORT_ASSIST_DISABLED', 'LUNA_SETTINGS_CHANGED'].includes(e.code));
  assert.equal(changed, true); assert.equal(await h.count(), phase === 'claim' ? 0 : 1);
  if (phase === 'complete') {
    const row = await h.canonicalDb.prepare('SELECT run_id FROM support_runs').first();
    const run = await h.stores.runStore.getRun(OWNER.tenantId, row.run_id); assert.equal(run.customerDraft, null); assert.equal(run.deliveryPermission, 'prohibited');
  }
});

test('structured private RPC preserves native success and safe rejection without serializing Error or bearer details', async t => {
  const h = await harness(t);
  const binding = {
    status: value => ownerBetaRpcReply(() => h.api().status(value)),
    create: (value, body) => ownerBetaRpcReply(() => h.api().create(value, body)),
  };
  const run = await ownerBetaRpcCall(binding, 'create', credentials, input());
  assert.equal(run.availability, 'generated'); assert.equal(run.deliveryPermission, 'copy_only');
  const invalid = await binding.create(credentials, { ...input(), session: OWNER });
  assert.deepEqual(invalid, { ok: false, error: { code: 'SUPPORT_RUN_REQUEST_INVALID', status: 400 } });
  await assert.rejects(ownerBetaRpcCall(binding, 'create', credentials, { ...input(), session: OWNER }), e => e.code === 'SUPPORT_RUN_REQUEST_INVALID' && e.status === 400);
  const unsafe = Object.assign(Error(BEARER + ' ' + MODEL_KEY), { code: BEARER, status: 200, cause: Error(MODEL_KEY), secret: BEARER });
  const reply = await ownerBetaRpcReply(() => { throw unsafe; });
  assert.deepEqual(reply, { ok: false, error: { code: 'OWNER_BETA_OPERATION_FAILED', status: 503 } });
  assert.doesNotMatch(JSON.stringify([run, invalid, reply]), /synthetic-transient|sk-local|"stack"|"cause"/);
  await assert.rejects(ownerBetaRpcCall({ status() { throw unsafe; } }, 'status'), e => e.code === 'OWNER_BETA_RPC_UNAVAILABLE' && !String(e).includes(BEARER));
  for (const malformed of [null, {}, { ok: true }, { ok: true, data: run, secret: BEARER }, { ok: false, error: { code: 'SAFE_CODE', status: 409, message: BEARER } }, { ok: false, error: { code: 'bad\ncode', status: 409 } }]) await assert.rejects(ownerBetaRpcCall({ status: async () => malformed }, 'status'), e => e.code === 'OWNER_BETA_RPC_INVALID');
  assert.equal(await h.count(), 1); assert.equal(h.state.modelPackets.length, 2);
});

test('response stream errors cannot log credential-bearing transport causes', async t => {
  const h = await harness(t), logs = [];
  t.mock.method(console, 'error', (...args) => logs.push(args));
  h.state.onFetch = ({ route }) => route === 'user' ? new Response(new ReadableStream({ start(controller) { controller.error(Error(BEARER + ' ' + MODEL_KEY)); } })) : undefined;
  await assert.rejects(h.api().status(credentials), error => error.code === 'OWNER_BETA_IDENTITY_UNVERIFIED');
  assert.doesNotMatch(JSON.stringify(logs), /synthetic-transient|sk-local/);
  assert.equal(await h.count(), 0); assert.equal(h.state.modelPackets.length, 0);
});

test('beta public result scope stays separate from stored canonical scope', async t => {
  const h = await harness(t), run = await h.api().create(credentials,input());
  const stored = await h.stores.runStore.getRun(OWNER.tenantId,run.runId);
  assert.equal(run.scopeId,supportConversationScope([BETA_ID,OWNER.subjectId,stored.participantId,stored.licenseId,stored.leaseId,stored.conversationId]));
  assert.notEqual(run.scopeId,stored.scopeId);
  assert.equal(run.ownerManualBetaAccountId,undefined); assert.equal(run.ownerBetaCapability,undefined);
});

const productionRow = (overrides = {}) => ({ ...OWNER, runId: 'production-known-id', scopeId: 'production-scope', idempotencyKey: 'same-request', conversationId: 'local-conversation', licenseId: 'local-license', createdAt: new Date(TIME - 86400000).toISOString(), updatedAt: new Date(TIME - 86400000).toISOString(), customerDraft: 'Private production-only reply', finalReply: null, reason: null, ...overrides });

test('known production/scheduled IDs cannot be read, reviewed, copied or used as beta parents; replay keys are namespaced', async t => {
  const h = await harness(t);
  const prod = productionRow(); h.production.saveRun(prod); await h.production.flush();
  const scheduled = productionRow({runId:'scheduled-known-id',idempotencyKey:'owner-beta-v1:scheduled',ownerBetaCapability:'owner-beta-v1',ownerBetaSchedulerAuthority:{revision:'synthetic-scheduler-revision'}});
  h.production.saveRun(scheduled); await h.production.flush();
  const before = await h.canonicalDb.prepare('SELECT * FROM support_runs ORDER BY run_id').all();
  for (const row of [prod, scheduled]) {
    for (const attempt of [() => h.api().get(credentials,row.runId), () => h.api().feedback(credentials,row.runId,{decision:'rejected',finalReply:null}), () => h.api().copied(credentials,row.runId), () => h.api().create(credentials,{...input('parent-'+row.runId),parentRunId:row.runId})]) {
      await assert.rejects(attempt,{code:'SUPPORT_RUN_NOT_FOUND'});
    }
  }
  assert.deepEqual(await h.canonicalDb.prepare('SELECT * FROM support_runs ORDER BY run_id').all(),before);
  assert.equal(h.state.modelPackets.length,0);
  const beta = await h.api().create(credentials,input(prod.idempotencyKey));
  assert.notEqual(beta.runId,prod.runId); assert.equal(h.state.modelPackets.length,2);
  assert.equal((await h.production.getRun(OWNER.tenantId,prod.runId)).customerDraft,prod.customerDraft);
  assert.equal((await h.api().create(credentials,input(prod.idempotencyKey))).runId,beta.runId);
  assert.equal(await h.count(),3); assert.equal(h.state.modelPackets.length,2);
  assert.equal((await h.canonicalDb.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='owner_beta_cutover'").first()).n,0);
});

test('private runs survive production known-ID read/recovery/replay/forged overwrite and foreign beta-account attempts', async t => {
  const h = await harness(t), run = await h.api().create(credentials,input());
  const stored = await h.stores.runStore.getRun(OWNER.tenantId,run.runId);
  const before = await h.canonicalDb.prepare('SELECT * FROM support_runs').first();
  const fresh = createD1SupportBrainStore({db:h.canonicalDb,storageKey:CANONICAL_KEY}); await fresh.hydrate();
  for (const prod of [h.production,fresh]) {
    await assert.rejects(prod.getRun(OWNER.tenantId,run.runId),{code:'SUPPORT_RUN_NOT_FOUND'});
    await assert.rejects(prod.findRunByIdempotency(OWNER.tenantId,stored.scopeId,stored.idempotencyKey),{code:'SUPPORT_RUN_NOT_FOUND'});
    await assert.rejects(prod.completeRun({...stored,reason:'SUPPORT_RUN_INTERRUPTED'}),{code:'SUPPORT_RUN_NOT_FOUND'});
    await assert.rejects(prod.claimRun({...stored,reason:'RUN_IN_PROGRESS'}),{code:'SUPPORT_RUN_NOT_FOUND'});
    assert.throws(() => prod.saveRun({...stored,finalReply:'forged'}),{code:'SUPPORT_RUN_NOT_FOUND'});
  }
  const {ownerBetaCapability:_marker,ownerManualBetaAccountId:_account,...forged} = stored;
  forged.idempotencyKey='forged-production-key'; forged.finalReply='forged overwrite';
  h.production.saveRun(forged); await h.production.flush();
  assert.deepEqual(await h.canonicalDb.prepare('SELECT * FROM support_runs').first(),before);
  const foreign = createOwnerManualCanonicalStores({db:h.canonicalDb,storageKey:CANONICAL_KEY,now:()=>TIME,betaAccountId:'acct_'+ '55'.repeat(16)});
  await assert.rejects(foreign.runStore.getRun(OWNER.tenantId,run.runId),{code:'SUPPORT_RUN_NOT_FOUND'});
  await assert.rejects(foreign.runStore.saveRun(stored),{code:'OWNER_BETA_RUN_REQUIRED'});
  assert.equal((await h.api().get(credentials,run.runId)).customerDraft,run.customerDraft);
  assert.equal(await h.count(),1); assert.equal(h.state.modelPackets.length,2);
});

test('simultaneous production and beta claims share the final cumulative slot atomically', async t => {
  const h = await harness(t);
  for(let n=0;n<49;n++) h.production.saveRun(productionRow({runId:'previous-'+n,idempotencyKey:'previous-'+n}));
  await h.production.flush();
  const candidate=productionRow({runId:'last-production',idempotencyKey:'last-production',reason:'RUN_IN_PROGRESS',createdAt:new Date(TIME).toISOString(),updatedAt:new Date(TIME).toISOString()});
  const outcomes=await Promise.allSettled([h.production.claimRun(candidate,{maxDailyRuns:10}),h.api().create(credentials,input('last-beta'))]);
  assert.equal(outcomes.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(outcomes.find(r=>r.status==='rejected').reason.code,'SUPPORT_RUN_PILOT_LIMIT');
  assert.equal(await h.count(),50); assert.ok(h.state.modelPackets.length<=2);
});

const toggle = async (h, paused) => h.api().setTesting(credentials, { paused, expectedRevision: (await readOwnerBetaTesting(h.betaDb, BETA_ID, () => h.state.now)).revision, mutationId: randomUUID() });
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

test('beta defaults paused, missing schema fails closed, malformed commands never change settings or spend', async t => {
  const h = await harness(t, { resumed: false });
  assert.deepEqual((await h.api().status(credentials)).testing, { paused: true, revision: null, expiresAt: null });
  await assert.rejects(h.api().create(credentials, input()), { code: 'OWNER_BETA_PAUSED' });
  for (const body of [null, {}, { paused: false, expectedRevision: null, mutationId: randomUUID(), tenantId: OWNER.tenantId }, { paused: false, expectedRevision: null, mutationId: 'invalid' }]) await assert.rejects(h.api().setTesting(credentials, body), { code: 'OWNER_BETA_TESTING_INVALID' });
  assert.equal(await h.count(), 0); assert.equal(h.state.modelPackets.length, 0);
  await h.betaDb.prepare('DROP TABLE owner_beta_testing').run();
  await assert.rejects(h.api().create(credentials, input()), { code: 'OWNER_BETA_TESTING_UNAVAILABLE' });
  assert.equal(await h.count(), 0);
});

test('resume expires exactly after one hour without scheduler and pause preserves generated draft and settings', async t => {
  const h = await harness(t, { resumed: false }), before = await h.canonicalDb.prepare('SELECT * FROM support_ai_settings').all();
  const resumed = await toggle(h, false);
  assert.equal(resumed.paused, false); assert.equal(Date.parse(resumed.expiresAt), TIME + 3600000);
  const run = await h.api().create(credentials, input());
  await toggle(h, true);
  await assert.rejects(h.api().create(credentials, input('second')), { code: 'OWNER_BETA_PAUSED' });
  assert.equal((await h.api().get(credentials, run.runId)).customerDraft, run.customerDraft);
  assert.deepEqual(await h.canonicalDb.prepare('SELECT * FROM support_ai_settings').all(), before);
  assert.equal(await h.count(), 1);
  await toggle(h, false); h.state.now += 3600000;
  assert.equal((await readOwnerBetaTesting(h.betaDb, BETA_ID, () => h.state.now)).paused, true);
  // Renew the synthetic session deadline so only the testing expiry denies work.
  await h.betaDb.prepare('UPDATE sessions SET access_expires_at=?,expires_at=? WHERE id=?').bind(h.state.now + 3600000, h.state.now + 7200000, SESSION_ID).run();
  await assert.rejects(h.api().create(credentials, input('expired')), { code: 'OWNER_BETA_PAUSED' });
  assert.equal(await h.count(), 1);
});

test('concurrent resume versus pause has one SQL winner; exact mutation replay never extends expiry', async t => {
  const h = await harness(t, { resumed: false }), first = { paused: false, expectedRevision: null, mutationId: randomUUID() };
  const results = await Promise.allSettled([h.api().setTesting(credentials, first), h.api().setTesting(credentials, { ...first, paused: true, mutationId: randomUUID() })]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.find(r => r.status === 'rejected').reason.code, 'OWNER_BETA_TESTING_CHANGED');
  const current = await readOwnerBetaTesting(h.betaDb, BETA_ID, () => h.state.now);
  if (!current.paused) { h.state.now += 1000; assert.deepEqual(await h.api().setTesting(credentials, first), current); }
  const command = { paused: false, expectedRevision: current.revision, mutationId: randomUUID() };
  const replies = await Promise.all(Array.from({ length: 8 }, () => h.api().setTesting(credentials, command)));
  assert.ok(replies.every(r => r.revision === replies[0].revision));
  await assert.rejects(h.api().setTesting(credentials, { ...command, paused: true }), { code: 'OWNER_BETA_MUTATION_CONFLICT' });
  assert.equal(await h.count(), 0);
});

test('non-owner, revoked session and revocation in the final SQL fence cannot resume beta', async t => {
  const h = await harness(t, { resumed: false });
  h.state.user = { ...identity(), id: 'foreign-subject' };
  await assert.rejects(toggle(h, false), { code: 'OWNER_BETA_IDENTITY_UNVERIFIED' }); h.state.user = undefined;
  const proofs = createOwnerBetaSessionProof({ db: h.betaDb, requestUser: createProviderHttp({ fetchImpl: async () => Response.json(identity()) }), now: () => h.state.now });
  const proof = await proofs.authorize(credentials, OWNER), row = await h.betaDb.prepare('SELECT updated_at FROM sessions WHERE id=?').bind(SESSION_ID).first();
  await h.betaDb.prepare('DELETE FROM sessions WHERE id=?').bind(SESSION_ID).run();
  await assert.rejects(changeOwnerBetaTesting(h.betaDb, { ...proof, sessionUpdatedAt: row.updated_at }, { paused: false, expectedRevision: null, mutationId: randomUUID() }, () => h.state.now), { code: 'OWNER_BETA_TESTING_CHANGED' });
  assert.equal((await readOwnerBetaTesting(h.betaDb, BETA_ID, () => h.state.now)).paused, true);
  await assert.rejects(toggle(h, false), { code: 'OWNER_BETA_SESSION_REQUIRED' });
});

test('pause during submitted draft prevents tone dispatch and retains terminal failure reservation', async t => {
  const h = await harness(t), entered = deferred(), release = deferred();
  let held = false;
  h.state.onFetch = async ({ route, body }) => { if (route === 'responses' && JSON.parse(body.input).phase === 'draft' && !held) { held = true; entered.resolve(); await release.promise; } };
  const pending = h.api().create(credentials, input('pause-during-model'));
  await entered.promise; assert.equal(await h.count(), 1);
  await toggle(h, true); release.resolve();
  const result = await pending;
  assert.equal(result.availability, 'unavailable'); assert.equal(result.customerDraft, null);
  assert.equal(h.state.calls.filter(c => c.route === 'responses').length, 1);
  assert.equal(await h.count(), 1); assert.notEqual(result.reason, 'RUN_IN_PROGRESS');
  assert.equal((await h.api().get(credentials, result.runId)).availability, 'unavailable');
});

test('pause and resume cannot revive an older draft authorization; no false refund', async t => {
  const h = await harness(t), entered = deferred(), release = deferred(); let held = false;
  h.state.onFetch = async ({ route, body }) => { if (route === 'responses' && JSON.parse(body.input).phase === 'draft' && !held) { held = true; entered.resolve(); await release.promise; } };
  const pending = h.api().create(credentials, input('old-revision')); await entered.promise;
  await toggle(h, true); await toggle(h, false); release.resolve();
  assert.equal((await pending).availability, 'unavailable'); assert.equal(await h.count(), 1);
  assert.equal(h.state.calls.filter(c => c.route === 'responses').length, 1);
});

test('already-submitted final tone request can finish safely after pause; saved draft stays readable', async t => {
  const h = await harness(t), entered = deferred(), release = deferred();
  h.state.onFetch = async ({ route, body }) => { if (route === 'responses' && JSON.parse(body.input).phase === 'tone_review') { entered.resolve(); await release.promise; } };
  const pending = h.api().create(credentials, input('finish-tone')); await entered.promise;
  await toggle(h, true); release.resolve();
  const result = await pending; assert.equal(result.availability, 'generated'); assert.ok(result.customerDraft);
  assert.equal(await h.count(), 1); assert.equal(h.state.modelPackets.length, 2);
  assert.equal((await h.api().get(credentials, result.runId)).customerDraft, result.customerDraft);
});

for (const mode of ['slow-success', 'failed-provider']) test(`local contention: ${mode} beta wait permits production durable reads/writes and concurrent status`, async t => {
  const h = await harness(t), entered = deferred(), release = deferred(); let held = false;
  h.state.onFetch = async ({ route }) => { if (route === 'responses' && !held) { held = true; entered.resolve(); await release.promise; if (mode === 'failed-provider') return Response.json({ error: { message: 'synthetic failure' } }, { status: 500 }); } };
  const pending = h.api().create(credentials, input(mode)); await entered.promise;
  const start = performance.now();
  const production = productionRow({ createdAt: new Date(TIME).toISOString(), updatedAt: new Date(TIME).toISOString() });
  await h.production.claimRun(production, { maxDailyRuns: 10 });
  for (let n = 0; n < 25; n++) { h.production.saveRun({ ...production, summary: 'production-update-' + n }); await h.production.flush(); assert.equal((await h.production.getRun(OWNER.tenantId, production.runId)).summary, 'production-update-' + n); }
  assert.equal((await h.api().status(credentials)).enabled, true);
  const elapsed = performance.now() - start; assert.ok(elapsed < 5000, `Local production-like work took ${elapsed} ms`);
  release.resolve(); const result = await pending;
  assert.equal(result.availability, mode === 'slow-success' ? 'generated' : 'unavailable');
  assert.equal(await h.count(), 2); assert.equal((await h.production.getRun(OWNER.tenantId, production.runId)).summary, 'production-update-24');
  t.diagnostic(JSON.stringify({ mode, productionLikeUpdates: 25, localElapsedMs: elapsed, limitation: 'Native SQLite/Node synthetic evidence; not Cloudflare production throughput' }));
});

test('ten duplicate creates coalesce one reservation and model chain while separate requests can overlap', async t => {
  const h = await harness(t), entered = deferred(), release = deferred(); let held = false;
  h.state.onFetch = async ({ route }) => { if (route === 'responses' && !held) { held = true; entered.resolve(); await release.promise; } };
  const winner = h.api().create(credentials, input('coalesced')); await entered.promise;
  const replies = await Promise.all(Array.from({ length: 10 }, () => h.api().create(credentials, input('coalesced'))));
  assert.ok(replies.every(r => r.runId === replies[0].runId)); assert.equal(await h.count(), 1);
  release.resolve(); assert.equal((await winner).runId, replies[0].runId); assert.equal(h.state.modelPackets.length, 2);
  const enteredTwo = deferred(), releaseTwo = deferred(); let active = 0, peak = 0;
  h.state.onFetch = async ({ route, body }) => { if (route === 'responses' && JSON.parse(body.input).phase === 'draft') { active++; peak = Math.max(peak, active); if (active === 2) enteredTwo.resolve(); await releaseTwo.promise; active--; } };
  const distinct = [h.api().create(credentials, input('distinct-one')), h.api().create(credentials, input('distinct-two'))];
  await enteredTwo.promise; assert.equal(peak, 2); releaseTwo.resolve();
  assert.ok((await Promise.all(distinct)).every(r => r.availability === 'generated')); assert.equal(await h.count(), 3);
  t.diagnostic('Distinct beta drafts can overlap; pause is admission/revocation control, not a distributed concurrency limiter.');
});

test('real 30-second provider timeout leaves reservation terminal while production-like IO continues', { timeout: 45000 }, async t => {
  const h = await harness(t), entered = deferred();
  h.state.onFetch = async ({ route, options }) => {
    if (route !== 'responses') return;
    entered.resolve();
    await new Promise((_, reject) => { if (options.signal.aborted) reject(new DOMException('Synthetic abort', 'AbortError')); else options.signal.addEventListener('abort', () => reject(new DOMException('Synthetic abort', 'AbortError')), { once: true }); });
  };
  const start = performance.now(), pending = h.api().create(credentials, input('actual-timeout'));
  await entered.promise;
  const prod = productionRow(); h.production.saveRun(prod); await h.production.flush();
  assert.equal((await h.production.getRun(OWNER.tenantId, prod.runId)).customerDraft, prod.customerDraft);
  assert.equal((await h.api().status(credentials)).enabled, true);
  const result = await pending, elapsed = performance.now() - start;
  assert.ok(elapsed >= 29000 && elapsed < 40000, String(elapsed));
  assert.equal(result.availability, 'unavailable'); assert.equal(result.customerDraft, null); assert.notEqual(result.reason, 'RUN_IN_PROGRESS');
  assert.equal(await h.count(), 2); assert.equal((await h.production.getRun(OWNER.tenantId, prod.runId)).customerDraft, prod.customerDraft);
  t.diagnostic(JSON.stringify({ actualProviderDeadlineMs: elapsed, modelDispatches: h.state.calls.filter(c => c.route === 'responses').length, actualNetworkCalls: 0 }));
});

test('community purpose reservations count toward native limits but cannot enter any reply capability', async t => {
  const h = await harness(t);
  const { createD1CommunityGenerationBudget } = await import('./storage/d1-community-generation-budget.mjs');
  const budget = createD1CommunityGenerationBudget({ db: h.canonicalDb, storageKey: CANONICAL_KEY, now: () => h.state.now,
    assertCanonicalOwner: async s => assert.deepEqual(s, OWNER),
    reservationFence: async () => ({ sql: 'EXISTS(SELECT 1 FROM accounts WHERE id=? AND status=\'active\')', bindings: [OWNER.tenantId] }) });
  const job = { row: { tenant_id: OWNER.tenantId, job_id: 'a'.repeat(64), revision: 'synthetic-community-revision', policy_revision: null, contact_revision: null },
    value: { conversationId: 'synthetic-community-thread', licenseId: 'synthetic-community-license', messagesHash: 'synthetic-hash', knowledgeEvidence: { snapshotId: 'synthetic-published-guidance' } } };
  const reserved = await budget.reserve(OWNER, job, 'synthetic-community-request');
  const row = await h.canonicalDb.prepare('SELECT * FROM support_runs WHERE run_id=?').bind(reserved.reservationId).first();
  const untouched = row.payload;
  assert.equal((await h.api().status(credentials)).usedRuns, 1);
  assert.equal(await h.production.getRun(OWNER.tenantId, reserved.reservationId), null);
  assert.equal(await h.stores.runStore.getRun(OWNER.tenantId, reserved.reservationId), null);
  await assert.rejects(h.api().get(credentials, reserved.reservationId), { code: 'SUPPORT_RUN_NOT_FOUND' });
  const forged = productionRow({ runId: reserved.reservationId, scopeId: row.scope_id, purpose: 'community_generation' });
  await assert.rejects(h.stores.runStore.claimRun(forged), { code: 'SUPPORT_RUN_NOT_FOUND' });
  await assert.rejects(h.stores.runStore.saveRun({ ...forged, purpose: undefined, scopeId: 'forged-native-scope' }), { code: 'SUPPORT_RUN_NOT_FOUND' });
  h.production.saveRun({ ...forged, purpose: undefined, scopeId: 'forged-production-scope' });
  await h.production.flush();
  assert.equal((await h.canonicalDb.prepare('SELECT payload FROM support_runs WHERE run_id=?').bind(reserved.reservationId).first()).payload, untouched);
  assert.equal(await h.count(), 1);
  assert.equal(h.state.modelPackets.length, 0);
});

test('72h private consent guard rejects revoked separate receipt before reservation or provider',async t=>{
 const h=await harness(t);const status=await h.api().status(credentials);await h.control({action:'context_consent',decision:'revoke',expectedRevision:status.contextConsent.revision,mutationId:randomUUID(),disclosureVersion:BETA_CONTEXT_DISCLOSURE.version,disclosureHash:BETA_CONTEXT_DISCLOSURE_HASH});
 await assert.rejects(h.api().create(credentials,input('v1-scope-rejected')),{code:'OWNER_BETA_CONTEXT_CONSENT_REQUIRED'});
 assert.equal(await h.count(),0);assert.equal(h.state.calls.filter(c=>c.route==='responses'||c.route==='input_tokens').length,0);
 assert.equal((await h.api().status(credentials)).enabled,false);
});
test('72h private context cutoff between draft and tone blocks all later provider calls',async t=>{
 const h=await harness(t);h.state.messageSentAt=TIME-72*3600000;
 h.state.onFetch=async({route,body})=>{if(route==='responses'&&JSON.parse(body.input).phase==='draft')h.state.now+=1;};
 const result=await h.api().create(credentials,input('phase-context-expiry'));
 assert.equal(result.availability,'unavailable');assert.equal(result.customerDraft,null);
 assert.equal(h.state.calls.filter(c=>c.route==='responses').length,1);
 assert.equal(h.state.calls.filter(c=>c.route==='input_tokens').length,1);
 assert.equal(await h.count(),1);
});

const scopeCommand=(decision,revision)=>({action:'context_consent',decision,expectedRevision:revision,mutationId:randomUUID(),disclosureVersion:BETA_CONTEXT_DISCLOSURE.version,disclosureHash:BETA_CONTEXT_DISCLOSURE_HASH});
test('72h saved draft remains reviewable after finalization expiry while consent/context are current',async t=>{
 const h=await harness(t);h.state.messageSentAt=TIME-1000;
 const run=await h.api().create(credentials,input('late-review'));h.state.now+=31000;
 const saved=await h.api().feedback(credentials,run.runId,{decision:'approved_unchanged',finalReply:run.customerDraft});assert.equal(saved.customerDraft,run.customerDraft);assert.ok(saved.approvedAt);
 assert.ok((await h.api().copied(credentials,run.runId)).copiedAt);assert.equal(await h.count(),1);
});
test('revocation redacts saved72 output and renewed receipt cannot resurrect old draft',async t=>{
 const h=await harness(t),run=await h.api().create(credentials,input('withdraw-completed'));
 const status=await h.api().status(credentials),revoked=await h.control(scopeCommand('revoke',status.contextConsent.revision));
 const view=await h.api().get(credentials,run.runId);assert.equal(view.customerDraft,null);assert.equal(view.deliveryPermission,'prohibited');assert.equal(view.reason,'OWNER_BETA_CONTEXT_CONSENT_CHANGED');
 await assert.rejects(h.api().feedback(credentials,run.runId,{decision:'approved_unchanged',finalReply:run.customerDraft}));
 await h.control(scopeCommand('accept',revoked.revision));assert.equal((await h.api().get(credentials,run.runId)).customerDraft,null);
 assert.equal(await h.count(),1);assert.equal(h.state.calls.filter(c=>c.route==='responses').length,2);
});
test('receipt withdrawal after beta finalization but before canonical completed write returns no draft',async t=>{
 const h=await harness(t),encrypt=crypto.subtle.encrypt.bind(crypto.subtle);let withdrawn=false;
 t.mock.method(crypto.subtle,'encrypt',async(...args)=>{const encrypted=await encrypt(...args),plain=new TextDecoder().decode(args[2]);
  if(!withdrawn&&plain.includes('"availability":"generated"')&&plain.includes('"runId"')){withdrawn=true;const status=await h.api().status(credentials);await h.control(scopeCommand('revoke',status.contextConsent.revision));}
  return encrypted;
 });
 await assert.rejects(h.api().create(credentials,input('withdraw-final-sql')));
 assert.equal(withdrawn,true);assert.equal(await h.count(),1);
 const finalizations=await h.betaDb.prepare('SELECT count(*) AS n FROM owner_beta_context_finalizations').first();assert.equal(finalizations.n,1);
 const row=await h.canonicalDb.prepare('SELECT run_id FROM support_runs').first(),saved=await h.stores.runStore.getRun(OWNER.tenantId,row.run_id);assert.notEqual(saved.availability,'generated');assert.equal(saved.customerDraft,null);
});

test('private72 generation preserves older persisted support tickets and holds without transmitting their bodies',async t=>{
 const h=await harness(t),stamp=new Date(TIME-80*3600000).toISOString();
 for(const [db,tenant] of [[h.canonicalDb,OWNER.tenantId],[h.betaDb,BETA_ID]])await db.prepare('INSERT INTO support_thread_contexts(tenant_id,thread_id,conversation_id,recent_messages,durable_summary,unresolved_issue,support_ticket_number,updated_at) VALUES(?,?,?,?,?,?,?,?)').bind(tenant,'older-safety','local-conversation',JSON.stringify([{body:'OLD SAFETY BODY DO NOT DISCLOSE',sentAt:stamp}]),JSON.stringify({summary:'OLDER OPEN ISSUE'}),'unresolved','TICKET-OLD',stamp).run();
 const before=await Promise.all([h.canonicalDb,h.betaDb].map(db=>db.prepare('SELECT * FROM support_thread_contexts').all()));
 const run=await h.api().create(credentials,input('safety-retained'));assert.equal(run.availability,'generated');
 assert.deepEqual(await Promise.all([h.canonicalDb,h.betaDb].map(db=>db.prepare('SELECT * FROM support_thread_contexts').all())),before);
 assert.doesNotMatch(JSON.stringify(h.state.modelPackets),/OLD SAFETY BODY|OLDER OPEN ISSUE|TICKET-OLD/);
});

test('historical private48 successful draft retains original read approval copy scope; newcreate remains72',async t=>{
 const h=await harness(t),run=await h.api().create(credentials,input('legacy48'));
 const stored=await h.stores.runStore.getRun(OWNER.tenantId,run.runId);
 const row=await h.canonicalDb.prepare('SELECT * FROM support_runs WHERE run_id=?').bind(run.runId).first();
 const historical={...stored,historyWindow:{hours:48,startAt:new Date(TIME-48*3600000).toISOString(),endAt:new Date(TIME).toISOString()},conversationContextHash:null,contextConsent:null};
 // Seed a genuine encrypted historical fixture; runtime metadata mutation is intentionally forbidden.
 const identity=JSON.stringify([row.tenant_id,row.run_id,row.scope_id,row.idempotency_key,row.conversation_id,row.license_id,row.created_at,row.updated_at]);
 const payload=await sealString(await deriveStorageKey(parseStorageKey(CANONICAL_KEY),'support-runs'),JSON.stringify(historical),'support-run:'+createHash('sha256').update(identity).digest('hex'));
 await h.canonicalDb.prepare('UPDATE support_runs SET payload=? WHERE run_id=?').bind(payload,run.runId).run();
 const old=await h.api().get(credentials,run.runId);assert.equal(old.historyWindow.hours,48);assert.equal(old.customerDraft,run.customerDraft);
 const approved=await h.api().feedback(credentials,run.runId,{decision:'approved_unchanged',finalReply:run.customerDraft});assert.ok(approved.approvedAt);assert.ok((await h.api().copied(credentials,run.runId)).copiedAt);
 await assert.rejects(h.api().create(credentials,input('legacy48')),{code:'SUPPORT_RUN_STALE_INPUT'});assert.equal(h.state.modelPackets.length,2);
});

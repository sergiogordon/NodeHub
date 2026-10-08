// Local workerd profiling fixture. Never used by the deployed Worker.
import { createCloudflareRuntime } from '../../server/runtime/cloudflare-runtime.mjs';
import { createBroadcastCommunity } from '../../server/broadcast-community.mjs';
import { createD1BroadcastCommunityStore } from '../../server/storage/d1-broadcast-community-store.mjs';
import { createKnowledgeService, retrieveKnowledge } from '../../server/luna-knowledge.mjs';
import { createD1KnowledgeStore } from '../../server/storage/d1-luna-knowledge.mjs';
import { createCommunityKnowledge } from '../../server/broadcast-community-knowledge.mjs';
import { createGuideService } from '../../server/luna-guides.mjs';
import { createD1GuideStore } from '../../server/storage/d1-luna-guides.mjs';
import { COMMUNITY_DEFAULTS } from '../../server/broadcast-community-policy.mjs';
import { MAX_TENANTS } from '../../server/tenant-directory.mjs';
import { createHash } from 'node:crypto';

let runtimes, services;
const origin = 'https://capacity.nodehub.invalid';
const subjectId = 'capacity-owner';
const storageKey = 'ab'.repeat(32);
const digest = value => createHash('sha256').update(value).digest('hex');

function runtime(env, enabled, cold = false) {
  const make = () => createCloudflareRuntime({ env: {
    ...env, NODE_ENV: 'production', NODEHUB_DEPLOYMENT: 'cloudflare-workers',
    BFF_MODE: 'live', UNETWORK_ALLOWED_ORIGINS: origin,
    NODEHUB_STORAGE_KEY: storageKey, SUPPORT_ASSIST_SELF_SERVICE: '1',
    SUPPORT_KNOWLEDGE_TEXT_ONLY: '1', NODEHUB_REVIEWED_MESSAGING: '1',
    NODEHUB_COMMUNITY_REVIEW: enabled ? '1' : '0',
    ASSETS: { fetch: async () => new Response('<html><body>Local fixture</body></html>') },
    AUTOMATION_QUEUE: { send: () => { throw new Error('No queue messages allowed'); } },
  }, upstreamFetch: async url => {
    const path = new URL(url).pathname;
    if (path === '/auth/v1/token') return Response.json({ access_token: 'synthetic-access', refresh_token: 'synthetic-refresh', expires_in: 3600, token_type: 'bearer', user: { id: subjectId } });
    if (path === '/auth/v1/user') {
      const sub = 'web3:ethereum:' + env.PROFILE_WALLET.toLowerCase();
      return Response.json({ id: subjectId, identities: [{ id: sub, user_id: subjectId, provider: 'web3', identity_data: { sub } }] });
    }
    throw new Error('Unexpected provider request in local fixture');
  } });
  if (cold) return make();
  runtimes ??= {};
  return runtimes[enabled ? 'review' : 'disabled'] ??= make();
}

async function getServices(env) {
  if (services) return services;
  const account = await env.DB.prepare('SELECT id FROM accounts WHERE unetwork_subject = ?').bind(subjectId).first();
  if (!account) throw new Error('Authenticate the synthetic fixture first');
  const session = { tenantId: account.id, subjectId };
  const store = createD1BroadcastCommunityStore({ db: env.DB, storageKey });
  const knowledgeStore = createD1KnowledgeStore({ db: env.DB, storageKey });
  let guides;
  const knowledge = createKnowledgeService({ store: knowledgeStore, assertOwner: () => {}, textOnly: true,
    guideManifest: (s, b) => guides.manifest(s, b), readGuidePolicies: (s, refs) => guides.policies(s, refs) });
  guides = createGuideService({ store: createD1GuideStore({ db: env.DB, storageKey }), assertOwner: () => {}, textOnly: true, knowledgeSnapshot: s => knowledge.snapshot(s) });
  const community = createBroadcastCommunity({ store, knowledge: createCommunityKnowledge({ service: knowledge, retrieve: retrieveKnowledge }), assertOwner: () => {}, defaultEnabledTenantId: session.tenantId,
    loadTarget: async (s, { licenseId }) => ({ licenseId, leaseId: 'local-lease', conversationId: 'local-thread', leaseStartAt: new Date(Date.now() - 86400000).toISOString(), status: { flagged: false }, eligibility: { isEligible: true, uloUserId: 'local-ulo', unoOptedIn: true, uloOptedIn: true } }),
    loadConversation: async (s, target) => ({ conversation: { id: target.conversationId, licenseId: target.licenseId, leaseId: target.leaseId, unoUserId: s.subjectId, uloUserId: 'local-ulo' }, messages: services.messages, hasMore: false, isArchived: false, myOptIn: true, theirOptIn: true }),
    loadSupportState: async () => false });
  return services = { session, store, knowledgeStore, knowledge, guides, community, messages: [] };
}

async function prepare(env, body) {
  if (body.kind === 'platform') return { decode: typeof Uint8Array.fromBase64, encode: typeof Uint8Array.prototype.toBase64 };
  const s = await getServices(env), tenant = s.session.tenantId;
  if (body.kind === 'tenants') {
    if (body.count !== MAX_TENANTS) throw new Error('Use the existing tenant bound');
    // Replace the earlier unrelated fixture account with complete owner rows.
    await env.DB.prepare('DELETE FROM accounts WHERE id = ?').bind('acct_' + 'f'.repeat(32)).run();
    let statements = [];
    for (let i = 1; i < body.count; i++) {
      const id = 'acct_' + digest('bounded-tenant-' + i).slice(0, 32), org = 'org_' + digest('bounded-org-' + i).slice(0, 32);
      const subject = 'bounded-owner-' + i, wallet = '0x' + digest('bounded-wallet-' + i).slice(0, 40);
      statements.push(env.DB.prepare('INSERT INTO accounts(id,unetwork_subject,wallet_address,status,plan_id,created_at,updated_at) SELECT ?,?,?,status,plan_id,created_at,updated_at FROM accounts WHERE id = ?').bind(id, subject, wallet, tenant));
      statements.push(env.DB.prepare('INSERT INTO organizations(id,account_id,name,created_at) SELECT ?,?,name,created_at FROM organizations WHERE account_id = ?').bind(org, id, tenant));
      statements.push(env.DB.prepare("INSERT INTO organization_members(organization_id,account_id,subject_id,wallet_address,role,created_at) SELECT ?,?,?,?,'owner',created_at FROM organization_members WHERE account_id = ? AND role = 'owner'").bind(org, id, subject, wallet, tenant));
      statements.push(env.DB.prepare('INSERT INTO subscriptions(account_id,plan_id,status,current_period_end,updated_at) SELECT ?,plan_id,status,current_period_end,updated_at FROM subscriptions WHERE account_id = ?').bind(id, tenant));
      if (statements.length === 100) { await env.DB.batch(statements); statements = []; }
    }
    if (statements.length) await env.DB.batch(statements);
    runtimes = null;
    return { ...(await env.DB.prepare('SELECT COUNT(*) AS tenants FROM accounts').first()), existingBound: MAX_TENANTS,
      fixture: 'Maximum account count; one valid owner per tenant, no historical usage/billing events. The larger member/period Cartesian bounds are not constructed.' };
  }
  if (body.kind === 'jobs') {
    await env.DB.prepare('DELETE FROM community_jobs').run();
    await env.DB.prepare('DELETE FROM community_records').run();
    const owner = await s.store.saveRecord(tenant, 'policy', 'owner', null, { ...COMMUNITY_DEFAULTS, enabled: true, paused: true, dailyLimit: 25, cumulativeLimit: 100 });
    const contacts = [];
    // Seed valid encrypted adapter records. Fixture-only setup is not timed.
    for (let i = 0; i < body.count; i++) {
      const jobId = digest('capacity-job-' + i), review = i < (body.reviews ?? 5);
      const recipientHash = digest('local-recipient-' + i);
      const contact = await s.store.saveRecord(tenant, 'contact', recipientHash, null, {});
      contacts.push({ recipientHash, revision: contact.revision });
      await s.store.putJob(tenant, { jobId, inputHash: jobId, recipientHash, policyRevision: owner.revision, contactRevision: contact.revision,
        licenseId: 'local-license-' + i, leaseId: 'local-lease', conversationId: 'local-thread', alias: 'Local capacity fixture',
        state: review ? 'review' : 'suppressed', reason: review ? 'FRESH_ENROLLMENT' : 'OWNER_PAUSED', category: review ? 'welcome' : null,
        body: review ? 'Welcome. Reply here for setup help.' : null, dayKey: 'fixture-day-' + Math.floor(i / 25), nextEligibleAt: null,
        knowledgeVersion: 'community-help-v1', observedAt: new Date().toISOString(), knowledgeEvidence: { snapshotId: 'local-snapshot', sharedRevisionId: 'community-help-v1', tenantRevisionId: null,
          policyRefs: Array.from({ length: 8 }, (_, n) => ({ policyId: 'tenant-local-policy-' + n, version: 'local-revision', sourceId: 'owner-reviewed-guide', evidenceSourceIds: ['file:' + 'a'.repeat(64) + ':page:' + n], fileId: 'local-file', page: n + 1, pageRevision: 'local-page-revision' })) } }, { ...COMMUNITY_DEFAULTS, dailyLimit: 25, cumulativeLimit: 100 });
    }
    if (body.foreign) {
      // Another tenant's maximum history must not be loaded by this tenant.
      await env.DB.prepare("INSERT INTO accounts(id,unetwork_subject,wallet_address,plan_id,created_at,updated_at) VALUES ('acct_' || ?, 'capacity-foreign', ?, 'free', '2026-10-07','2026-10-07') ON CONFLICT DO NOTHING").bind('f'.repeat(32), '0x' + 'ef'.repeat(20)).run();
      for (let i = 0; i < body.foreign; i++) {
        const id = digest('foreign-' + i);
        await s.store.putJob('acct_' + 'f'.repeat(32), { jobId: id, inputHash: id, recipientHash: 'foreign-recipient', policyRevision: null, contactRevision: null, state: 'suppressed', reason: 'COMMUNITY_DISABLED', dayKey: 'foreign-day-' + Math.floor(i / 100) }, COMMUNITY_DEFAULTS);
      }
    }
    if (body.expired) {
      // Use the adapter transition to reseal the AAD after changing time.
      // Rows are inserted by a second store with the historical clock instead.
      await env.DB.prepare('DELETE FROM community_jobs WHERE tenant_id = ?').bind(tenant).run();
      const old = createD1BroadcastCommunityStore({ db: env.DB, storageKey, now: () => Date.now() - 25 * 3600000 });
      for (let i = 0; i < body.count; i++) {
        const id = digest('expired-' + i);
        await old.putJob(tenant, { jobId: id, inputHash: id, recipientHash: contacts[i].recipientHash, policyRevision: owner.revision, contactRevision: contacts[i].revision, state: 'review', reason: 'FRESH_ENROLLMENT', body: 'Welcome.', dayKey: 'expired-day-' + Math.floor(i / 25) }, { ...COMMUNITY_DEFAULTS, dailyLimit: 25, cumulativeLimit: 100 });
      }
    }
    return { count: body.count, foreign: body.foreign ?? 0 };
  }
  if (body.kind === 'knowledge') {
    await env.DB.prepare('DELETE FROM luna_knowledge').run();
    const text = Array.from({ length: 10 }, (_, i) => ('Check the connection and reply for setup help. ' + i + ' ').repeat(26).slice(0, 1199)).join('\n');
    let history = 0, boundary = null;
    for (let i = 0; i < body.history; i++) {
      try {
      const current = await s.knowledge.status(s.session);
      const saved = await s.knowledge.command(s.session, { action: 'save', revision: current.revision, text });
      await s.knowledge.command(s.session, { action: 'publish', revision: saved.revision, draftId: saved.draft.id, reviewed: true, reviewedIssues: [], idempotencyKey: 'profile-publish-' + i });
      history++;
      } catch (error) {
        if (!['KNOWLEDGE_STORAGE_LIMIT', 'KNOWLEDGE_HISTORY_LIMIT'].includes(error.code)) throw error;
        boundary = error.code;
        break;
      }
    }
    const raw = await env.DB.prepare('SELECT length(payload) AS bytes FROM luna_knowledge WHERE tenant_id = ?').bind(tenant).first();
    return { requestedHistory: body.history, history, boundary, encryptedBytes: raw?.bytes ?? 0 };
  }
  if (body.kind === 'guide') {
    const file = Buffer.from('Connection troubleshooting. '.repeat(9000).slice(0, 240000)).toString('base64');
    return s.guides.upload(s.session, { name: 'Local bounded guide.md', mime: 'text/markdown', file, idempotencyKey: 'capacity-guide-' + body.id });
  }
  if (body.kind === 'messages') {
    s.messages = Array.from({ length: body.count }, (_, i) => ({ id: 'message-' + i, senderUserId: 'local-ulo', sentAt: new Date(Date.now() - (body.count - i) * 1000).toISOString(), body: 'Thanks'.padEnd(body.chars, '.') }));
    return { count: body.count, chars: body.chars };
  }
  throw new Error('Unknown bounded fixture');
}

export default { async fetch(request, env) {
  const url = new URL(request.url);
  if (url.pathname === '/__fixture') return Response.json(await prepare(env, await request.json()));
  if (url.pathname.startsWith('/__service/')) {
    const s = await getServices(env);
    const data = url.pathname.endsWith('/knowledge') ? await s.knowledge.status(s.session)
      : url.pathname.endsWith('/preview') ? await s.community.command(s.session, { action: 'preview', licenseId: 'local-preview' })
      : await s.community.status(s.session);
    return Response.json(data);
  }
  // Miniflare transports through localhost while preserving the logical URL.
  // Give the real BFF the canonical Host that Cloudflare supplies in production.
  const headers = new Headers(request.headers);
  headers.set('host', url.host);
  return runtime(env, request.headers.get('x-profile-review') === '1', request.headers.get('x-profile-cold') === '1').fetch(new Request(request, { headers }));
} };

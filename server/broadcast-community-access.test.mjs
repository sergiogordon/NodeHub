import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { communityReviewAccess } from './broadcast-community-access.mjs';
import { knowledgeHarness } from './fixtures/knowledge-harness.mjs';

const other = 'acct_' + 'f'.repeat(32);
const route = '/api/licenses/messaging/broadcast/community';

test('exact review scope has no global fallback for malformed values or mixed flags', () => {
  for (const global of [undefined, '0', '1', 'true']) {
    for (const value of ['', '*', 'CCV', ' ' + other, other + ' ', other + ',acct_' + 'a'.repeat(32), other.toUpperCase(), null, 123, [other]]) {
      const access = communityReviewAccess({ DB: {}, NODEHUB_COMMUNITY_REVIEW: global, NODEHUB_COMMUNITY_REVIEW_TENANT_ID: value });
      assert.equal(access.enabled, false);
      assert.equal(access.allows({ tenantId: other }), false);
    }
    const access = communityReviewAccess({ DB: {}, NODEHUB_COMMUNITY_REVIEW: global, NODEHUB_COMMUNITY_REVIEW_TENANT_ID: other });
    assert.equal(access.allows({ tenantId: other }), true);
    assert.equal(access.allows({ tenantId: 'acct_' + 'a'.repeat(32) }), false);
    assert.equal(access.allows({ tenantId: other.toUpperCase() }), false);
    assert.equal(access.allows(null), false);
  }
  assert.equal(communityReviewAccess({ DB: {}, NODEHUB_COMMUNITY_REVIEW: '1' }).allows({ tenantId: other }), true, 'legacy global QA remains explicit');
  assert.equal(communityReviewAccess({ DB: {} }).enabled, false);
  assert.equal(communityReviewAccess({ NODEHUB_COMMUNITY_REVIEW: '1', NODEHUB_COMMUNITY_REVIEW_TENANT_ID: other }).enabled, false);
});

async function scoped(t) {
  const h = await knowledgeHarness({ imageGate: false, guideGate: false });
  t.after(() => h.db.close());
  h.env.SUPPORT_KNOWLEDGE_TEXT_ONLY = '1';
  h.env.NODEHUB_COMMUNITY_REVIEW_TENANT_ID = h.tenantId;
  h.env.NODEHUB_COMMUNITY_DEFAULT_TENANT_ID = h.tenantId;
  h.restart();
  return h;
}
async function denied(h, status, code) {
  for (const path of [route, route + '/summary', route + '/audience', route + '/activation']) {
    const r = await h.call(path);
    assert.equal(r.status, status, JSON.stringify(r.body));
    if (code) assert.equal(r.body.error.code, code);
  }
  const r = await h.call(route, { action: 'preview', licenseId: 'knowledge-license' });
  assert.equal(r.status, status, JSON.stringify(r.body));
  if (code) assert.equal(r.body.error.code, code);
  const authority=await h.call(route+'/activation',{action:'activate',revision:null,acknowledgement:'exact-reviewed-scope-v1'});
  assert.equal(authority.status,status,JSON.stringify(authority.body));
  if(code)assert.equal(authority.body.error.code,code);
  assert.equal(h.state.calls.length, 0);
}

test('authenticated exact owner gains review while global review, generation and OCR remain off', async t => {
  const h = await scoped(t);
  assert.equal(h.env.NODEHUB_COMMUNITY_REVIEW, undefined);
  const session = await h.call('/api/session');
  assert.equal(session.body.data.communityAvailable, true);
  const status = await h.call(route);
  assert.equal(status.status, 200);
  assert.equal(status.body.data.policy.enabled, true);
  assert.equal(status.body.data.liveDispatchEnabled, false);
  assert.equal((await h.call('/api/settings/luna')).body.data.enabled, false);
  assert.equal((await h.call('/api/settings/luna/knowledge')).status, 200);
  assert.equal((await h.call('/api/settings/luna/knowledge/process', {})).status, 503);
  const preview = await h.call(route, { action: 'preview', licenseId: 'knowledge-license' });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.data.liveDispatchEnabled, false);
  for (const action of ['activate', 'dispatch']) assert.equal((await h.call(route, { action })).status, 400);
  assert.equal(h.state.calls.length, 0);
});

test('wrong tenant and scoped/global mixed flags cannot expose another owner or poison manual contacts', async t => {
  const h = await scoped(t);
  for (const global of [undefined, '1']) {
    h.env.NODEHUB_COMMUNITY_REVIEW_TENANT_ID = other;
    h.env.NODEHUB_COMMUNITY_REVIEW = global;
    h.restart();
    assert.equal((await h.call('/api/session')).body.data.communityAvailable, false);
    await denied(h, 403, 'COMMUNITY_REVIEW_UNAVAILABLE');
  }
  const rows = await h.db.prepare('SELECT COUNT(*) AS n FROM community_records').first();
  assert.equal(rows.n, 0);
});

test('missing/malformed scoped config and no global flag fail closed at session and all direct APIs', async t => {
  const h = await scoped(t);
  for (const value of [undefined, '', '*', h.tenantId + ',other', h.tenantId.toUpperCase()]) {
    h.env.NODEHUB_COMMUNITY_REVIEW_TENANT_ID = value;
    h.env.NODEHUB_COMMUNITY_REVIEW = value === undefined ? undefined : '1';
    h.restart();
    assert.equal((await h.call('/api/session')).body.data.communityAvailable, false);
    await denied(h, 503, 'COMMUNITY_STORAGE_UNAVAILABLE');
  }
});

test('allowed tenant membership does not grant its administrator owner review', async t => {
  const owner = await scoped(t);
  const admin = await knowledgeHarness({ db: owner.db, subject: 'synthetic-community-admin', imageGate: false });
  const org = await owner.db.prepare('SELECT id FROM organizations WHERE account_id = ?').bind(owner.tenantId).first();
  await owner.db.prepare("INSERT INTO organization_members(organization_id,account_id,subject_id,wallet_address,role,created_at) VALUES(?,?,?,?,'admin',?)")
    .bind(org.id, owner.tenantId, admin.subject, admin.account.address.toLowerCase(), new Date().toISOString()).run();
  // Fixture-only installation of an already authenticated admin in this organization.
  await owner.db.prepare('UPDATE sessions SET account_id = ?, organization_id = ? WHERE unetwork_subject = ?').bind(owner.tenantId, org.id, admin.subject).run();
  admin.env.NODEHUB_COMMUNITY_REVIEW_TENANT_ID = owner.tenantId;
  admin.restart();
  const session = await admin.call('/api/session');
  assert.equal(session.status, 200);
  assert.equal(session.body.data.communityAvailable, false);
  await denied(admin, 403, 'COMMUNITY_OWNER_REQUIRED');
  await owner.db.prepare('DELETE FROM organization_members WHERE subject_id = ? AND account_id = ?').bind(admin.subject, owner.tenantId).run();
  admin.restart();
  await denied(admin, 401);
});

test('durable session revocation denies a warm owner even with exact scoped configuration', async t => {
  const h = await scoped(t);
  assert.equal((await h.call(route)).status, 200);
  await h.db.prepare('DELETE FROM sessions WHERE account_id = ?').bind(h.tenantId).run();
  await denied(h, 401);
  const session = await h.call('/api/session');
  assert.equal(session.body.data.authenticated, false);
  assert.notEqual(session.body.data.communityAvailable, true);
});

test('configured review scope stays internally consistent and retired staging has no tenant grant', async () => {
  const config = await readFile(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
  const prod = config.slice(config.indexOf('"production":'));
  const staging = config.slice(config.indexOf('"staging":'), config.indexOf('"production":'));
  const configured = name => JSON.parse(prod.match(new RegExp('"' + name + '":\\s*("(?:\\\\.|[^"\\\\])*")'))[1]);
  const tenant = configured('NODEHUB_COMMUNITY_DEFAULT_TENANT_ID');
  assert.match(tenant, /^acct_[a-f0-9]{32}$/);
  assert.equal(configured('NODEHUB_COMMUNITY_REVIEW_TENANT_ID'), tenant);
  // Tenant review is scoped to the verified owner. Global review is absent,
  // and source-controlled background/delivery execution stays explicitly off.
  assert.doesNotMatch(prod, /"NODEHUB_COMMUNITY_REVIEW"\s*:/);
  assert.equal(configured('NODEHUB_COMMUNITY_BACKGROUND'), '0');
  assert.equal(configured('NODEHUB_COMMUNITY_DELIVERY'), '0');
  assert.equal(configured('NODEHUB_COMMUNITY_EXECUTOR_APPROVED'), '0');
  // Read operational values at test time; no real tenant or limits are duplicated.
  if (configured('SUPPORT_KNOWLEDGE_OCR_PROVIDER') === 'google-cloud-vision' && configured('SUPPORT_KNOWLEDGE_TEXT_ONLY') === '0') {
    assert.equal(configured('SUPPORT_GOOGLE_VISION_APPROVED'), '1');
    const approvals = JSON.parse(configured('GOOGLE_VISION_TENANT_APPROVALS'));
    assert.deepEqual(Object.keys(approvals), [tenant]);
    const profile = approvals[tenant];
    assert.equal(typeof profile.termsVersion, 'string');
    assert.ok(profile.termsVersion.length > 0);
    for (const [key, field] of [['maxUnits', 'GOOGLE_VISION_GLOBAL_MAX_UNITS'], ['maxMicros', 'GOOGLE_VISION_GLOBAL_MAX_MICROS']]) {
      const ceiling = Number(configured(field));
      assert.ok(Number.isSafeInteger(ceiling) && ceiling > 0);
      assert.ok(Number.isSafeInteger(profile[key]) && profile[key] > 0 && profile[key] <= ceiling);
    }
  }
  assert.doesNotMatch(staging, /"NODEHUB_COMMUNITY_REVIEW_TENANT_ID"\s*:/);
});

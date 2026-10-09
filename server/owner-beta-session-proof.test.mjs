import assert from 'node:assert/strict';
import { beforeEach, afterEach, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { createSqliteD1 } from './storage/d1-sqlite-shim.mjs';
import { readMigrationSql } from './storage/migration-fixtures.mjs';
import { ACCOUNT_DISCLOSURE } from '../src/lib/account-disclosure.mjs';
import { createOwnerBetaSessionProof } from './owner-beta-session-proof.mjs';
import { ProviderError } from './provider-http.mjs';

const owner = Object.freeze({ tenantId: 'acct_' + '11'.repeat(16), subjectId: 'synthetic-owner-subject', walletAddress: '0x' + '12'.repeat(20), chainId: 1 });
const betaId = 'acct_' + '22'.repeat(16), sessionId = 's'.repeat(43);
const accessToken = 'synthetic-transient-beta-bearer-only';
const credentials = { sessionId, accessToken };
let db, proofService, instant, user, calls, queries;
const stamp = () => new Date(instant - 1000).toISOString();
function identity() { const sub = 'web3:ethereum:' + owner.walletAddress; return { id: owner.subjectId, identities: [{ id: sub, user_id: owner.subjectId, provider: 'web3', identity_data: { sub } }] }; }
async function acceptance({ revision = randomUUID(), action = 'accept_terms', decision = 'accepted', audit = true, versions = ACCOUNT_DISCLOSURE, retainHistory = false } = {}) {
  if (!retainHistory) await db.prepare('DELETE FROM account_acceptance_events').run();
  await db.prepare('DELETE FROM account_acceptance').run();
  await db.prepare('INSERT INTO account_acceptance(account_id,subject_id,revision,mutation_id,terms_version,privacy_version,google_version,google_decision,accepted_at,updated_at,action) VALUES (?,?,?,?,?,?,?,?,?,?,?)').bind(betaId, owner.subjectId, revision, randomUUID(), versions.termsVersion, versions.privacyVersion, versions.googleVersion, decision, stamp(), stamp(), action).run();
  if (audit) await db.prepare('INSERT INTO account_acceptance_events(id,account_id,subject_id,revision,terms_version,privacy_version,google_version,google_decision,accepted_at,recorded_at,action) VALUES (?,?,?,?,?,?,?,?,?,?,?)').bind(randomUUID(), betaId, owner.subjectId, revision, versions.termsVersion, versions.privacyVersion, versions.googleVersion, decision, stamp(), stamp(), action).run();
}
beforeEach(async () => {
  instant = Date.parse('2026-10-09T01:00:00.000Z'); calls = []; queries = [];
  db = createSqliteD1(); db.exec(readMigrationSql());
  await db.prepare('INSERT INTO accounts(id,unetwork_subject,wallet_address,plan_id,created_at,updated_at) VALUES(?,?,?,?,?,?)').bind(betaId, owner.subjectId, owner.walletAddress, 'pilot', stamp(), stamp()).run();
  await db.prepare('INSERT INTO sessions(id,account_id,unetwork_subject,wallet_address,chain_id,origin,encrypted_access_token,encrypted_refresh_token,access_expires_at,expires_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').bind(sessionId, betaId, owner.subjectId, owner.walletAddress, 1, 'https://beta.unetworknodes.io', 'unreadable-beta-ciphertext-access', 'unreadable-beta-ciphertext-refresh', instant + 600000, instant + 3600000, stamp(), stamp()).run();
  await acceptance(); user = identity();
  proofService = createOwnerBetaSessionProof({ db: { prepare(sql) { queries.push(sql); return db.prepare(sql); } }, now: () => instant, requestUser: async (path, options) => { calls.push({ path, method: options.method, token: options.accessToken, signal: options.signal }); return user; } });
});
afterEach(() => db.close());
const rejects = async (task, code) => assert.rejects(task, error => error.code === code && !JSON.stringify(error).includes(accessToken) && !String(error).includes(accessToken));

test('authorizes independently resolved canonical owner with exact durable beta session and audited current consent', async () => {
  const proof = await proofService.authorize(credentials, owner);
  assert.deepEqual(proof, { ...owner, betaAccountId: betaId, sessionId, sessionUpdatedAt: (await db.prepare('SELECT updated_at FROM sessions WHERE id=?').bind(sessionId).first()).updated_at, acceptanceRevision: (await db.prepare('SELECT revision FROM account_acceptance').first()).revision });
  assert.ok(Object.isFrozen(proof)); assert.equal(calls.length, 1);
  assert.equal(calls[0].path, '/auth/v1/user'); assert.equal(calls[0].method, 'GET'); assert.equal(calls[0].token, accessToken);
  assert.equal(await proofService.assertCurrent(proof, owner), proof); assert.equal(calls.length, 2);
  assert.equal(queries.length, 4, 'two durable reads surround each provider verification');
  assert.ok(queries.every(sql => !/encrypted_|refresh_token|storage_key/i.test(sql)));
  assert.doesNotMatch(JSON.stringify(proof), /bearer|token|ciphertext|storage|secret/i);
});

test('credential input has exactly two fields, with no caller identities, origin, tenant or unsigned consent', async () => {
  for (const patch of [{ tenantId: owner.tenantId }, { walletAddress: owner.walletAddress }, { subjectId: owner.subjectId }, { accepted: true }, { origin: 'https://beta.unetworknodes.io' }, { accessToken: '' }, { accessToken: 'Bearer token with spaces' }, { accessToken: accessToken + '\n' }, { accessToken: 'x'.repeat(8193) }, { sessionId: 's'.repeat(42) }, { sessionId: '/'.repeat(43) }]) await rejects(proofService.authorize({ ...credentials, ...patch }, owner), 'OWNER_BETA_CREDENTIALS_INVALID');
  for (const value of [null, [], 'not-an-object']) await rejects(proofService.authorize(value, owner), 'OWNER_BETA_CREDENTIALS_INVALID');
  assert.equal(queries.length, 0); assert.equal(calls.length, 0);
});

test('canonical owner scope is trusted separately and malformed or noncanonical owner fails closed', async () => {
  for (const patch of [{ tenantId: 'bad' }, { subjectId: '' }, { subjectId: 'owner\n' }, { walletAddress: owner.walletAddress.toUpperCase() }, { chainId: 0 }, { chainId: NaN }]) await rejects(proofService.authorize(credentials, { ...owner, ...patch }), 'OWNER_BETA_OWNER_INVALID');
  for (const patch of [{ subjectId: 'foreign-owner' }, { walletAddress: '0x' + 'ab'.repeat(20) }, { chainId: 2 }]) await rejects(proofService.authorize(credentials, { ...owner, ...patch }), 'OWNER_BETA_SESSION_REQUIRED');
  assert.equal(calls.length, 0);
});

test('wrong origin, suspended account and mismatched durable owner/session wallet or subject cannot authorize', async () => {
  for (const [sql, value] of [
    ['UPDATE sessions SET origin=?', 'https://manage.unetworknodes.io'],
    ['UPDATE sessions SET unetwork_subject=?', 'foreign-subject'],
    ['UPDATE sessions SET wallet_address=?', '0x' + 'ab'.repeat(20)],
    ['UPDATE accounts SET unetwork_subject=?', 'foreign-subject'],
    ['UPDATE accounts SET wallet_address=?', '0x' + 'ab'.repeat(20)],
    ['UPDATE accounts SET status=?', 'suspended'],
  ]) {
    const before = (await db.prepare(sql.startsWith('UPDATE sessions') ? 'SELECT * FROM sessions' : 'SELECT * FROM accounts').first());
    await db.prepare(sql).bind(value).run(); await rejects(proofService.authorize(credentials, owner), 'OWNER_BETA_SESSION_REQUIRED');
    const field = sql.match(/SET (\w+)/)[1]; await db.prepare(sql).bind(before[field]).run();
  }
  assert.equal(calls.length, 0);
});

test('both expiry fields require a fresh thirty-second margin and deleted session is revoked', async () => {
  for (const field of ['access_expires_at', 'expires_at']) {
    for (const expiry of [instant - 1, instant, instant + 30000]) {
      await db.prepare(`UPDATE sessions SET ${field}=?`).bind(expiry).run(); await rejects(proofService.authorize(credentials, owner), 'OWNER_BETA_SESSION_REQUIRED');
    }
    await db.prepare(`UPDATE sessions SET ${field}=?`).bind(instant + 600000).run();
  }
  const proof = await proofService.authorize(credentials, owner);
  await db.prepare('DELETE FROM sessions').run(); await rejects(proofService.assertCurrent(proof, owner, { verifyProvider: false }), 'OWNER_BETA_SESSION_REQUIRED');
});

test('current versions and auditable affirmative Terms action are mandatory without inventing agreement from an OCR choice', async () => {
  for (const patch of [
    { audit: false }, { action: null }, { action: 'decline_google', decision: 'declined' }, { action: 'revoke_google', decision: 'revoked' },
    ...['termsVersion', 'privacyVersion', 'googleVersion'].map(version => ({ versions: { ...ACCOUNT_DISCLOSURE, [version]: 'old-version' } })),
  ]) { await acceptance(patch); await rejects(proofService.authorize(credentials, owner), 'OWNER_BETA_ACCEPTANCE_REQUIRED'); }
  await acceptance({ action: 'accept_google' }); assert.ok(await proofService.authorize(credentials, owner));
});

test('native proof respects Google decline/revocation and uses the earlier current affirmative Terms ledger event', async () => {
  await acceptance({ action: 'accept_terms', decision: 'declined' });
  assert.ok(await proofService.authorize(credentials, owner), 'Explicit current Terms with sticky Google decline authorizes native only');
  await acceptance({ action: 'accept_terms', decision: 'accepted' });
  const termsRevision = (await db.prepare('SELECT revision FROM account_acceptance').first()).revision;
  await acceptance({ action: 'revoke_google', decision: 'revoked', retainHistory: true });
  const proof = await proofService.authorize(credentials, owner);
  assert.ok(proof.acceptanceRevision !== termsRevision); assert.equal(await proofService.assertCurrent(proof, owner), proof);
  assert.equal((await db.prepare('SELECT google_decision FROM account_acceptance').first()).google_decision, 'revoked');
  assert.equal(proof.googleAccepted, undefined, 'Native proof must never grant OCR permission');
  await db.prepare('DELETE FROM account_acceptance_events WHERE revision=?').bind(termsRevision).run();
  await rejects(proofService.assertCurrent(proof, owner, { verifyProvider: false }), 'OWNER_BETA_ACCEPTANCE_REQUIRED');
});

test('old-version, foreign-scope or future affirmative Terms events do not authorize a current Google opt-out', async () => {
  for (const [field, value] of [['terms_version', 'old'], ['privacy_version', 'old'], ['google_version', 'old'], ['subject_id', 'foreign-subject'], ['recorded_at', new Date(instant + 1).toISOString()]]) {
    await acceptance();
    const termsRevision = (await db.prepare('SELECT revision FROM account_acceptance').first()).revision;
    await db.prepare(`UPDATE account_acceptance_events SET ${field}=? WHERE revision=?`).bind(value, termsRevision).run();
    await acceptance({ action: 'revoke_google', decision: 'revoked', retainHistory: true });
    await rejects(proofService.authorize(credentials, owner), 'OWNER_BETA_ACCEPTANCE_REQUIRED');
  }
});

test('forged, mismatched, future or altered audit record cannot stand in for consent', async () => {
  for (const [field, value] of [['action', 'accept_google'], ['subject_id', 'foreign'], ['terms_version', 'old'], ['privacy_version', 'old'], ['google_version', 'old'], ['google_decision', 'revoked'], ['accepted_at', '2026-10-08T00:00:00.000Z'], ['recorded_at', '2026-10-08T00:00:00.000Z']]) {
    await acceptance(); await db.prepare(`UPDATE account_acceptance_events SET ${field}=?`).bind(value).run();
    await rejects(proofService.authorize(credentials, owner), 'OWNER_BETA_ACCEPTANCE_REQUIRED');
  }
  await acceptance(); await db.prepare('UPDATE account_acceptance SET accepted_at=?,updated_at=?').bind(new Date(instant + 1000).toISOString(), new Date(instant + 1000).toISOString()).run();
  await rejects(proofService.authorize(credentials, owner), 'OWNER_BETA_ACCEPTANCE_REQUIRED');
});

test('fresh provider id and strict authenticated web3 identity required; caller metadata cannot authenticate', async () => {
  const valid = identity();
  for (const value of [null, [], {}, { id: owner.subjectId, user_metadata: { wallet_address: owner.walletAddress }, identities: [] }, { ...valid, id: 'foreign' },
    ...['id', 'user_id', 'provider'].map(field => ({ ...valid, identities: [{ ...valid.identities[0], [field]: 'foreign' }] })),
    { ...valid, identities: [{ ...valid.identities[0], identity_data: { sub: 'web3:ethereum:' + '0x' + 'ab'.repeat(20) } }] },
    { ...valid, identities: Array(17).fill(valid.identities[0]) }, { ...valid, identities: [null] }, { ...valid, extra: 'x'.repeat(65536) },
  ]) { user = value; await rejects(proofService.authorize(credentials, owner), 'OWNER_BETA_IDENTITY_UNVERIFIED'); }
});

test('provider errors cannot reveal credentials and provider revocation is rechecked for dispatch', async () => {
  const proof = await proofService.authorize(credentials, owner);
  user = { id: 'revoked', identities: [] };
  await rejects(proofService.assertCurrent(proof, owner), 'OWNER_BETA_IDENTITY_UNVERIFIED');
  const throwing = createOwnerBetaSessionProof({ db, now: () => instant, requestUser: () => { throw Error(accessToken); } });
  await rejects(throwing.authorize(credentials, owner), 'OWNER_BETA_IDENTITY_UNVERIFIED');
  const codedError = createOwnerBetaSessionProof({ db, now: () => instant, requestUser: () => { const error = new ProviderError('OWNER_BETA_IDENTITY_UNVERIFIED', 401); error.message = accessToken; error.secret = accessToken; throw error; } });
  await rejects(codedError.authorize(credentials, owner), 'OWNER_BETA_IDENTITY_UNVERIFIED');
});

test('issued proofs are internal object receipts; serialization, forged identity, different instance or owner cannot bypass checks', async () => {
  const proof = await proofService.authorize(credentials, owner);
  for (const value of [{ ...proof }, JSON.parse(JSON.stringify(proof)), null, { sessionId }]) await rejects(proofService.assertCurrent(value, owner), 'OWNER_BETA_PROOF_REQUIRED');
  await rejects(createOwnerBetaSessionProof({ db, requestUser: async () => identity() }).assertCurrent(proof, owner), 'OWNER_BETA_PROOF_REQUIRED');
  await rejects(proofService.assertCurrent(proof, { ...owner, tenantId: 'acct_' + '33'.repeat(16) }), 'OWNER_BETA_OWNER_CHANGED');
  for (const options of [{ verifyProvider: 'no' }, { consent: true }, null]) await rejects(proofService.assertCurrent(proof, owner, options), 'OWNER_BETA_PROOF_OPTIONS_INVALID');
});

test('reacceptance revision, provider refresh row, audit change and revocation invalidate prior receipt even without provider verification', async () => {
  let proof = await proofService.authorize(credentials, owner);
  await acceptance(); await rejects(proofService.assertCurrent(proof, owner, { verifyProvider: false }), 'OWNER_BETA_PROOF_CHANGED');
  proof = await proofService.authorize(credentials, owner);
  await db.prepare('UPDATE sessions SET access_expires_at=access_expires_at+1').run();
  await rejects(proofService.assertCurrent(proof, owner, { verifyProvider: false }), 'OWNER_BETA_PROOF_CHANGED');
  proof = await proofService.authorize(credentials, owner);
  await db.prepare('UPDATE account_acceptance_events SET action=?').bind('revoke_google').run();
  await rejects(proofService.assertCurrent(proof, owner, { verifyProvider: false }), 'OWNER_BETA_ACCEPTANCE_REQUIRED');
  await acceptance(); proof = await proofService.authorize(credentials, owner);
  await acceptance({ action: 'revoke_google', decision: 'revoked', retainHistory: true });
  await rejects(proofService.assertCurrent(proof, owner, { verifyProvider: false }), 'OWNER_BETA_PROOF_CHANGED');
  assert.ok(await proofService.authorize(credentials, owner), 'Fresh authorization respects native access after OCR withdrawal');
});

test('revocation during provider authorization or recheck cannot complete with a stale durable snapshot', async () => {
  const racing = createOwnerBetaSessionProof({ db, now: () => instant, requestUser: async () => { await db.prepare('DELETE FROM sessions').run(); return identity(); } });
  await rejects(racing.authorize(credentials, owner), 'OWNER_BETA_SESSION_REQUIRED');
});

test('completion does a fresh durable read; revoked consent cannot hide behind issued proof or provider cache', async () => {
  const proof = await proofService.authorize(credentials, owner);
  assert.equal(await proofService.assertCurrent(proof, owner, { verifyProvider: false }), proof);
  assert.equal(calls.length, 1); assert.equal(queries.length, 3);
  instant += 600000;
  await rejects(proofService.assertCurrent(proof, owner, { verifyProvider: false }), 'OWNER_BETA_SESSION_REQUIRED');
});

test('each fresh D1 snapshot starts independently on primary, never a cached session or read replica', async () => {
  const primarySessions = [];
  const primaryDb = { prepare: () => assert.fail('Reads must use fresh primary D1 session'), withSession(constraint) { primarySessions.push(constraint); return db; } };
  const service = createOwnerBetaSessionProof({ db: primaryDb, now: () => instant, requestUser: async () => identity() });
  const proof = await service.authorize(credentials, owner);
  await service.assertCurrent(proof, owner); await service.assertCurrent(proof, owner, { verifyProvider: false });
  assert.deepEqual(primarySessions, Array(5).fill('first-primary'));
});

test('malformed durable timestamps and revisions are refused rather than interpreted as a receipt', async () => {
  await db.prepare('UPDATE sessions SET updated_at=?').bind('2026').run();
  await rejects(proofService.authorize(credentials, owner), 'OWNER_BETA_SESSION_REQUIRED');
  await db.prepare('UPDATE sessions SET updated_at=?').bind(stamp()).run();
  await acceptance({ revision: '-'.repeat(36) });
  await rejects(proofService.authorize(credentials, owner), 'OWNER_BETA_ACCEPTANCE_REQUIRED');
  await acceptance(); await db.prepare('UPDATE account_acceptance_events SET accepted_at=?,recorded_at=?').bind('2026', '2026').run();
  await rejects(proofService.authorize(credentials, owner), 'OWNER_BETA_ACCEPTANCE_REQUIRED');
});

test('consent mutation while provider rechecks dispatch is observed again before returning authorization', async () => {
  let change = false;
  const service = createOwnerBetaSessionProof({ db, now: () => instant, requestUser: async () => { if (change) await acceptance(); return identity(); } });
  const proof = await service.authorize(credentials, owner); change = true;
  await rejects(service.assertCurrent(proof, owner), 'OWNER_BETA_PROOF_CHANGED');
  await rejects(service.authorize(credentials, owner), 'OWNER_BETA_PROOF_CHANGED');
});

test('bounded provider verification deadline cannot authorize a late response or expose transient credentials', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let respond;
  const service = createOwnerBetaSessionProof({ db, now: () => instant, requestUser: () => new Promise(resolve => { respond = resolve; }) });
  const pending = service.authorize(credentials, owner);
  // Let the real SQLite read and provider invocation settle before advancing the deadline.
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(typeof respond, 'function');
  const rejected = rejects(pending, 'OWNER_BETA_PROVIDER_UNAVAILABLE');
  t.mock.timers.tick(10000); await rejected;
  respond(identity()); await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.reset();
});

test('missing schema and database errors fail closed without reading/decrypting beta token material', async () => {
  const missing = createSqliteD1();
  try { await rejects(createOwnerBetaSessionProof({ db: missing, now: () => instant, requestUser: async () => identity() }).authorize(credentials, owner), 'OWNER_BETA_PROOF_UNAVAILABLE'); }
  finally { missing.close(); }
  const broken = createOwnerBetaSessionProof({ db: { prepare() { throw Error(accessToken); } }, requestUser: async () => identity() });
  await rejects(broken.authorize(credentials, owner), 'OWNER_BETA_PROOF_UNAVAILABLE');
});
test('identity-only receipts cannot escalate to native authority or be forged across purpose/instance',async()=>{
  const identityProof=await proofService.authorizeIdentity(credentials,owner);
  assert.equal(identityProof.acceptanceRevision,undefined);assert.doesNotMatch(JSON.stringify(identityProof),/token|purpose|consent|storage/i);
  await rejects(proofService.assertCurrent(identityProof,owner,{verifyProvider:false}),'OWNER_BETA_PROOF_PURPOSE_INVALID');
  assert.equal(await proofService.assertCurrentIdentity(identityProof,owner),identityProof);
  const nativeProof=await proofService.authorize(credentials,owner);
  await rejects(proofService.assertCurrentIdentity(nativeProof,owner),'OWNER_BETA_PROOF_PURPOSE_INVALID');
  await rejects(proofService.assertCurrentIdentity({...identityProof},owner),'OWNER_BETA_PROOF_REQUIRED');
  await rejects(createOwnerBetaSessionProof({db,requestUser:async()=>user,now:()=>instant}).assertCurrentIdentity(identityProof,owner),'OWNER_BETA_PROOF_REQUIRED');
});
test('identity metadata permission survives missing Terms but retains all durable/provider revocation guards',async()=>{
  await db.prepare('DELETE FROM account_acceptance').run();await db.prepare('DELETE FROM account_acceptance_events').run();
  const proof=await proofService.authorizeIdentity(credentials,owner);assert.equal(await proofService.assertCurrentIdentity(proof,owner),proof);
  await rejects(proofService.authorize(credentials,owner),'OWNER_BETA_ACCEPTANCE_REQUIRED');
  user={...user,id:'foreign-owner'};await rejects(proofService.assertCurrentIdentity(proof,owner),'OWNER_BETA_IDENTITY_UNVERIFIED');user=identity();
  await db.prepare('DELETE FROM sessions').run();await rejects(proofService.assertCurrentIdentity(proof,owner,{verifyProvider:false}),'OWNER_BETA_SESSION_REQUIRED');
});
test('identity-only authorization applies exact beta origin, expiry, account and strict credential shape',async()=>{
  await rejects(proofService.authorizeIdentity({...credentials,purpose:'native'},owner),'OWNER_BETA_CREDENTIALS_INVALID');
  const proof=await proofService.authorizeIdentity(credentials,owner);
  for(const [sql,value] of [['UPDATE sessions SET origin=?','https://manage.unetworknodes.io'],['UPDATE sessions SET access_expires_at=?',instant+30000],['UPDATE accounts SET status=?','suspended']]){
    const table=sql.includes('accounts')?'accounts':'sessions',field=sql.match(/SET (\w+)/)[1],old=(await db.prepare('SELECT * FROM '+table).first())[field];
    await db.prepare(sql).bind(value).run();await rejects(proofService.assertCurrentIdentity(proof,owner,{verifyProvider:false}),'OWNER_BETA_SESSION_REQUIRED');await db.prepare(sql).bind(old).run();
  }
  assert.ok(queries.filter(sql=>!sql.includes('account_acceptance')).length>0);
});

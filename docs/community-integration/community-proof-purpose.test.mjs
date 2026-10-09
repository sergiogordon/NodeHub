import assert from 'node:assert/strict';
import { beforeEach, afterEach, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { createSqliteD1 } from '../../server/storage/d1-sqlite-shim.mjs';
import { readMigrationSql } from '../../server/storage/migration-fixtures.mjs';
import { ACCOUNT_DISCLOSURE } from '../../src/lib/account-disclosure.mjs';
import { createOwnerBetaSessionProof } from '../../server/owner-beta-session-proof.mjs';
import { ProviderError } from '../../server/provider-http.mjs';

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

test('Community purpose requires consent and cannot recover native or identity proof',async()=>{
 const community=await proofService.authorizeCommunity(credentials,owner);assert.equal(community.acceptanceRevision,(await db.prepare('SELECT revision FROM account_acceptance').first()).revision);
 await proofService.assertCurrentCommunity(community,owner);
 await rejects(proofService.assertCurrent(community,owner),'OWNER_BETA_PROOF_PURPOSE_INVALID');
 const native=await proofService.authorize(credentials,owner);await rejects(proofService.assertCurrentCommunity(native,owner),'OWNER_BETA_PROOF_PURPOSE_INVALID');
 const identity=await proofService.authorizeIdentity(credentials,owner);await rejects(proofService.assertCurrentCommunity(identity,owner),'OWNER_BETA_PROOF_PURPOSE_INVALID');
 await db.prepare('DELETE FROM account_acceptance_events').run();await db.prepare('DELETE FROM account_acceptance').run();
 await rejects(proofService.authorizeCommunity(credentials,owner),'OWNER_BETA_ACCEPTANCE_REQUIRED');
 await proofService.authorizeIdentity(credentials,owner);
});

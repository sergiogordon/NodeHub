import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createSqliteD1 } from './storage/d1-sqlite-shim.mjs';
import { readMigrationSql } from './storage/migration-fixtures.mjs';
import { ACCOUNT_DISCLOSURE } from './owner-manual-account-disclosure.mjs';
import { BETA_CONTEXT_ACCOUNT_ID as BETA, CANONICAL_CONTEXT_ACCOUNT_ID as CANONICAL, BETA_CONTEXT_DISCLOSURE as D, BETA_CONTEXT_DISCLOSURE_HASH as HASH, readOwnerBetaContextConsent, changeOwnerBetaContextConsent, assertOwnerBetaContextConsent, finalizeOwnerBetaContext, assertOwnerBetaContextFinalization } from './owner-beta-context-consent.mjs';
const NOW=Date.parse('2026-10-09T12:00:00Z'),WALLET='0x'+'12'.repeat(20);
const schema=readFileSync(new URL('../owner-beta-migrations/beta/0034_owner_beta_context_consent.sql',import.meta.url),'utf8');
async function harness(t,{migrate=true}={}){
 const db=createSqliteD1();db.exec(readMigrationSql());if(migrate)db.exec(schema);t.after(()=>db.close());
 const stamp=new Date(NOW-1000).toISOString(),proof={tenantId:CANONICAL,betaAccountId:BETA,subjectId:'synthetic-owner',walletAddress:WALLET,sessionId:'s'.repeat(43),sessionUpdatedAt:stamp,acceptanceRevision:randomUUID()};
 await db.prepare("INSERT INTO accounts(id,unetwork_subject,wallet_address,plan_id,created_at,updated_at) VALUES(?,?,?,'pilot',?,?)").bind(BETA,proof.subjectId,WALLET,stamp,stamp).run();
 await db.prepare("INSERT INTO organizations(id,account_id,name,created_at) VALUES('org_dddddddddddddddddddddddddddddddd',?,'Synthetic owner',?)").bind(BETA,stamp).run();
 await db.prepare("INSERT INTO organization_members(organization_id,account_id,subject_id,wallet_address,role,created_at) VALUES('org_dddddddddddddddddddddddddddddddd',?,?,?,'owner',?)").bind(BETA,proof.subjectId,WALLET,stamp).run();
 await db.prepare("INSERT INTO sessions(id,account_id,unetwork_subject,wallet_address,chain_id,origin,encrypted_access_token,encrypted_refresh_token,access_expires_at,expires_at,created_at,updated_at) VALUES(?,?,?,?,1,'https://beta.unetworknodes.io','synthetic','synthetic',?,?,?,?)").bind(proof.sessionId,BETA,proof.subjectId,WALLET,NOW+3600000,NOW+3600000,stamp,stamp).run();
 await db.prepare("INSERT INTO account_acceptance(account_id,subject_id,revision,mutation_id,terms_version,privacy_version,google_version,google_decision,accepted_at,updated_at,action) VALUES(?,?,?,?,?,?,?,'declined',?,?,'accept_terms')").bind(BETA,proof.subjectId,proof.acceptanceRevision,randomUUID(),ACCOUNT_DISCLOSURE.termsVersion,ACCOUNT_DISCLOSURE.privacyVersion,ACCOUNT_DISCLOSURE.googleVersion,stamp,stamp).run();
 await db.prepare("INSERT INTO account_acceptance_events(id,account_id,subject_id,revision,terms_version,privacy_version,google_version,google_decision,accepted_at,recorded_at,action) VALUES(?,?,?,?,?,?,?,'declined',?,?,'accept_terms')").bind(randomUUID(),BETA,proof.subjectId,proof.acceptanceRevision,ACCOUNT_DISCLOSURE.termsVersion,ACCOUNT_DISCLOSURE.privacyVersion,ACCOUNT_DISCLOSURE.googleVersion,stamp,stamp).run();
 const state={now:NOW},now=()=>state.now,body=(decision='accept',expectedRevision=null)=>({action:'context_consent',decision,expectedRevision,mutationId:randomUUID(),disclosureVersion:D.version,disclosureHash:HASH});
 return {db,proof,state,now,body,accept:()=>changeOwnerBetaContextConsent(db,proof,body(),now)};
}
test('new scope is default unavailable without beta schema; existing account consent is not72 consent',async t=>{
 const h=await harness(t,{migrate:false});assert.equal((await readOwnerBetaContextConsent(h.db,h.proof,h.now,{allowUnavailable:true})).available,false);
 await assert.rejects(assertOwnerBetaContextConsent(h.db,h.proof,null,h.now),{code:'OWNER_BETA_CONTEXT_CONSENT_UNAVAILABLE'});
});
test('accept/revoke independently creates immutable actor/account/scope audit and preserves base acceptance',async t=>{
 const h=await harness(t),before=await h.db.prepare('SELECT * FROM account_acceptance').first();
 assert.equal((await readOwnerBetaContextConsent(h.db,h.proof,h.now)).accepted,false);
 const accepted=await h.accept();assert.equal(accepted.accepted,true);assert.equal(accepted.disclosure.contextHours,72);assert.equal(accepted.disclosure.hash,HASH);
 const event=await h.db.prepare('SELECT * FROM owner_beta_context_consent_events WHERE revision=?').bind(accepted.revision).first();assert.equal(event.subject_id,h.proof.subjectId);assert.equal(event.canonical_account_id,CANONICAL);assert.equal(event.acceptance_revision,h.proof.acceptanceRevision);
 assert.deepEqual(await h.db.prepare('SELECT * FROM account_acceptance').first(),before);
 await assert.rejects(h.db.prepare('UPDATE owner_beta_context_consent_events SET decision=?').bind('revoked').run(),/IMMUTABLE/);
 await assert.rejects(h.db.prepare('DELETE FROM owner_beta_context_consent_events').run(),/IMMUTABLE/);
 const revoked=await changeOwnerBetaContextConsent(h.db,h.proof,h.body('revoke',accepted.revision),h.now);assert.equal(revoked.accepted,false);assert.equal(revoked.decision,'revoked');
 await assert.rejects(assertOwnerBetaContextConsent(h.db,h.proof,accepted.revision,h.now),{code:'OWNER_BETA_CONTEXT_CONSENT_REQUIRED'});
});
test('concurrent initial acceptance has oneCAS winner; exact mutation replay cannot renew/reaccept',async t=>{
 const h=await harness(t),body=h.body(),other=h.body();const outcomes=await Promise.allSettled([changeOwnerBetaContextConsent(h.db,h.proof,body,h.now),changeOwnerBetaContextConsent(h.db,h.proof,other,h.now)]);
 assert.equal(outcomes.filter(x=>x.status==='fulfilled').length,1);const landed=await readOwnerBetaContextConsent(h.db,h.proof,h.now);assert.equal((await h.db.prepare('SELECT count(*) AS n FROM owner_beta_context_consent_events').first()).n,1);
 const winning=outcomes[0].status==='fulfilled'?body:other;h.state.now+=1;assert.equal((await changeOwnerBetaContextConsent(h.db,h.proof,winning,h.now)).revision,landed.revision);
 await assert.rejects(changeOwnerBetaContextConsent(h.db,h.proof,{...winning,decision:'revoke'},h.now),{code:'OWNER_BETA_CONTEXT_MUTATION_CONFLICT'});
 const revoked=await changeOwnerBetaContextConsent(h.db,h.proof,h.body('revoke',landed.revision),h.now);
 assert.equal((await changeOwnerBetaContextConsent(h.db,h.proof,winning,h.now)).revision,revoked.revision,'old replay cannot resurrect consent');
 const fresh=await changeOwnerBetaContextConsent(h.db,h.proof,h.body('accept',revoked.revision),h.now);assert.equal(fresh.accepted,true);await assert.rejects(assertOwnerBetaContextConsent(h.db,h.proof,landed.revision,h.now),{code:'OWNER_BETA_CONTEXT_CONSENT_CHANGED'});
});
for(const field of ['betaAccountId','tenantId','subjectId','walletAddress'])test(`foreign ${field} cannot read/mutate scoped receipt`,async t=>{
 const h=await harness(t),foreign={...h.proof,[field]:field==='walletAddress'?'0x'+'34'.repeat(20):'foreign'};
 await assert.rejects(changeOwnerBetaContextConsent(h.db,foreign,h.body(),h.now));assert.equal((await h.db.prepare('SELECT count(*) AS n FROM owner_beta_context_consent_events').first()).n,0);
});
for(const change of ['session-expiry','origin','role','account','missing-audit','disclosure','future-audit'])test(`${change} never authorizes paid context`,async t=>{
 const h=await harness(t);const accepted=await h.accept();
 if(change==='session-expiry')await h.db.prepare('UPDATE sessions SET expires_at=?').bind(NOW).run();
 if(change==='origin')await h.db.prepare('UPDATE sessions SET origin=?').bind('https://manage.unetworknodes.io').run();
 if(change==='role')await h.db.prepare('UPDATE organization_members SET role=?').bind('admin').run();
 if(change==='account')await h.db.prepare('UPDATE accounts SET status=?').bind('suspended').run();
 if(change==='missing-audit'){h.db.exec('DROP TRIGGER owner_beta_context_consent_event_no_delete');await h.db.prepare('DELETE FROM owner_beta_context_consent_events').run();}
 if(change==='disclosure')await h.db.prepare('UPDATE owner_beta_context_consent SET revision=?,disclosure_hash=?,mutation_id=?').bind(randomUUID(),'0'.repeat(64),randomUUID()).run();
 if(change==='future-audit')await h.db.prepare('UPDATE owner_beta_context_consent SET revision=?,updated_at=?,mutation_id=?').bind(randomUUID(),NOW+1,randomUUID()).run();
 await assert.rejects(assertOwnerBetaContextConsent(h.db,h.proof,accepted.revision,h.now));
});
test('new legitimate session can revoke original session receipt without erasing immutable audit',async t=>{
 const h=await harness(t),accepted=await h.accept(),fresh={...h.proof,sessionId:'t'.repeat(43)};
 await h.db.prepare('UPDATE sessions SET id=?').bind(fresh.sessionId).run();
 const state=await changeOwnerBetaContextConsent(h.db,fresh,h.body('revoke',accepted.revision),h.now);assert.equal(state.accepted,false);
 assert.equal((await h.db.prepare('SELECT count(*) AS n FROM owner_beta_context_consent_events').first()).n,2);
});
test('finalization uniquely pins receipt/context/knowledge/session for30s without renewing it',async t=>{
 const h=await harness(t),accepted=await h.accept(),body={action:'context_finalize',runId:randomUUID(),expectedRevision:accepted.revision,contextHash:'a'.repeat(64),knowledgeHash:'b'.repeat(64)};
 const final=await finalizeOwnerBetaContext(h.db,h.proof,body,h.now);h.state.now+=1000;
 assert.deepEqual(await finalizeOwnerBetaContext(h.db,h.proof,body,h.now),final);
 await assert.rejects(finalizeOwnerBetaContext(h.db,h.proof,{...body,contextHash:'c'.repeat(64)},h.now),{code:'OWNER_BETA_CONTEXT_FINALIZATION_CHANGED'});
 h.state.now=NOW+30000;await assert.rejects(assertOwnerBetaContextFinalization(h.db,h.proof,body,h.now),{code:'OWNER_BETA_CONTEXT_FINALIZATION_CHANGED'});
});
test('withdrawal before finalization creates no authorization; later reaccept cannot revive old proof',async t=>{
 const h=await harness(t),accepted=await h.accept(),body={action:'context_finalize',runId:randomUUID(),expectedRevision:accepted.revision,contextHash:'a'.repeat(64),knowledgeHash:'b'.repeat(64)};
 const revoked=await changeOwnerBetaContextConsent(h.db,h.proof,h.body('revoke',accepted.revision),h.now);
 await assert.rejects(finalizeOwnerBetaContext(h.db,h.proof,body,h.now),{code:'OWNER_BETA_CONTEXT_CONSENT_REQUIRED'});
 assert.equal((await h.db.prepare('SELECT count(*) AS n FROM owner_beta_context_finalizations').first()).n,0);
 await changeOwnerBetaContextConsent(h.db,h.proof,h.body('accept',revoked.revision),h.now);await assert.rejects(finalizeOwnerBetaContext(h.db,h.proof,body,h.now),{code:'OWNER_BETA_CONTEXT_CONSENT_CHANGED'});
});

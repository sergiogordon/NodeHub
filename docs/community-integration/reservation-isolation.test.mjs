import test from 'node:test';
import assert from 'node:assert/strict';
import { createD1CommunityGenerationBudget } from '../../server/storage/d1-community-generation-budget.mjs';
import { createD1SupportBrainStore } from '../../server/storage/d1-support-brain-store.mjs';
import { createSqliteD1 } from '../../server/storage/d1-sqlite-shim.mjs';
import { readMigrationSql } from '../../server/storage/migration-fixtures.mjs';
test('patched normal store neither reads, hydrates, recovers nor overwrites purpose reservations while shared counts remain',async t=>{
 const db=createSqliteD1();db.exec(readMigrationSql());t.after(()=>db.close());
 const session={tenantId:'test-canonical-owner',subjectId:'owner'},stamp='2026-10-09T12:00:00.000Z';
 const store=createD1SupportBrainStore({db,storageKey:'ab'.repeat(32)});
 const normal={tenantId:session.tenantId,subjectId:session.subjectId,runId:'reply-one',scopeId:'support-thread',idempotencyKey:'reply-one',conversationId:'thread',licenseId:'license',createdAt:stamp,updatedAt:stamp};
 await store.claimRun(normal);
 const budget=createD1CommunityGenerationBudget({db,storageKey:'ab'.repeat(32),now:()=>Date.parse(stamp),assertCanonicalOwner:async()=>{},
 reservationFence:async()=>({sql:'EXISTS(SELECT 1 FROM support_runs WHERE tenant_id=? AND run_id=?)',bindings:[session.tenantId,'reply-one']})});
 const job={row:{tenant_id:session.tenantId,job_id:'a'.repeat(64),revision:'job-revision',policy_revision:null,contact_revision:null},value:{conversationId:'thread',licenseId:'license',messagesHash:'message-hash',knowledgeEvidence:{snapshotId:'knowledge'}}};
 const reserved=await budget.reserve(session,job,'mock-request');
 const raw=await db.prepare('SELECT * FROM support_runs WHERE run_id=?').bind(reserved.reservationId).first();
 assert.equal(await store.getRun(session.tenantId,reserved.reservationId),null);
 assert.equal(await store.findRunByIdempotency(session.tenantId,raw.scope_id,raw.idempotency_key),null);
 await store.hydrate();
 await assert.rejects(store.claimRun({...normal,purpose:'community_generation',scopeId:raw.scope_id,runId:'forged'}));
 await assert.rejects(store.completeRun({...normal,scopeId:raw.scope_id,runId:reserved.reservationId}));
 assert.throws(()=>store.saveRun({...normal,scopeId:raw.scope_id,runId:reserved.reservationId}));
 // A forged ordinary scope with the reservation's run ID cannot UPSERT its ciphertext.
 await store.saveRun({...normal,scopeId:'forged-support-scope',runId:reserved.reservationId});await store.flush();
 assert.equal((await db.prepare('SELECT payload FROM support_runs WHERE run_id=?').bind(reserved.reservationId).first()).payload,raw.payload);
 assert.equal((await db.prepare('SELECT count(*) AS n FROM support_runs').first()).n,2);
 assert.equal((await store.getRun(session.tenantId,'reply-one')).runId,'reply-one');
});

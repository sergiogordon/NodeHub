import test from 'node:test';
import assert from 'node:assert/strict';
import { knowledgeHarness } from './fixtures/knowledge-harness.mjs';
import { createNodeRequest,createNodeResponse } from './runtime/http-bridge.mjs';
import { createSqliteD1 } from './storage/d1-sqlite-shim.mjs';
import { readMigrations } from './storage/migration-fixtures.mjs';

const root='/api/settings/luna/knowledge';
async function observedBody(h,path,body,{origin=h.origin,cookie=h.state.cookie}={}){
  const req=createNodeRequest(new Request(h.origin+path,{method:'POST',headers:{origin,cookie,'content-type':'application/json'}}));
  let reads=0;
  req[Symbol.asyncIterator]=async function*(){reads++;yield new TextEncoder().encode(body);};
  const output=createNodeResponse();
  await h.handler()(req,output.res);
  const result=output.state();
  return {status:result.status,body:JSON.parse(result.chunks.join('')),reads};
}

test('disabled dedicated binary processing rejects before JSON body read',async t=>{
  const h=await knowledgeHarness({imageGate:false}); t.after(()=>h.db.close());
  h.env.SUPPORT_KNOWLEDGE_TEXT_ONLY='1';h.restart();
  const result=await observedBody(h,root+'/process','{ malformed-json');
  assert.equal(result.reads,0,'Disabled OCR processor consumed and parsed the body');
  assert.equal(result.body.error.code,'KNOWLEDGE_TEXT_ONLY');
  assert.equal(h.state.calls.length,0);
});

test('origin and session failures occur before body reading',async t=>{
  const h=await knowledgeHarness({imageGate:false}); t.after(()=>h.db.close());
  for(const options of [{origin:'https://foreign.test'},{cookie:''}]){
    const result=await observedBody(h,root+'/process','{ malformed-json',options);
    assert.equal(result.reads,0);assert.ok([401,403].includes(result.status));
  }
  assert.equal(h.state.calls.length,0);
});

test('text-only owner can save/publish/rollback and binary imports cannot call mocked provider',async t=>{
  const h=await knowledgeHarness({imageGate:false});t.after(()=>h.db.close());
  h.env.SUPPORT_KNOWLEDGE_TEXT_ONLY='1';h.restart();
  let r=await h.call(root,{action:'save',revision:null,text:'Safe connection advice.'});assert.equal(r.status,200);
  let p=await h.call(root,{action:'publish',revision:r.body.data.revision,draftId:r.body.data.draft.id,reviewed:true,reviewedIssues:[],idempotencyKey:'text-only-publish'});assert.equal(p.status,200);
  const first=p.body.data.active.id;
  let a=await h.call(root,{action:'archive',revision:p.body.data.revision,idempotencyKey:'text-only-archive'});assert.equal(a.status,200);
  let b=await h.call(root,{action:'rollback',revision:a.body.data.revision,targetId:first,idempotencyKey:'text-only-rollback'});assert.equal(b.status,200);
  assert.notEqual(b.body.data.active.id,first);assert.equal(b.body.data.active.rollbackTargetId,first);
  for(const mime of ['image/png','image/jpeg','application/pdf']){
    let no=await h.call(root,{action:'import',revision:b.body.data.revision,idempotencyKey:'blocked-'+mime.replace(/[^a-z]/g,''),mime,image:'invalid'});
    assert.equal(no.body.error.code,'KNOWLEDGE_TEXT_ONLY');
  }
  assert.equal(h.state.calls.length,0);
});

test('partial migrations fail closed without provider calls; legacy authenticated session stays readable',async t=>{
  const h=await knowledgeHarness({imageGate:false});t.after(()=>h.db.close());
  h.env.SUPPORT_KNOWLEDGE_TEXT_ONLY='1';h.restart();
  h.db.exec('DROP TABLE luna_knowledge');
  assert.equal((await h.call(root)).status,503);
  assert.equal((await h.call(root,{action:'save',revision:null,text:'Cannot persist.'})).status,503);
  assert.equal((await h.call('/api/session')).status,200);
  h.db.exec('DROP TABLE luna_guide_jobs');
  assert.equal((await h.call(root+'/guides')).status,503);
  assert.equal(h.state.calls.length,0);
});

for(const last of [19,20,21,22,23,24])test(`schema through migration ${last} retains compatibility with wallet auth controls`,async t=>{
  const db=createSqliteD1();t.after(()=>db.close());
  const migrations=readMigrations();
  const added=migrations.filter(m=>Number(m.name.slice(0,4))>=20);
  assert.equal(new Set(added.map(m=>m.name)).size,added.length,'each migration file name is unique');
  for(const m of migrations.filter(m=>Number(m.name.slice(0,4))<=last))db.exec(m.sql);
  // These cases focus on older feature migrations, while BFF auth now requires
  // the independent shared-rate-limit and inactivity tables. Apply that additive
  // migration in the isolated fixture so the legacy rows are exercised through
  // the current authentication boundary.
  const walletAuthMigration=migrations.find(m=>m.name==='0045_wallet_auth_security.sql');
  assert.ok(walletAuthMigration,'wallet auth security migration is present');
  db.exec(walletAuthMigration.sql);
  const h=await knowledgeHarness({db,imageGate:false});
  h.env.SUPPORT_KNOWLEDGE_TEXT_ONLY='1';h.env.NODEHUB_COMMUNITY_REVIEW='1';h.env.NODEHUB_COMMUNITY_DEFAULT_TENANT_ID=h.tenantId;h.restart();
  assert.equal((await h.call('/api/session')).status,200);
  assert.equal((await h.call(root)).status,last>=20?200:503);
  assert.equal((await h.call(root+'/guides')).status,last>=21?200:503);
  assert.equal((await h.call('/api/licenses/messaging/broadcast/community')).status,last>=23?200:503);
  assert.equal((await h.call(root+'/process',{jobId:'missing'})).body.error.code,'KNOWLEDGE_TEXT_ONLY');
  assert.equal(h.state.calls.length,0);
});

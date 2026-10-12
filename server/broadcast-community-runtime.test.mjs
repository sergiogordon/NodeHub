import { BETA_CONTEXT_ACCOUNT_ID, BETA_CONTEXT_DISCLOSURE, BETA_CONTEXT_DISCLOSURE_HASH, changeOwnerBetaContextConsent, assertOwnerBetaContextConsent } from './owner-beta-context-consent.mjs';
import { ACCOUNT_DISCLOSURE } from './owner-manual-account-disclosure.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createCommunityDrafting,COMMUNITY_GENERATION_ACCEPTED } from './broadcast-community-drafting.mjs';
import { createBroadcastCommunity } from './broadcast-community.mjs';
import { createCommunityKnowledge } from './broadcast-community-knowledge.mjs';
import { createD1BroadcastCommunityStore } from './storage/d1-broadcast-community-store.mjs';
import { createD1CommunityGenerationBudget } from './storage/d1-community-generation-budget.mjs';
import { createD1SupportBrainStore } from './storage/d1-support-brain-store.mjs';
import { createSqliteD1 } from './storage/d1-sqlite-shim.mjs';
import { readMigrationSql,readMigrations } from './storage/migration-fixtures.mjs';
const NOW=Date.parse('2026-10-09T12:00:00Z'), hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const KEY='ab'.repeat(32), text='Restart the app and check your connection.';
import { createCommunityBetaContext } from './broadcast-community-beta-context.mjs';
import { createCommunityBetaContext as createLegacyCommunityBetaContext } from './owner-community-legacy-beta-context.mjs';
import { createCommunityProductionApi } from './broadcast-community-production-api.mjs';
import { createCommunityResponsesProvider } from './broadcast-community-responses.mjs';
import { readFileSync } from 'node:fs';
import { createD1SupportAISettingsStore } from './storage/d1-support-ai-settings.mjs';
import { LUNA_TERMS } from './support-ai-settings.mjs';
import { createCommunityCanonicalStores,OWNER_BETA_ACCOUNT_ID } from './broadcast-community-canonical-store.mjs';
import { randomUUID } from 'node:crypto';
import { readConfig } from '../scripts/release-artifact.mjs';
const BETA_RELEASE_VARS=readConfig().env.beta.vars;
const unavailableService=method=>async()=>{throw new Error(`unexpected owner RPC in community runtime fixture: ${method}`);};
async function harness(t,{messages=[{id:"recent-ack",senderUserId:"mock-ulo",body:"Thanks",sentAt:new Date(NOW-86400000).toISOString()}]}={}) {
  const db=createSqliteD1();db.exec(readMigrationSql());t.after(()=>db.close());
  const session={tenantId:BETA_CONTEXT_ACCOUNT_ID,subjectId:'mock-owner'};
  const state={now:NOW,calls:[],messages,published:'published-1',support:false,allowed:true,hook:null};
  const store=createD1BroadcastCommunityStore({db,storageKey:KEY,now:()=>state.now});
  const owner=s=>{if(s.tenantId!==session.tenantId || s.subjectId!==session.subjectId)throw Object.assign(new Error(),{code:'COMMUNITY_OWNER_REQUIRED'});};
  const snapshot=()=>({snapshotId:state.published,sharedRevisionId:'shared-1',tenantRevisionId:state.published,
    policies:[{policyId:'setup',version:state.published,customerSafe:true,content:text}]});
  const knowledge=createCommunityKnowledge({service:{snapshot:async()=>snapshot(),assertSnapshot:async(s,p)=>{
    owner(s);if(p.snapshotId!==state.published)throw Object.assign(new Error(),{code:'COMMUNITY_KNOWLEDGE_CHANGED'});
    return {tenantId:s.tenantId,revision:null};
  }},retrieve:s=>s.policies});
  const community=createBroadcastCommunity({store,knowledge,assertOwner:owner,generationConsent:async(_session,generation)=>{if(generation.contextConsentRevision)await assertOwnerBetaContextConsent(db,state.contextProof,generation.contextConsentRevision,()=>state.now);},now:()=>state.now,defaultEnabledTenantId:session.tenantId,
    loadTarget:async(s,{licenseId})=>({licenseId,leaseId:'mock-lease',conversationId:'mock-thread',leaseStartAt:new Date(NOW-86400000).toISOString(),
      eligibility:{uloUserId:'mock-ulo',isEligible:state.allowed,unoOptedIn:true,uloOptedIn:state.allowed},status:{flagged:false}}),
    loadConversation:async()=>({conversation:{id:'mock-thread',licenseId:'mock-license',leaseId:'mock-lease',unoUserId:session.subjectId,uloUserId:'mock-ulo'},
      messages:state.messages,myOptIn:true,theirOptIn:state.allowed,isArchived:false,hasMore:false}),loadSupportState:async()=>state.support});
  const runStore=createD1SupportBrainStore({db,storageKey:KEY,runsEnabled:true});
  const budget=createD1CommunityGenerationBudget({db,storageKey:KEY,assertCanonicalOwner:owner,now:()=>state.now,
    reservationFence:async(s,j)=>({sql:'EXISTS(SELECT 1 FROM community_jobs WHERE tenant_id=? AND job_id=? AND revision=? AND state=?)',bindings:[s.tenantId,j.row.job_id,j.row.revision,'review']})});
  const draft={customerDraft:text,usedPolicyIds:['setup'],claimSupport:[{claim:text,sourceIds:['setup']}]};
  const provider={generate:async packet=>{state.calls.push({phase:'generate',packet});await state.hook?.('generate');return state.output??draft;},
    review:async packet=>{state.calls.push({phase:'review',packet});await state.hook?.('review');return {approved:true,toneAccepted:true,bodyHash:hash(packet.draft.customerDraft)};}};
  const drafting=createCommunityDrafting({store,community,knowledge,budget,provider,assertOwner:owner,accepted:true,now:()=>state.now});
  const controls=await community.controls(session);
  await community.command(session,{action:'settings',revision:controls.revision,policy:{...controls.policy,cadenceDays:1}});
  const preview=await community.command(session,{action:'preview',licenseId:'mock-license'});
  const input={jobId:preview.jobId,revision:preview.revision,idempotencyKey:'attempt-one'};
  return {db,session,state,store,knowledge,community,runStore,budget,drafting,preview,input};
}

async function runtimeHarness(t,options){
 const h=await harness(t,options),owner={...h.session,tenantId:OWNER_BETA_ACCOUNT_ID,walletAddress:'0x'+'12'.repeat(20)},stamp=new Date(NOW-1000).toISOString();
 h.db.exec(readFileSync(new URL('../owner-beta-migrations/beta/0032_owner_beta_community_tickets.sql',import.meta.url),'utf8'));
 h.db.exec(readFileSync(new URL('../owner-beta-migrations/beta/0034_owner_beta_context_consent.sql',import.meta.url),'utf8'));
 const proof={...owner,betaAccountId:h.session.tenantId,sessionId:'s'.repeat(43),sessionUpdatedAt:stamp,acceptanceRevision:randomUUID()};
 h.state.contextProof=proof;
 await h.db.prepare('INSERT INTO accounts(id,unetwork_subject,wallet_address,plan_id,created_at,updated_at) VALUES(?,?,?,?,?,?)').bind(h.session.tenantId,owner.subjectId,owner.walletAddress,'pilot',stamp,stamp).run();
 await h.db.prepare('INSERT INTO sessions(id,account_id,unetwork_subject,wallet_address,chain_id,origin,encrypted_access_token,encrypted_refresh_token,access_expires_at,expires_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').bind(proof.sessionId,h.session.tenantId,owner.subjectId,owner.walletAddress,1,'https://beta.unetworknodes.io','unused','unused',NOW+600000,NOW+600000,stamp,stamp).run();
 await h.db.prepare('INSERT INTO account_acceptance(account_id,subject_id,revision,mutation_id,terms_version,privacy_version,google_version,google_decision,accepted_at,updated_at,action) VALUES(?,?,?,?,?,?,?,?,?,?,?)').bind(h.session.tenantId,owner.subjectId,proof.acceptanceRevision,randomUUID(),ACCOUNT_DISCLOSURE.termsVersion,ACCOUNT_DISCLOSURE.privacyVersion,ACCOUNT_DISCLOSURE.googleVersion,'declined',stamp,stamp,'accept_terms').run();
 await h.db.prepare("INSERT INTO organizations(id,account_id,name,created_at) VALUES('org_cccccccccccccccccccccccccccccccc',?,'Synthetic owner',?)").bind(h.session.tenantId,stamp).run();
 await h.db.prepare("INSERT INTO organization_members(organization_id,account_id,subject_id,wallet_address,role,created_at) VALUES('org_cccccccccccccccccccccccccccccccc',?,?,?,'owner',?)").bind(h.session.tenantId,owner.subjectId,owner.walletAddress,stamp).run();
 await h.db.prepare("INSERT INTO account_acceptance_events(id,account_id,subject_id,revision,terms_version,privacy_version,google_version,google_decision,accepted_at,recorded_at,action) VALUES(?,?,?,?,?,?,?,'declined',?,?,'accept_terms')").bind(randomUUID(),h.session.tenantId,owner.subjectId,proof.acceptanceRevision,ACCOUNT_DISCLOSURE.termsVersion,ACCOUNT_DISCLOSURE.privacyVersion,ACCOUNT_DISCLOSURE.googleVersion,stamp,stamp).run();
 await changeOwnerBetaContextConsent(h.db,proof,{action:'context_consent',decision:'accept',expectedRevision:null,mutationId:randomUUID(),disclosureVersion:BETA_CONTEXT_DISCLOSURE.version,disclosureHash:BETA_CONTEXT_DISCLOSURE_HASH},()=>h.state.now);
 await h.db.prepare('INSERT INTO owner_beta_testing(beta_account_id,enabled,revision,mutation_id,expires_at,updated_at) VALUES(?,?,?,?,?,?)').bind(h.session.tenantId,1,randomUUID(),randomUUID(),NOW+600000,NOW).run();
 const env={...BETA_RELEASE_VARS,DB:h.db,NODEHUB_STORAGE_KEY:KEY,OWNER_BETA_API:Object.fromEntries(['status','setTesting','create','get','feedback','copied','scheduleStatus','setSchedule','assertSchedulerAuthority','createScheduledNativeRun'].map(method=>[method,unavailableService(`OWNER_BETA_API.${method}`)])),OWNER_BETA_OCR:Object.fromEntries(['profile','authorize','extract'].map(method=>[method,unavailableService(`OWNER_BETA_OCR.${method}`)])),OWNER_COMMUNITY_API:{generate:unavailableService('OWNER_COMMUNITY_API.generate')}};
 const proofs={authorizeCommunity:async()=>{if(h.state.revoked)throw Object.assign(new Error(),{code:'OWNER_BETA_SESSION_REQUIRED'});return proof;},assertCurrentCommunity:async()=>{if(h.state.revoked)throw Object.assign(new Error(),{code:'OWNER_BETA_SESSION_REQUIRED'});}};
 const context=createCommunityBetaContext({env,accepted:true,now:()=>h.state.now,dependencies:{proofs,store:h.store,community:h.community,knowledge:h.knowledge}});
 const canonical=createSqliteD1();canonical.exec(readMigrations().filter(m=>m.name.slice(0,4)<='0024').map(m=>m.sql).join('\n'));t.after(()=>canonical.close());
 const budget=createD1CommunityGenerationBudget({db:canonical,storageKey:'cd'.repeat(32),now:()=>h.state.now,assertCanonicalOwner:async()=>{},reservationFence:async()=>({sql:'EXISTS(SELECT 1)',bindings:[]})});
 const settings={runtime:async()=>{if(h.state.settingsChanged)throw Object.assign(new Error(),{code:'LUNA_SETTINGS_CHANGED'});return {revision:'settings-1',apiKey:'synthetic-key'};}};
 const provider=createCommunityResponsesProvider({apiKey:'synthetic-key',beforeCall:async()=>{},fetchImpl:async(url,init)=>{
  assert.equal(url,'https://api.openai.com/v1/responses');assert.equal(init.redirect,'manual');
  const req=JSON.parse(init.body),packet=JSON.parse(req.input),phase=req.text.format.name==='community_review'?'review':'generate';
  h.state.calls.push({phase,packet,request:req});await h.state.hook?.(phase);
  const output=phase==='generate'?(h.state.output??{customerDraft:text,usedPolicyIds:['setup'],claimSupport:[{claim:text,sourceIds:['setup']}] }):{approved:true,toneAccepted:true,bodyHash:hash(packet.draft.customerDraft)};
  return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(output)}]}]});
 }});
 const api=createCommunityProductionApi({env:{DB:canonical,BETA_PROOF_DB:h.db,OWNER_COMMUNITY_GENERATION:'1',OWNER_BETA_CONTEXT_72H_ENABLED:'1'},context,accepted:true,now:()=>h.state.now,dependencies:{proofs,settings,budget,provider,stores:{resolveOwner:async()=>owner,assertOwner:async()=>{}},knowledge:{snapshot:async()=>({snapshotId:'canonical-1'}),assertSnapshot:async()=>{if(h.state.canonicalChanged)throw Object.assign(new Error(),{code:'COMMUNITY_KNOWLEDGE_CHANGED'});return {revision:null};}}}});
 return {...h,owner,env,proofs,context,api,canonical,provider,credentials:{sessionId:proof.sessionId,accessToken:'synthetic-only'}};
}
test('two-D1 runtime generates from beta-loaded sources, reserves canonical ledger, returns owner review and no send',async t=>{
 const h=await runtimeHarness(t),result=await h.api.generate(h.credentials,h.input);
 assert.equal(result.body,text);assert.equal(result.state,'review');assert.equal(result.liveDispatchEnabled,false);assert.equal(h.state.calls.length,2);
 assert.equal((await h.canonical.prepare('SELECT count(*) AS n FROM support_runs').first()).n,1);
 assert.equal((await h.db.prepare('SELECT count(*) AS n FROM support_runs').first()).n,0);
 assert.equal((await h.db.prepare('SELECT state FROM owner_beta_community_tickets').first()).state,'completed');
 assert.deepEqual(h.state.calls[0].packet.transcript.map(m=>m.id),["recent-ack"]);assert.equal(h.state.calls[0].request.store,false);
 const approved=await h.community.command(h.session,{action:'review',jobId:result.jobId,revision:result.revision,decision:'approve'});assert.equal(approved.state,'approved');
 await assert.rejects(h.api.generate(h.credentials,{...h.input,revision:result.revision,idempotencyKey:'other'}));assert.equal(h.state.calls.length,2);
});
test('concurrent runtime attempts and lost response never dispatch duplicate generation',async t=>{
 const h=await runtimeHarness(t),results=await Promise.allSettled([h.api.generate(h.credentials,h.input),h.api.generate(h.credentials,{...h.input,idempotencyKey:'another'})]);
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(h.state.calls.length,2);assert.equal((await h.canonical.prepare('SELECT count(*) AS n FROM support_runs').first()).n,1);
});
for(const change of ['stop','mute','support','contact','policy','knowledge','paused','revoked','settings','canonical','expired'])test(`${change} between calls suppresses two-D1 result without refund or retry`,async t=>{
 const h=await runtimeHarness(t);h.state.hook=async phase=>{if(phase!=='generate')return;
  if(change==='stop')h.state.messages=[{id:'new',senderUserId:'mock-ulo',body:'STOP',sentAt:new Date(NOW-1000).toISOString()}];
  if(change==='mute')await h.community.command(h.session,{action:'mute',contactId:h.preview.contactId,muted:true});
  if(change==='contact')await h.community.recordContact(h.session,{licenseId:'mock-license'});
  if(change==='support')h.state.support=true;
  if(change==='policy'){const c=await h.community.controls(h.session);await h.community.command(h.session,{action:'settings',revision:c.revision,policy:{...c.policy,tone:'warm'}});}
  if(change==='knowledge')h.state.published='changed';
  if(change==='paused')await h.db.prepare('UPDATE owner_beta_testing SET enabled=0').run();
  if(change==='revoked')h.state.revoked=true;
  if(change==='settings')h.state.settingsChanged=true;
  if(change==='canonical')h.state.canonicalChanged=true;
  if(change==='expired')h.state.now+=61000;
 };
 await assert.rejects(h.api.generate(h.credentials,h.input));assert.equal(h.state.calls.length,1);assert.equal((await h.canonical.prepare('SELECT count(*) AS n FROM support_runs').first()).n,1);
 await assert.rejects(h.api.generate(h.credentials,h.input));assert.equal(h.state.calls.length,1);
});
test('browser packets cannot replace activity, knowledge, identity or provider permission',async t=>{
 const h=await runtimeHarness(t);for(const extra of [{packet:{}},{owner:{}},{activity:{}},{knowledge:{}},{purpose:'support'}])await assert.rejects(h.api.generate(h.credentials,{...h.input,...extra}),{code:'COMMUNITY_GENERATION_INVALID'});
 h.state.allowed=false;await assert.rejects(h.api.generate(h.credentials,h.input));assert.equal(h.state.calls.length,0);assert.equal((await h.canonical.prepare('SELECT count(*) AS n FROM support_runs').first()).n,0);
});
test('source/config gates deny before private state or credential access',async()=>{
 await assert.rejects(createCommunityProductionApi({env:{OWNER_COMMUNITY_GENERATION:'1',OWNER_BETA_CONTEXT_72H_ENABLED:'1'},accepted:false}).generate({},{}),{code:'COMMUNITY_GENERATION_NOT_ACTIVATED'});
 await assert.rejects(createCommunityBetaContext({env:{OWNER_COMMUNITY_GENERATION:'1',OWNER_BETA_CONTEXT_72H_ENABLED:'1'},accepted:false}).claim({}, {}, {jobId:'a'.repeat(64),revision:'mock',idempotencyKey:'mock'}),{code:'COMMUNITY_GENERATION_NOT_ACTIVATED'});
});
test('model output stream is bounded, refusal/incomplete/redirect rejected with no retries',async()=>{
 for(const response of [new Response('x'.repeat(32001)),Response.json({status:'incomplete'}),Response.json({status:'completed',output:[{type:'message',content:[{type:'refusal'}]}]}),new Response('',{status:302})]){
  let calls=0;const p=createCommunityResponsesProvider({apiKey:'synthetic',fetchImpl:async()=>{calls++;return response;}});
  await assert.rejects(p.generate({policies:[{policyId:'setup'}]}));assert.equal(calls,1);
 }
});

for(const change of ['session','consent','testing'])test(`${change} at final SQL write cannot land a tailored draft`,async t=>{
 const h=await runtimeHarness(t),transition=h.store.transition;
 const protectedStore={...h.store,transition:async(...args)=>{if(args[2]?.communityContextFence){await h.db.prepare(change==='session'?"UPDATE sessions SET updated_at=?":change==='consent'?"UPDATE account_acceptance SET revision=?":"UPDATE owner_beta_testing SET revision=?").bind(randomUUID()).run();}return transition(...args);}};
 // Context's internal stores are not externally writable. Test the same trusted SQL fence on its final transition directly.
 const job=await h.store.loadJob(h.session.tenantId,h.input.jobId);job.value={...job.value,body:text};
 const fence={sql:change==='session'?"EXISTS(SELECT 1 FROM sessions WHERE updated_at=?)":change==='consent'?"EXISTS(SELECT 1 FROM account_acceptance WHERE revision=?)":"EXISTS(SELECT 1 FROM owner_beta_testing WHERE revision=?)",bindings:[(await h.db.prepare(change==='session'?'SELECT updated_at AS pin FROM sessions':change==='consent'?'SELECT revision AS pin FROM account_acceptance':'SELECT revision AS pin FROM owner_beta_testing').first()).pin]};
 await assert.rejects(protectedStore.transition(job,'review',{bindCurrent:true,communityContextFence:fence}),{code:'COMMUNITY_STATE_CHANGED'});
 assert.notEqual((await h.store.loadJob(h.session.tenantId,h.input.jobId)).value.body,text);
});

for(const support of [false,true])test(`default beta provider reads include transient bearer and persisted support=${support} is observed`,async t=>{
 const h=await runtimeHarness(t),record={conversation:{id:'mock-thread',licenseId:'mock-license',leaseId:'mock-lease',unoUserId:h.owner.subjectId,uloUserId:'mock-ulo',unoBlockedAt:null,uloBlockedAt:null,createdAt:new Date(NOW-86400000).toISOString(),updatedAt:new Date(NOW-86400000).toISOString()},userRole:'uno',myOptIn:true,theirOptIn:true,isArchived:false,hasMore:false,messages:h.state.messages};let reads=0;
 const fetchImpl=async(url,init)=>{reads++;assert.equal(init.headers.authorization,'Bearer synthetic-only');const path=new URL(url).pathname;
  if(path.endsWith('licenses_get_all_ids'))return Response.json([{id:'mock-license',alias:'Synthetic',isBound:true,isLeased:true,attested:null}]);
  if(path.endsWith('licenses_get_licenses'))return Response.json([{id:'mock-license',ownerWalletAddress:h.owner.walletAddress,isLeased:true,leaseUserId:'mock-ulo',flagged:false}]);
  if(path.endsWith('get_lease_id_by_license'))return Response.json({leaseCode:'mock-lease',startAt:new Date(NOW-86400000).toISOString(),endAt:'2027-09-01T00:00:00Z',sharePercentage:45,minUptimePercentage:60});
  if(path.endsWith('messaging_contact_eligibility_get'))return Response.json([{activeLeaseId:'mock-lease',conversationId:'mock-thread',isEligible:true,reason:'OK',unoUserId:h.owner.subjectId,uloUserId:'mock-ulo',unoOptedIn:true,uloOptedIn:true}]);
  if(path.endsWith('messaging_conversation_get_for_lease'))return Response.json(record.conversation);
  if(path.endsWith('messaging_conversation_get'))return Response.json(record);
  throw new Error('Unexpected mocked route '+path);
 };
 if(support)await h.db.prepare('INSERT INTO support_thread_contexts(tenant_id,thread_id,conversation_id,participant_identity,recent_messages,durable_summary,unresolved_issue,updated_at) VALUES(?,?,?,?,?,?,?,?)').bind(h.session.tenantId,'persisted-support','mock-thread','mock-ulo','[]','{}','Connection issue',new Date(NOW).toISOString()).run();
 const context=createCommunityBetaContext({env:h.env,accepted:true,fetchImpl,now:()=>h.state.now,dependencies:{proofs:h.proofs,knowledge:h.knowledge}});
 if(support)await assert.rejects(context.claim(h.credentials,h.owner,h.input),{code:'COMMUNITY_RECHECK_REQUIRED'});
 else {const ticket=await context.claim(h.credentials,h.owner,h.input);assert.equal(ticket.packet.activity.deviceState,'unknown');assert.equal(ticket.job.row.payload,undefined);assert.equal(ticket.job.value.alias,undefined);}
 assert.ok(reads>0);
});

test('default production owner/key/knowledge/SQL budget adapters execute against actual0001–0024 schema only',async t=>{
 const h=await runtimeHarness(t),stamp=new Date(NOW-1000).toISOString(),org='org_'+'33'.repeat(16);
 await h.canonical.prepare("INSERT INTO accounts(id,unetwork_subject,wallet_address,plan_id,created_at,updated_at) VALUES(?,?,?,'pilot',?,?)").bind(h.owner.tenantId,h.owner.subjectId,h.owner.walletAddress,stamp,stamp).run();
 await h.canonical.prepare('INSERT INTO organizations(id,account_id,name,created_at) VALUES(?,?,?,?)').bind(org,h.owner.tenantId,'Synthetic',stamp).run();
 await h.canonical.prepare("INSERT INTO organization_members(organization_id,account_id,subject_id,wallet_address,role,created_at) VALUES(?,?,?,?,'owner',?)").bind(org,h.owner.tenantId,h.owner.subjectId,h.owner.walletAddress,stamp).run();
 const settings=createD1SupportAISettingsStore({db:h.canonical,storageKey:'cd'.repeat(32)});
 await settings.save(h.owner.tenantId,h.owner.subjectId,null,{revision:randomUUID(),updatedAt:stamp,enabled:true,apiKey:'synthetic-key',termsVersion:LUNA_TERMS.version});
 const adapter=createCommunityCanonicalStores({db:h.canonical,storageKey:'cd'.repeat(32),now:()=>NOW});assert.equal(adapter.runStore,undefined);assert.equal(adapter.settingsStore.save,undefined);assert.equal(adapter.knowledgeStore.save,undefined);
 const api=createCommunityProductionApi({env:{DB:h.canonical,BETA_PROOF_DB:h.db,NODEHUB_STORAGE_KEY:'cd'.repeat(32),OWNER_COMMUNITY_GENERATION:'1',OWNER_BETA_CONTEXT_72H_ENABLED:'1'},context:h.context,accepted:true,now:()=>NOW,dependencies:{proofs:h.proofs,provider:h.provider}});
 const result=await api.generate(h.credentials,h.input);assert.equal(result.state,'review');assert.equal((await h.canonical.prepare('SELECT count(*) AS n FROM support_runs').first()).n,1);
 const tables=(await h.canonical.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()).results.map(r=>r.name);
 for(const absent of ['account_acceptance','account_acceptance_events','owner_beta_testing','owner_beta_executor_cutovers','owner_beta_community_tickets'])assert.equal(tables.includes(absent),false);
 await h.canonical.prepare("UPDATE organization_members SET role='admin'").run();await assert.rejects(adapter.resolveOwner(),{code:'OWNER_BETA_OWNER_REQUIRED'});
});

test('Community revoke hides status and same-preview replay, blocks review and renewed old draft reuse',async t=>{
 const h=await runtimeHarness(t),result=await h.api.generate(h.credentials,h.input),proof=h.state.contextProof;
 const before=await h.db.prepare('SELECT revision FROM owner_beta_context_consent').first();
 const revoked=await changeOwnerBetaContextConsent(h.db,proof,{action:'context_consent',decision:'revoke',expectedRevision:before.revision,mutationId:randomUUID(),disclosureVersion:BETA_CONTEXT_DISCLOSURE.version,disclosureHash:BETA_CONTEXT_DISCLOSURE_HASH},()=>h.state.now);
 const state=await h.community.status(h.session);assert.equal(state.jobs.find(j=>j.jobId===result.jobId).body,null);
 const replay=await h.community.command(h.session,{action:'preview',licenseId:'mock-license'});assert.equal(replay.body,null);
 await assert.rejects(h.community.command(h.session,{action:'review',jobId:result.jobId,revision:result.revision,decision:'approve'}));
 await changeOwnerBetaContextConsent(h.db,proof,{action:'context_consent',decision:'accept',expectedRevision:revoked.revision,mutationId:randomUUID(),disclosureVersion:BETA_CONTEXT_DISCLOSURE.version,disclosureHash:BETA_CONTEXT_DISCLOSURE_HASH},()=>h.state.now);
 assert.equal((await h.community.status(h.session)).jobs.find(j=>j.jobId===result.jobId).body,null);assert.equal(h.state.calls.length,2);
});


test('flag0 blocks legacy Community generation before private state while saved drafts remain reviewable',async t=>{
 const h=await runtimeHarness(t),generated=await h.api.generate(h.credentials,h.input);h.env.OWNER_BETA_CONTEXT_72H_ENABLED='0';
 const approved=await h.community.command(h.session,{action:'review',jobId:generated.jobId,revision:generated.revision,decision:'approve'});assert.equal(approved.state,'approved');assert.equal(approved.body,text);
 h.db.exec('DROP TABLE owner_beta_context_finalizations; DROP TABLE owner_beta_context_consent; DROP TABLE owner_beta_context_consent_events;');
 const legacy=createLegacyCommunityBetaContext({env:h.env,accepted:true,now:()=>h.state.now,dependencies:{proofs:h.proofs,store:h.store,community:h.community,knowledge:h.knowledge}});
 await assert.rejects(legacy.claim(h.credentials,h.owner,{...h.input,idempotencyKey:'legacy-disabled'}),/BETA_UNSAFE_CONFIGURATION/);
 assert.equal(h.state.calls.length,2,'the rejected legacy path does not dispatch an additional model call');
});


test('reusable approved broadcast never consumes a generation ticket, reservation or provider call',async t=>{
  const h=await runtimeHarness(t);
  await h.community.command(h.session,{action:'review',jobId:h.preview.jobId,revision:h.preview.revision,decision:'reject'});
  const current=await h.community.controls(h.session);
  await h.community.command(h.session,{action:'broadcast',revision:current.revision,broadcast:{category:'check_in',template:'How is {{license_name}} going? Reply here for help.'}});
  const preview=await h.community.command(h.session,{action:'preview',licenseId:'mock-license'});assert.equal(preview.reusableBroadcast,true);
  await assert.rejects(h.api.generate(h.credentials,{jobId:preview.jobId,revision:preview.revision,idempotencyKey:'must-not-generate'}),{code:'COMMUNITY_BROADCAST_REUSE_ONLY'});
  assert.equal(h.state.calls.length,0);assert.equal((await h.canonical.prepare('SELECT count(*) AS n FROM support_runs').first()).n,0);
});


test('eligible generation transmits only the current conversation last72h to both model phases',async t=>{
  const h=await runtimeHarness(t,{messages:[
    {id:'old-private',senderUserId:'mock-owner',body:'OLD_PRIVATE_HISTORY_MUST_NOT_TRANSFER',sentAt:new Date(NOW-8*86400000).toISOString()},
    {id:'recent-ack',senderUserId:'mock-ulo',body:'Thanks',sentAt:new Date(NOW-86400000).toISOString()},
  ]});
  assert.equal(h.preview.state,'review');const result=await h.api.generate(h.credentials,h.input);assert.equal(result.state,'review');
  assert.equal(h.state.calls.length,2);
  for(const call of h.state.calls){assert.deepEqual(call.packet.transcript.map(m=>m.id),['recent-ack']);assert.doesNotMatch(JSON.stringify(call.request),/OLD_PRIVATE_HISTORY_MUST_NOT_TRANSFER|old-private/);}
});

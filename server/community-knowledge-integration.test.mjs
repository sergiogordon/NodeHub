import {createKnowledgeService,retrieveKnowledge} from './luna-knowledge.mjs';
import {createD1KnowledgeStore} from './storage/d1-luna-knowledge.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createBroadcastCommunity } from './broadcast-community.mjs';
import { createCommunityDelivery } from './broadcast-community-delivery.mjs';
import { createCommunityKnowledge } from './broadcast-community-knowledge.mjs';
import { createMessagingBroadcast } from './license-broadcast.mjs';
import { createD1BroadcastCommunityStore } from './storage/d1-broadcast-community-store.mjs';
import { createD1MessagingOutbox } from './storage/d1-messaging-outbox.mjs';
import { createSqliteD1 } from './storage/d1-sqlite-shim.mjs';
import { readMigrationSql } from './storage/migration-fixtures.mjs';
import { COMMUNITY_TEMPLATES } from './broadcast-community-policy.mjs';

const NOW=Date.parse('2026-10-07T12:00:00Z');
const failure=code=>Object.assign(new Error(code),{code,status:409});
async function harness(t,{decorateStore}={}) {
  const db=createSqliteD1();db.exec(readMigrationSql());t.after(()=>db.close());
  const session={tenantId:'acct_'+'1'.repeat(32),subjectId:'uno-delivery',accessToken:'synthetic-access'};
  const sessionId='s'.repeat(43),wallet='0x'+'ab'.repeat(20);
  await db.prepare("INSERT INTO accounts (id,unetwork_subject,wallet_address,plan_id,created_at,updated_at) VALUES (?,?,?,'free',?,?)").bind(session.tenantId,session.subjectId,wallet,new Date(NOW).toISOString(),new Date(NOW).toISOString()).run();
  await db.prepare("INSERT INTO sessions (id,account_id,unetwork_subject,wallet_address,chain_id,origin,encrypted_access_token,encrypted_refresh_token,access_expires_at,expires_at,created_at,updated_at) VALUES (?,?,?,?,1,'http://localhost:5173','synthetic-encrypted','synthetic-encrypted',?,?,?,?)")
    .bind(sessionId,session.tenantId,session.subjectId,wallet,NOW+3*86400000,NOW+3*86400000,new Date(NOW).toISOString(),new Date(NOW).toISOString()).run();
  const state={now:NOW,sends:0,mode:'ok',readFails:false,messages:new Map(),owner:true,active:true,support:false,restricted:false,
    published:'published-1',draft:'draft-1',queue:[],licenseIds:['license-a'],contactHook:null};
  const assertOwner=s=>{if(!state.owner || s.tenantId!==session.tenantId || s.subjectId!==session.subjectId)throw failure('COMMUNITY_OWNER_REQUIRED');};
  const requireTenantSession=async tenant=>{if(!state.active || tenant!==session.tenantId)throw failure('PROVIDER_SESSION_UNAVAILABLE');return session;};
  const assertTenantSession=(tenant,s)=>{if(!state.active || tenant!==session.tenantId || s!==session)throw failure('PROVIDER_SESSION_UNAVAILABLE');};
  const target=async(s,{licenseId})=>({licenseId,alias:'Synthetic '+licenseId,leaseId:state.replacementLease??'lease-'+licenseId,conversationId:'thread-'+licenseId,
    leaseStartAt:new Date(NOW-86400000).toISOString(),status:{flagged:false},eligibility:{isEligible:!state.restricted,unoUserId:s.subjectId,unoOptedIn:true,uloOptedIn:!state.restricted,uloUserId:'ulo-'+licenseId}});
  const conversation=async(s,target)=>{
    if(state.readFails)throw failure('PROVIDER_NETWORK_ERROR');
    return {conversation:{id:target.conversationId,licenseId:target.licenseId,leaseId:target.leaseId,unoUserId:s.subjectId,uloUserId:target.eligibility.uloUserId,
      createdAt:new Date(NOW-86400000).toISOString(),updatedAt:new Date(state.now).toISOString()},userRole:'uno',myOptIn:true,theirOptIn:!state.restricted,
      isArchived:false,hasMore:false,messages:structuredClone(state.messages.get(target.licenseId)??[])};
  };
  const knowledgeStore=createD1KnowledgeStore({db,storageKey:'ab'.repeat(32)});
  const realKnowledge=createKnowledgeService({store:knowledgeStore,assertOwner,now:()=>state.now});
  const saved=await realKnowledge.command(session,{action:'save',revision:null,text:'Reviewed connection advice.'});
  const published=await realKnowledge.command(session,{action:'publish',revision:saved.revision,draftId:saved.draft.id,reviewed:true,reviewedIssues:[],idempotencyKey:'initial-publish-key'});
  state.published=published.active.id;
  const knowledge=createCommunityKnowledge({service:realKnowledge,retrieve:retrieveKnowledge});
  const store=()=>{
    const base=createD1BroadcastCommunityStore({db,storageKey:'ab'.repeat(32),now:()=>state.now});
    const wrapped={...base,claimDeliveryContact:async(...args)=>{const result=await base.claimDeliveryContact(...args);await state.contactHook?.(args[0],base);return result;}};
    return decorateStore?decorateStore(wrapped,state):wrapped;
  };
  const broadcast=createMessagingBroadcast({sessions:{requireSession:requireTenantSession.bind(null,session.tenantId)},now:()=>state.now,
    readMessagingOptIn:async()=>true,readLicenseIdentities:async()=>state.licenseIds.map(id=>({id,isBound:true,isLeased:true,alias:'Synthetic '+id})),
    readMessagingEligibility:async(s,id)=>[{...(await target(s,{licenseId:id})).eligibility,activeLeaseId:'lease-'+id,conversationId:'thread-'+id}]});
  const community=()=>createBroadcastCommunity({store:store(),assertOwner,knowledge,now:()=>state.now,defaultEnabledTenantId:session.tenantId,
    loadTarget:target,loadConversation:conversation,loadSupportState:async()=>state.support,audience:(ctx,cursor)=>broadcast.communityAudience(ctx,cursor)});
  const delivery=(accepted=true)=>createCommunityDelivery({store:store(),community:community(),accepted,now:()=>state.now,
    outbox:createD1MessagingOutbox({db,storageKey:'ab'.repeat(32),now:()=>state.now}),requireTenantSession,assertTenantSession,assertOwner,sessionProof:()=>({id:sessionId}),
    readOwnedMessagingTarget:target,readMessagingConversation:conversation,sendQueue:async m=>state.queue.push(m),
    request:async(path,options)=>{
      assert.equal(path,'/functions/v1/messaging_send_message');assert.equal(options.method,'POST');assert.equal(options.accessToken,'synthetic-access');
      assert.equal(Object.keys(options.body).sort().join(','),'body,leaseId');assert.ok(Object.values(COMMUNITY_TEMPLATES).includes(options.body.body));state.sends++;
      const licenseId=options.body.leaseId.slice('lease-'.length);
      const message={id:'sent-'+state.sends,conversationId:'thread-'+licenseId,senderUserId:session.subjectId,body:options.body.body,sentAt:new Date(state.now).toISOString(),readAt:null};
      if(state.mode!=='no-change')state.messages.set(licenseId,[...(state.messages.get(licenseId)??[]),message]);
      if(state.mode==='read-failure')state.readFails=true;
      if(state.mode==='lost-response')throw failure('PROVIDER_NETWORK_ERROR');return{message};
    }});
  const prepare=async(id='license-a')=>{
    const p=await community().command(session,{action:'preview',licenseId:id});assert.equal(p.state,'review');
    const result=await community().command(session,{action:'review',jobId:p.jobId,revision:p.revision,decision:'approve'});return result;
  };
  const activate=async(jobs,patch={})=>delivery().prepareActivation(session,{enabled:true,jobIds:jobs.map(j=>j.jobId),recipientHashes:jobs.map(j=>j.contactId),categories:[...new Set(jobs.map(j=>j.category))],
    startsAt:state.now,expiresAt:state.now+86400000,dailyLimit:5,cumulativeLimit:20,...patch});
  const work=j=>'work-community-delivery-'+j.jobId;
  return{db,state,session,store,community,delivery,prepare,activate,work,target,broadcast,requireTenantSession,realKnowledge};
}


async function archive(h, key) {
  const before=await h.realKnowledge.status(h.session);
  const after=await h.realKnowledge.command(h.session,{action:'archive',revision:before.revision,idempotencyKey:key});
  assert.equal(after.active,null);
}

test('real encrypted knowledge archive after final review check prevents approval',async t=>{
  let armed=false;
  const h=await harness(t,{decorateStore:base=>({...base,transition:async(record,state,options)=>{
    if(armed && state==='approved'){armed=false;await archive(h,'late-review-archive');}
    return base.transition(record,state,options);
  }})});
  const j=await h.community().command(h.session,{action:'preview',licenseId:'license-a'});
  armed=true;
  let result,error;
  try{result=await h.community().command(h.session,{action:'review',jobId:j.jobId,revision:j.revision,decision:'approve'});}catch(e){error=e;}
  assert.equal((await h.realKnowledge.status(h.session)).active,null);
  if(error)assert.ok(['COMMUNITY_STATE_CHANGED','KNOWLEDGE_CHANGED'].includes(error.code),error.code);
  assert.notEqual((await h.store().loadJob(h.session.tenantId,j.jobId)).row.state,'approved','Archived real D1 knowledge still approved');
});

test('real encrypted knowledge archive before final delivery fence prevents provider POST',async t=>{
  let archived=false;
  const h=await harness(t,{decorateStore:base=>({...base,fenceDelivery:async(...args)=>{
    if(!archived){archived=true;await archive(h,'late-delivery-archive');}
    return base.fenceDelivery(...args);
  }})});
  const j=await h.prepare();await h.activate([j]);
  const result=await h.delivery().process(h.work(j));
  assert.equal(result.delivery,'suppressed');
  assert.equal((await h.realKnowledge.status(h.session)).active,null);
  assert.equal(h.state.sends,0,'Archived real D1 knowledge still authorized a mocked provider POST');
});

test('draft saved before review and delivery leaves immutable published evidence usable',async t=>{
  const h=await harness(t),j=await h.community().command(h.session,{action:'preview',licenseId:'license-a'});
  const before=await h.realKnowledge.status(h.session),pub=before.active.id;
  await h.realKnowledge.command(h.session,{action:'save',revision:before.revision,text:'Unpublished edited diagnostic advice.'});
  const approved=await h.community().command(h.session,{action:'review',jobId:j.jobId,revision:j.revision,decision:'approve'});
  assert.equal(approved.state,'approved');assert.equal(approved.provenance.tenantRevisionId,pub);
  await h.activate([approved]);
  const latest=await h.realKnowledge.status(h.session);
  await h.realKnowledge.command(h.session,{action:'save',revision:latest.revision,text:'Another unpublished edit.'});
  const delivered=await h.delivery().process(h.work(approved));
  assert.equal(delivered.delivery,'verified');assert.equal(h.state.sends,1);
});

for(const operation of ['publish','rollback'])test(`late ${operation} prevents dormant mocked delivery`,async t=>{
  let armed=true;
  const h=await harness(t,{decorateStore:base=>({...base,fenceDelivery:async(...args)=>{
    if(armed){
      armed=false;let latest=await h.realKnowledge.status(h.session);
      if(operation==='rollback')await h.realKnowledge.command(h.session,{action:'rollback',revision:latest.revision,targetId:latest.active.id,idempotencyKey:'late-rollback-key'});
      else{
        latest=await h.realKnowledge.command(h.session,{action:'save',revision:latest.revision,text:'New published advice.'});
        await h.realKnowledge.command(h.session,{action:'publish',revision:latest.revision,draftId:latest.draft.id,reviewed:true,reviewedIssues:[],idempotencyKey:'late-publish-key'});
      }
    }
    return base.fenceDelivery(...args);
  }})});
  const j=await h.prepare();await h.activate([j]);await h.delivery().process(h.work(j));
  assert.equal(h.state.sends,0,`Late ${operation} authorized a mocked provider POST`);
});

test('missing delivery migration cannot cause mocked transport or reset reservation',async t=>{
  const h=await harness(t),j=await h.prepare();await h.activate([j]);h.db.exec('DROP TABLE community_delivery_reservations');
  const result=await h.delivery().process(h.work(j));
  assert.equal(h.state.sends,0);assert.equal(result.delivery,'suppressed');
  assert.equal((await h.store().loadJob(h.session.tenantId,j.jobId)).row.reserved,1);
});

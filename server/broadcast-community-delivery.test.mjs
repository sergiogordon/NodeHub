import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createBroadcastCommunity } from './broadcast-community.mjs';
import { createCommunityDelivery, COMMUNITY_DELIVERY_ACCEPTED } from './broadcast-community-delivery.mjs';
import { createCommunityKnowledge } from './broadcast-community-knowledge.mjs';
import { createMessagingBroadcast } from './license-broadcast.mjs';
import { createBroadcastCommunityPlanner } from './broadcast-community-planner.mjs';
import { createD1BroadcastCommunityStore } from './storage/d1-broadcast-community-store.mjs';
import { createD1MessagingOutbox } from './storage/d1-messaging-outbox.mjs';
import { createD1WalletSessionStore } from './storage/d1-session-store.mjs';
import { createD1TenantDirectory } from './storage/d1-tenant-store.mjs';
import { createWalletSessions } from './wallet-session.mjs';
import { createDurableLicenseMessaging } from './durable-license-messaging.mjs';
import { createSqliteD1 } from './storage/d1-sqlite-shim.mjs';
import { readMigrationSql } from './storage/migration-fixtures.mjs';
import { COMMUNITY_TEMPLATES, COMMUNITY_TONES } from './broadcast-community-policy.mjs';
import { communityGenerationContext } from './community-context-window.mjs';

const NOW=Date.parse('2026-10-07T12:00:00Z'),hash=v=>createHash('sha256').update(v).digest('hex');
const failure=code=>Object.assign(new Error(code),{code,status:409});
async function harness(t,{decorateStore,tenantKnowledge=false,scoped=false,executorId='production-community-v1'}={}) {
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
  const target=async(s,{licenseId})=>({licenseId,alias:state.aliases?.[licenseId]??'Synthetic '+licenseId,leaseId:state.replacementLease??'lease-'+licenseId,conversationId:'thread-'+licenseId,
    leaseStartAt:new Date(NOW-86400000).toISOString(),status:{flagged:false},eligibility:{isEligible:!state.restricted,unoUserId:s.subjectId,unoOptedIn:true,uloOptedIn:!state.restricted,uloUserId:'ulo-'+licenseId}});
  const conversation=async(s,target)=>{
    if(state.readFails)throw failure('PROVIDER_NETWORK_ERROR');
    return {conversation:{id:target.conversationId,licenseId:target.licenseId,leaseId:target.leaseId,unoUserId:s.subjectId,uloUserId:target.eligibility.uloUserId,
      createdAt:new Date(NOW-86400000).toISOString(),updatedAt:new Date(state.now).toISOString()},userRole:'uno',myOptIn:true,theirOptIn:!state.restricted,
      isArchived:false,hasMore:false,messages:structuredClone(state.messages.get(target.licenseId)??[])};
  };
  const snapshot=s=>({snapshotId:hash(s.tenantId+state.published),sharedRevisionId:'shared-reviewed-1',tenantRevisionId:state.published,
    policies:[{policyId:'tenant-setup',version:state.published,content:'Synthetic approved private setup guidance',sourceId:'source-setup',evidenceSourceIds:['source-setup'],customerSafe:true}]});
  const knowledge=createCommunityKnowledge(tenantKnowledge?{service:{snapshot:async s=>snapshot(s),assertSnapshot:async(s,p)=>{if(p.snapshotId!==snapshot(s).snapshotId || p.sharedRevisionId!==snapshot(s).sharedRevisionId)throw failure('KNOWLEDGE_CHANGED');return{tenantId:s.tenantId,revision:null};}},retrieve:s=>s.policies}:{});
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
  const delivery=(accepted=true,configuredExecutorId=executorId)=>createCommunityDelivery({store:store(),community:community(),accepted,executor:scoped?{enabled:true,tenantId:session.tenantId,id:configuredExecutorId}:null,now:()=>state.now,
    outbox:createD1MessagingOutbox({db,storageKey:'ab'.repeat(32),now:()=>state.now}),requireTenantSession,assertTenantSession,assertOwner,sessionProof:()=>({id:sessionId}),
    readOwnedMessagingTarget:target,readMessagingConversation:conversation,sendQueue:async m=>state.queue.push(m),
    request:async(path,options)=>{
      assert.equal(path,'/functions/v1/messaging_send_message');assert.equal(options.method,'POST');assert.equal(options.accessToken,'synthetic-access');
      assert.equal(Object.keys(options.body).sort().join(','),'body,leaseId');assert.ok(Object.values(COMMUNITY_TONES).some(templates=>Object.values(templates).includes(options.body.body)) || state.expectedBodies?.includes(options.body.body));state.sends++;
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
    startsAt:state.now,expiresAt:state.now+86400000,dailyLimit:5,cumulativeLimit:20,...patch},(await store().loadRecord(session.tenantId,'policy','activation')).revision);
  const work=j=>'work-community-delivery-'+j.jobId;
  return{db,state,session,store,community,delivery,prepare,activate,work,target,broadcast,requireTenantSession};
}

test('unanswered outreach keeps seven-day safety history outside model context, follows up once, then pauses for thirty days', async t => {
  const h=await harness(t),day=86400000;
  const welcome=await h.prepare();await h.activate([welcome]);
  assert.equal((await h.delivery().process(h.work(welcome))).delivery,'verified');
  h.state.now=NOW+5*day;
  assert.equal((await h.community().command(h.session,{action:'preview',licenseId:'license-a'})).reason,'RECIPIENT_WEEK_LIMIT');
  h.state.now=NOW+7*day;
  await h.db.prepare('UPDATE sessions SET access_expires_at=?, expires_at=? WHERE account_id=?').bind(h.state.now+3*day,h.state.now+3*day,h.session.tenantId).run();
  const safeMessages=h.state.messages.get('license-a').map(m=>({id:m.id,at:Date.parse(m.sentAt),body:m.body,isMine:true}));
  assert.deepEqual(communityGenerationContext(safeMessages,h.state.now,{required:false}).messages,[]);
  assert.throws(()=>communityGenerationContext(safeMessages,h.state.now),{code:'COMMUNITY_RECENT_ACTIVITY_REQUIRED'});
  const followup=await h.prepare();assert.equal(followup.category,'useful_followup');
  await h.activate([followup]);
  const outcome=await h.delivery().process(h.work(followup));
  assert.equal(outcome.delivery,'verified',JSON.stringify((await h.store().loadJob(h.session.tenantId,followup.jobId)).value));
  await h.delivery().process(h.work(followup));assert.equal(h.state.sends,2);
  h.state.now=NOW+14*day;
  const paused=await h.community().command(h.session,{action:'preview',licenseId:'license-a'});
  assert.equal(paused.reason,'SECOND_NONRESPONSE_PAUSE');
  assert.equal(paused.nextEligibleAt,new Date(NOW+37*day).toISOString());
  h.state.now=NOW+40*day;
  assert.equal((await h.community().command(h.session,{action:'preview',licenseId:'license-a'})).reason,'WAITING_FOR_REPLY');
  assert.equal(h.state.sends,2);
});

test('Broadcasts discovery -> durable planner -> owner QA -> finite activation -> existing outbox -> receipt and cooldown',async t=>{
  const h=await harness(t,{tenantKnowledge:true});
  const planner=createBroadcastCommunityPlanner({store:h.store(),community:h.community(),accepted:true,defaultTenant:h.session.tenantId,now:()=>h.state.now,
    requireTenantSession:h.requireTenantSession,audienceForSession:h.broadcast.communityAudienceForSession,sendQueue:async m=>h.state.queue.push(m)});
  assert.equal((await planner.scheduled()).queued,1);
  const planned=h.state.queue.shift().workId;let result;
  for(let i=0;i<6;i++){result=await planner.process(planned);if(result.state==='completed')break;}
  assert.equal(result.state,'completed');
  const status=await h.community().status(h.session),preview=status.jobs.find(j=>j.state==='review');assert.ok(preview);
  const approved=await h.community().command(h.session,{action:'review',jobId:preview.jobId,revision:preview.revision,decision:'approve'});
  await h.activate([approved]);assert.equal((await h.delivery().scheduleTenant(h.session)).queued,1);
  const deliveryWork=h.state.queue.shift().workId;
  assert.equal((await h.delivery().process(deliveryWork)).delivery,'verified');assert.equal(h.state.sends,1);
  assert.equal((await h.delivery().process(deliveryWork)).state,'completed');assert.equal(h.state.sends,1);
  const stored=await h.store().loadJob(h.session.tenantId,approved.jobId);
  assert.equal(stored.value.knowledgeEvidence.tenantRevisionId,'published-1');assert.equal(stored.value.receipt.messageId,'sent-1');
  assert.equal((await h.community().command(h.session,{action:'preview',licenseId:'license-a'})).reason,'SHARED_CONTACT_COOLDOWN');
  const raw=JSON.stringify((await h.db.prepare('SELECT payload FROM community_records UNION ALL SELECT payload FROM community_jobs UNION ALL SELECT payload FROM messaging_outbox').all()).results);
  assert.doesNotMatch(raw,/synthetic-access|Synthetic approved|Welcome|confirmationId|lease-license/);
});
test('source-closed delivery and missing finite activation cannot send, schedule or create outbox attempts',async t=>{
  assert.equal(COMMUNITY_DELIVERY_ACCEPTED,false);
  const h=await harness(t),job=await h.prepare();
  assert.equal((await h.delivery(false).process(h.work(job))).state,'disabled');assert.equal((await h.delivery(false).scheduleTenant(h.session)).queued,0);
  assert.equal((await h.delivery().scheduleTenant(h.session)).queued,0);
  assert.equal((await h.delivery().process(h.work(job))).delivery,'suppressed');assert.equal(h.state.sends,0);
  assert.equal((await h.db.prepare('SELECT COUNT(*) AS count FROM messaging_outbox').first()).count,0);
});
test('last boundary rechecks mute/support/new inbound/operator contact/policy/knowledge/activation/provider/lease/session/quiet-hour races',async t=>{
  for(const kind of ['mute','support','inbound','operator','policy','knowledge','activation','provider','lease','session','quiet']){
    const h=await harness(t,{tenantKnowledge:true}),job=await h.prepare();await h.activate([job]);
    h.state.contactHook=async(j,store)=>{
      h.state.contactHook=null;
      if(kind==='mute'){const c=await store.loadRecord(h.session.tenantId,'contact',job.contactId);await store.saveRecord(h.session.tenantId,'contact',job.contactId,c.revision,{...c.value,muted:true});}
      if(kind==='support')h.state.support=true;
      if(kind==='inbound')h.state.messages.set('license-a',[{id:'new-inbound',conversationId:'thread-license-a',senderUserId:'ulo-license-a',body:'Please stop messaging me',sentAt:new Date(h.state.now).toISOString(),readAt:null}]);
      if(kind==='operator')await h.community().recordContact(h.session,await h.target(h.session,{licenseId:'license-a'}),{supportHold:true});
      if(kind==='policy'){const s=await h.community().controls(h.session);await h.community().command(h.session,{action:'settings',revision:s.revision,policy:{...s.policy,paused:true}});}
      if(kind==='knowledge')h.state.published='published-2';
      if(kind==='activation'){const a=await store.loadRecord(h.session.tenantId,'policy','activation');await store.saveRecord(h.session.tenantId,'policy','activation',a.revision,{...a.value,enabled:false});}
      if(kind==='provider')h.state.restricted=true;
      if(kind==='lease')h.state.replacementLease='replacement-lease';
      if(kind==='session')h.state.active=false;
      if(kind==='quiet')h.state.now=Date.parse('2026-10-07T22:00:00Z');
    };
    const result=await h.delivery().process(h.work(job));assert.equal(result.delivery,'suppressed',kind);assert.equal(h.state.sends,0,kind);
    assert.equal((await h.db.prepare('SELECT state FROM messaging_outbox').first()).state,'rejected',kind);
  }
});
test('committed response loss, delayed readback and uncertain restart never repeat the provider POST even after mute/expiry',async t=>{
  for(const mode of ['lost-response','read-failure','no-change']){
    const h=await harness(t),job=await h.prepare();await h.activate([job]);h.state.mode=mode;
    const first=await h.delivery().process(h.work(job));assert.equal(first.delivery,mode==='lost-response'?'verified':'unconfirmed');assert.equal(h.state.sends,1);
    if(mode==='lost-response')continue;
    h.state.now+=2*86400000;h.state.readFails=false;
    const c=await h.store().loadRecord(h.session.tenantId,'contact',job.contactId);await h.store().saveRecord(h.session.tenantId,'contact',job.contactId,c.revision,{...c.value,muted:true});
    assert.equal((await h.delivery().process(h.work(job))).delivery,mode==='no-change'?'unconfirmed':'verified');assert.equal(h.state.sends,1);
    if(mode==='no-change'){
      h.state.messages.set('license-a',[{id:'sent-delayed',conversationId:'thread-license-a',senderUserId:h.session.subjectId,body:COMMUNITY_TEMPLATES.welcome,sentAt:new Date(NOW).toISOString(),readAt:null}]);
      assert.equal((await h.delivery().process(h.work(job))).delivery,'verified');assert.equal(h.state.sends,1);
    }
    assert.equal((await h.store().loadRecord(h.session.tenantId,'contact',job.contactId)).value.muted,true);
  }
});
test('lost job-link and receipt persistence responses recover from the same encrypted outbox with no second send',async t=>{
  for(const phase of ['dispatching','verified']){
    let fail=true;
    const h=await harness(t,{decorateStore:base=>({...base,transition:async(record,state,options)=>{
      const result=await base.transition(record,state,options);
      if(state===phase && fail){fail=false;throw failure('SYNTHETIC_AFTER_COMMIT');}return result;
    }})});
    const job=await h.prepare();await h.activate([job]);await h.delivery().process(h.work(job));
    assert.equal(h.state.sends,phase==='dispatching'?0:1);
    h.state.now+=61000;
    const result=await h.delivery().process(h.work(job));assert.equal(result.state,'completed');
    assert.equal((await h.store().loadJob(h.session.tenantId,job.jobId)).row.state,'verified');assert.equal(h.state.sends,1);
  }
});
test('concurrent delivery claims and caps are atomic and reject non-whitelisted jobs/categories/recipients',async t=>{
  const h=await harness(t);h.state.licenseIds.push('license-b');const a=await h.prepare(),b=await h.prepare('license-b');
  await assert.rejects(h.activate([a],{categories:['reward_pressure']}),{code:'COMMUNITY_ACTIVATION_INVALID'});
  await assert.rejects(h.activate([a],{recipientHashes:[hash('other')]}),{code:'COMMUNITY_ACTIVATION_INVALID'});
  await assert.rejects(h.activate([a],{expiresAt:NOW+86400001}),{code:'COMMUNITY_ACTIVATION_INVALID'});
  await h.activate([a,b],{dailyLimit:1,cumulativeLimit:1});
  const results=await Promise.all([h.delivery().process(h.work(a)),h.delivery().process(h.work(a))]);
  assert.equal(results.filter(r=>r.delivery==='verified').length,1);assert.equal(h.state.sends,1);
  assert.equal((await h.delivery().process(h.work(b))).delivery,'suppressed');assert.equal(h.state.sends,1);
  assert.equal((await h.db.prepare('SELECT COUNT(*) AS count FROM community_delivery_reservations').first()).count,1);
  assert.equal((await h.store().loadJob(h.session.tenantId,b.jobId)).row.state,'suppressed');
});
test('published knowledge revisions are pinned; drafts do not invalidate jobs, archive/publication does and templates cannot leak private facts',async t=>{
  const h=await harness(t,{tenantKnowledge:true}),job=await h.prepare();await h.activate([job]);h.state.draft='draft-2';
  assert.equal((await h.delivery().process(h.work(job))).delivery,'verified');assert.doesNotMatch(h.state.messages.get('license-a')[0].body,/Synthetic approved/);
  const other=await harness(t,{tenantKnowledge:true}),stale=await other.prepare();await other.activate([stale]);other.state.published='archived';
  assert.equal((await other.delivery().process(other.work(stale))).delivery,'suppressed');assert.equal(other.state.sends,0);
  const record=await h.store().loadJob(h.session.tenantId,job.jobId);
  const wrong=createCommunityKnowledge();await assert.rejects(wrong.assertCurrent({...h.session,tenantId:'foreign'},record.value.knowledgeEvidence),{code:'COMMUNITY_KNOWLEDGE_CHANGED'});
});

test('an uncertain recipient keeps its barrier without starving a different approved recipient in repeated scheduling',async t=>{
  const h=await harness(t);const a=await h.prepare(),b=await h.prepare('license-b');await h.activate([a,b]);h.state.mode='no-change';
  assert.equal((await h.delivery().process(h.work(a))).delivery,'unconfirmed');h.state.mode='ok';
  const scheduled=[];
  for(let i=0;i<2;i++){assert.equal((await h.delivery().scheduleTenant(h.session)).queued,1);scheduled.push(h.state.queue.shift().workId);}
  assert.deepEqual(new Set(scheduled),new Set([h.work(a),h.work(b)]));
  assert.equal((await h.delivery().process(h.work(b))).delivery,'verified');
  assert.equal((await h.delivery().process(h.work(a))).delivery,'unconfirmed');assert.equal(h.state.sends,2);
});

test('final fence rejects mute during the last activation await, durable logout after session check, and clock expiry during CAS',async t=>{
  for(const kind of ['mute','logout','expiry','quiet']){
    const h=await harness(t,{decorateStore:(base,state)=>({...base,
      loadRecord:async(tenant,recordKind,id)=>{
        const value=await base.loadRecord(tenant,recordKind,id);
        if(kind==='mute' && state.armFenceRace && recordKind==='policy' && id==='activation'){
          state.armFenceRace=false;const c=await base.loadRecord(tenant,'contact',state.racingContact);
          await base.saveRecord(tenant,'contact',state.racingContact,c.revision,{...c.value,muted:true});
        }
        return value;
      },
      fenceDelivery:async(...args)=>{
        if(kind==='logout')await h.db.prepare('DELETE FROM sessions').run();
        const fenced=await base.fenceDelivery(...args);
        if(kind==='expiry')state.now+=1000;
        if(kind==='quiet')state.now=Date.parse('2026-10-07T22:00:00Z');
        return fenced;
      }})});
    const job=await h.prepare();await h.activate([job],kind==='expiry'?{expiresAt:NOW+1000}:{});
    h.state.racingContact=job.contactId;h.state.contactHook=()=>{h.state.armFenceRace=true;};
    assert.equal((await h.delivery().process(h.work(job))).delivery,'suppressed',kind);assert.equal(h.state.sends,0,kind);
    assert.equal((await h.db.prepare('SELECT state FROM messaging_outbox').first()).state,'rejected',kind);
  }
});

test('two durable brokers cannot use a cached delivery session after another isolate logs out',async t=>{
  const db=createSqliteD1();db.exec(readMigrationSql());t.after(()=>db.close());
  const now=()=>NOW,key='ab'.repeat(32),origin='http://localhost:5173',handle='d'.repeat(43),wallet='0x'+'bc'.repeat(20);
  const directory=createD1TenantDirectory({db,storageKey:key,now});await directory.hydrate();
  const tenant=directory.provisionForIdentity({subjectId:'uno-durable',walletAddress:wallet});await directory.flush();
  const a=createD1WalletSessionStore({db,storageKey:key,now});await a.hydrate();
  const session={tenantId:tenant.accountId,organizationId:tenant.organizationId,subjectId:'uno-durable',walletAddress:wallet,chainId:1,
    origin,accessToken:'synthetic-access',refreshToken:'synthetic-refresh',expires:NOW+3600000,accessExpires:NOW+3600000,lastActivityAt:NOW,refreshing:null};
  a.sessions.set(handle,session);a.persist();await a.flush();
  const b=createD1WalletSessionStore({db,storageKey:key,now});await b.hydrate();await b.loadSession(handle);
  const brokerA=createWalletSessions({store:a,tenantDirectory:directory,now,origins:[origin],request:async()=>null});
  const brokerB=createWalletSessions({store:b,tenantDirectory:directory,now,origins:[origin],request:async()=>null});
  assert.equal(await brokerA.requireTenantSession(tenant.accountId),session);
  let sends=0;
  const messaging=createDurableLicenseMessaging({now,outbox:createD1MessagingOutbox({db,storageKey:key,now}),
    sessions:{requireSession:()=>brokerA.requireTenantSession(tenant.accountId),assertCurrentSession:()=>brokerA.assertCurrentTenantSession(tenant.accountId,session),confirmationSessionKey:()=>hash('durable-broker-test')},
    readOwnedMessagingTarget:async()=>({licenseId:'license-broker',leaseId:'lease-broker',conversationId:'thread-broker',eligibility:{isEligible:true,unoOptedIn:true,uloOptedIn:true,uloUserId:'ulo-broker'}}),
    readMessagingConversation:async()=>({conversation:{id:'thread-broker',licenseId:'license-broker',leaseId:'lease-broker',unoUserId:'uno-durable',uloUserId:'ulo-broker',createdAt:new Date(NOW).toISOString(),updatedAt:new Date(NOW).toISOString()},messages:[],hasMore:false,isArchived:false,myOptIn:true,theirOptIn:true}),
    onContactClaim:async()=>{await brokerB.logout({origin,cookieHeader:'nodehub_session='+handle});await b.flush();},
    beforeDispatch:()=>brokerA.requireTenantSession(tenant.accountId),request:async()=>{sends++;assert.fail('Revoked cached session must not POST');}});
  const preview=await messaging.preview({}, {licenseId:'license-broker',page:1,body:COMMUNITY_TEMPLATES.welcome});
  await assert.rejects(messaging.confirm({}, {confirmationId:preview.confirmationId}),{code:'PROVIDER_SESSION_UNAVAILABLE'});
  assert.equal(sends,0);assert.equal((await db.prepare('SELECT state FROM messaging_outbox').first()).state,'rejected');
});


test('finite dormant campaign sends the exact reviewed tone once and never accepts changed tone', async t => {
  const h=await harness(t);
  const controls=await h.community().controls(h.session);
  await h.community().command(h.session,{action:'settings',revision:controls.revision,policy:{...controls.policy,tone:'concise'}});
  const job=await h.prepare();assert.equal(job.body,COMMUNITY_TONES.concise.welcome);
  await h.activate([job]);
  assert.equal((await h.delivery(false).process(h.work(job))).state,'disabled');assert.equal(h.state.sends,0);
  assert.equal((await h.delivery().process(h.work(job))).delivery,'verified');
  assert.equal(h.state.messages.get('license-a')[0].body,job.body);
  await h.delivery().process(h.work(job));assert.equal(h.state.sends,1);
  const second=await harness(t);
  const approved=await second.prepare();await second.activate([approved]);
  const saved=await second.community().controls(second.session);
  await second.community().command(second.session,{action:'settings',revision:saved.revision,policy:{...saved.policy,tone:'warm'}});
  assert.equal((await second.delivery().process(second.work(approved))).delivery,'suppressed');
  assert.equal(second.state.sends,0);
});


test('one reusable approval personalizes owned recipients through Broadcasts and the durable outbox',async t=>{
  const h=await harness(t,{tenantKnowledge:true});h.state.licenseIds=['license-a','license-b'];
  const template='Welcome to {{license_name}}! Reply here for setup help.';
  const controls=await h.community().command(h.session,{action:'broadcast',revision:null,broadcast:{category:'welcome',template}});
  assert.deepEqual(controls.policy.broadcast,{category:'welcome',template});
  const page=await h.broadcast.communityAudienceForSession(h.session,null);assert.equal(page.recipients.length,2);
  const jobs=[];
  for(const recipient of page.recipients){const job=await h.prepare(recipient.licenseId);assert.equal(job.reusableBroadcast,true);jobs.push(job);}
  assert.deepEqual(jobs.map(j=>j.body).sort(),['Welcome to Synthetic license-a! Reply here for setup help.','Welcome to Synthetic license-b! Reply here for setup help.']);
  h.state.expectedBodies=jobs.map(j=>j.body);await h.activate(jobs);
  for(const job of jobs){assert.equal((await h.delivery().process(h.work(job))).delivery,'verified');await h.delivery().process(h.work(job));}
  assert.equal(h.state.sends,2);
  assert.equal((await h.store().loadRecord(h.session.tenantId,'policy','owner')).revision,controls.revision,'recipient reuse does not reapprove or rewrite the template');
  for(const job of jobs)assert.equal((await h.community().command(h.session,{action:'preview',licenseId:job.licenseId})).reason,'SHARED_CONTACT_COOLDOWN');
  const raw=JSON.stringify((await h.db.prepare('SELECT payload FROM community_records UNION ALL SELECT payload FROM community_jobs').all()).results);
  assert.doesNotMatch(raw,/Welcome to|license_name|Synthetic license/);
});

test('reusable broadcast changes, alias changes and last-boundary revocation suppress old approvals',async t=>{
  for(const change of ['template','remove','alias','late-template']){
    const h=await harness(t);
    const saved=await h.community().command(h.session,{action:'broadcast',revision:null,broadcast:{category:'welcome',template:'Welcome to {{license_name}}.'}});
    const job=await h.prepare();await h.activate([job]);h.state.expectedBodies=[job.body];
    const update=()=>h.community().command(h.session,{action:'broadcast',revision:saved.revision,broadcast:change==='remove'?null:{category:'welcome',template:'Updated welcome to {{license_name}}.'}});
    if(change==='alias')h.state.aliases={'license-a':'Renamed node'};
    else if(change==='late-template')h.state.contactHook=async()=>{h.state.contactHook=null;await update();};
    else await update();
    assert.equal((await h.delivery().process(h.work(job))).delivery,'suppressed',change);assert.equal(h.state.sends,0,change);
  }
});


test('reusable copy cannot bypass support, STOP, mute, contact or knowledge races',async t=>{
  for(const change of ['support','stop','mute','contact','knowledge']){
    const h=await harness(t,{tenantKnowledge:true});
    await h.community().command(h.session,{action:'broadcast',revision:null,broadcast:{category:'welcome',template:'Welcome to {{license_name}}. Reply for help.'}});
    const job=await h.prepare();await h.activate([job]);h.state.expectedBodies=[job.body];
    h.state.contactHook=async()=>{
      h.state.contactHook=null;
      if(change==='support')h.state.support=true;
      if(change==='stop')h.state.messages.set('license-a',[{id:'stop',senderUserId:'ulo-license-a',body:'STOP',sentAt:new Date(h.state.now).toISOString()}]);
      if(change==='mute')await h.community().command(h.session,{action:'mute',contactId:job.contactId,muted:true});
      if(change==='contact')await h.community().recordContact(h.session,await h.target(h.session,{licenseId:'license-a'}),{supportHold:true});
      if(change==='knowledge')h.state.published='new-reviewed-guidance';
    };
    assert.equal((await h.delivery().process(h.work(job))).delivery,'suppressed',change);assert.equal(h.state.sends,0,change);
  }
});

test('disabled control-plane preparation cannot grant delivery even to accepted executor; pause invalidates prior scope',async t=>{
  const h=await harness(t),job=await h.prepare(),d=h.delivery();
  const p=await d.control(h.session,{action:'prepare',revision:null,jobIds:[job.jobId],startsAt:h.state.now,expiresAt:h.state.now+3600000,dailyLimit:1,cumulativeLimit:1});
  assert.equal(p.state,'prepared');assert.equal(p.executorConnected,false);assert.equal(p.liveDispatchEnabled,false);
  assert.equal((await d.scheduleTenant(h.session)).queued,0);assert.equal((await d.process(h.work(job))).delivery,'suppressed');assert.equal(h.state.sends,0);
  const record=await h.store().loadRecord(h.session.tenantId,'policy','activation');assert.equal(record.value.enabled,false);
  assert.equal((await d.control(h.session,{action:'pause',revision:p.revision})).state,'paused');
  await assert.rejects(d.control(h.session,{action:'pause',revision:p.revision}),e=>e.code==='COMMUNITY_STATE_CHANGED');
});
test('preparation fails closed on owner/session revocation at last read and never writes authority',async t=>{
  for(const kind of ['owner','session']){
    const h=await harness(t),job=await h.prepare(),d=h.delivery();
    await assert.rejects(d.control(h.session,{action:'prepare',revision:null,jobIds:[job.jobId],startsAt:h.state.now,expiresAt:h.state.now+3600000,dailyLimit:1,cumulativeLimit:1},{assertSession:()=>{if(kind==='owner')h.state.owner=false;else h.state.active=false;}}));
    assert.equal((await h.store().loadRecord(h.session.tenantId,'policy','activation')).value,null);assert.equal(h.state.sends,0);
  }
});

test('control status never claims legacy enabled scope is deliverable, and HTTP pause suppresses an accepted synthetic executor',async t=>{
  const h=await harness(t),job=await h.prepare();await h.activate([job]);
  const status=await h.delivery().controlStatus(h.session);assert.equal(status.state,'executor_authority_unverified');assert.equal(status.executorConnected,false);
  await h.delivery().control(h.session,{action:'pause',revision:status.revision});
  assert.equal((await h.delivery().scheduleTenant(h.session)).queued,0);
  assert.equal((await h.delivery().process(h.work(job))).delivery,'suppressed');assert.equal(h.state.sends,0);
});

async function scopedAuthority(h,job,patch={}) {
  const prepared=await h.delivery().control(h.session,{action:'prepare',revision:null,jobIds:[job.jobId],startsAt:h.state.now,expiresAt:h.state.now+3600000,dailyLimit:1,cumulativeLimit:1,...patch});
  const active=await h.delivery().control(h.session,{action:'activate',revision:prepared.revision,acknowledgement:'exact-reviewed-scope-v1'});
  return {prepared,active};
}
test('scoped owner preparation/activation -> existing queue/outbox -> exact receipt and duplicate no-send',async t=>{
  const h=await harness(t,{scoped:true}),job=await h.prepare();
  const {prepared,active}=await scopedAuthority(h,job);assert.equal(prepared.executorConnected,true);assert.equal(prepared.liveDispatchEnabled,false);assert.equal(active.state,'active');assert.equal(active.liveDispatchEnabled,true);
  assert.equal((await h.delivery().scheduleTenant(h.session)).queued,1);assert.equal(h.state.queue[0].workId,h.work(job));
  assert.equal((await h.delivery().process(h.work(job))).delivery,'verified');assert.equal(h.state.sends,1);
  assert.equal((await h.delivery().process(h.work(job))).state,'completed');assert.equal(h.state.sends,1);
  const contact=await h.store().loadRecord(h.session.tenantId,'contact',job.contactId);assert.equal(contact.value.lastContactAt,h.state.now);
});
test('source/runtime-off fixture and beta-style no executor cannot activate; acknowledgement and finite scope are mandatory',async t=>{
  const h=await harness(t,{scoped:true}),job=await h.prepare();
  const p=await h.delivery().control(h.session,{action:'prepare',revision:null,jobIds:[job.jobId],startsAt:h.state.now,expiresAt:h.state.now+3600000,dailyLimit:1,cumulativeLimit:1});
  await assert.rejects(h.delivery(false).control(h.session,{action:'activate',revision:p.revision,acknowledgement:'exact-reviewed-scope-v1'}),e=>e.code==='COMMUNITY_EXECUTOR_REQUIRED');
  await assert.rejects(h.delivery().control(h.session,{action:'activate',revision:p.revision,acknowledgement:'unreviewed'}),e=>e.code==='COMMUNITY_ACTIVATION_ACK_REQUIRED');
  assert.equal((await h.delivery(false).controlStatus(h.session)).executorConnected,false);assert.equal(h.state.sends,0);
});
test('durable activation fence rejects logout or withdrawn job review during final SQL authority write',async t=>{
  for(const kind of ['logout','job','policy']){
    let armed=false;
    const h=await harness(t,{scoped:true,decorateStore:(store)=>({...store,saveActivation:async(session,revision,value,guard)=>{
      if(armed){if(kind==='logout')await h.db.prepare('DELETE FROM sessions').run();else if(kind==='job')await h.db.prepare("UPDATE community_jobs SET state='rejected' WHERE tenant_id=?").bind(session.tenantId).run();else await store.saveRecord(session.tenantId,'policy','owner',guard.policyRevision,{...(await h.community().controls(session)).policy,paused:true});}
      return store.saveActivation(session,revision,value,guard);
    }})});
    const job=await h.prepare(),p=await h.delivery().control(h.session,{action:'prepare',revision:null,jobIds:[job.jobId],startsAt:h.state.now,expiresAt:h.state.now+3600000,dailyLimit:1,cumulativeLimit:1});armed=true;
    await assert.rejects(h.delivery().control(h.session,{action:'activate',revision:p.revision,acknowledgement:'exact-reviewed-scope-v1'}),e=>e.code==='COMMUNITY_STATE_CHANGED');
    assert.equal((await h.store().loadRecord(h.session.tenantId,'policy','activation')).value.enabled,false);assert.equal(h.state.sends,0);
  }
});
test('scoped authority binds one logical executor and original durable session, expiry/pause cannot start a new POST',async t=>{
  for(const kind of ['executor','session','expiry','pause']){
    const h=await harness(t,{scoped:true}),job=await h.prepare(),{active}=await scopedAuthority(h,job);
    const record=await h.store().loadRecord(h.session.tenantId,'policy','activation');
    if(kind==='executor')await h.store().saveRecord(h.session.tenantId,'policy','activation',record.revision,{...record.value,executorId:'production-other'});
    if(kind==='session')await h.store().saveRecord(h.session.tenantId,'policy','activation',record.revision,{...record.value,sessionBinding:'changed'});
    if(kind==='expiry')h.state.now+=3600001;
    if(kind==='pause')await h.delivery().control(h.session,{action:'pause',revision:active.revision});
    assert.equal((await h.delivery().controlStatus(h.session)).liveDispatchEnabled,false);
    assert.equal((await h.delivery().scheduleTenant(h.session)).queued,0);await h.delivery().process(h.work(job));assert.equal(h.state.sends,0);
  }
});
test('scoped authority honors current consent/support races, uncertain receipt resumes after pause without another POST',async t=>{
  for(const kind of ['restricted','support','mute','lost-response']){
    const h=await harness(t,{scoped:true}),job=await h.prepare();const {active}=await scopedAuthority(h,job);
    if(kind==='restricted')h.state.restricted=true;if(kind==='support')h.state.support=true;
    if(kind==='mute')await h.community().command(h.session,{action:'mute',contactId:job.contactId,muted:true});
    if(kind==='lost-response'){h.state.mode='read-failure';const first=await h.delivery().process(h.work(job));assert.equal(first.delivery,'unconfirmed');assert.equal(h.state.sends,1);await h.delivery().control(h.session,{action:'pause',revision:active.revision});h.state.now+=60001;h.state.readFails=false;assert.equal((await h.delivery().process(h.work(job))).delivery,'verified');assert.equal(h.state.sends,1);}
    else{await h.delivery().process(h.work(job));assert.equal(h.state.sends,0);}
  }
});

test('two scoped replicas race activation and delivery exactly once; other executor identity cannot consume its work',async t=>{
  const h=await harness(t,{scoped:true}),job=await h.prepare();
  const p=await h.delivery().control(h.session,{action:'prepare',revision:null,jobIds:[job.jobId],startsAt:h.state.now,expiresAt:h.state.now+3600000,dailyLimit:1,cumulativeLimit:1});
  const body={action:'activate',revision:p.revision,acknowledgement:'exact-reviewed-scope-v1'};
  const activations=await Promise.allSettled([h.delivery().control(h.session,body),h.delivery().control(h.session,body)]);
  assert.equal(activations.filter(v=>v.status==='fulfilled').length,1);assert.equal(activations.filter(v=>v.status==='rejected').length,1);
  assert.equal((await h.delivery(true,'production-other').process(h.work(job))).state,'disabled');assert.equal(h.state.sends,0);
  await Promise.all([h.delivery().process(h.work(job)),h.delivery().process(h.work(job))]);assert.equal(h.state.sends,1);
});
test('scoped reusable wording binds exact personalization and changed review/body cannot inherit authority',async t=>{
  for(const stage of ['before-activate','after-activate']){
    const h=await harness(t,{scoped:true}),policy=await h.community().status(h.session);
    await h.community().command(h.session,{action:'broadcast',revision:policy.revision,broadcast:{category:'welcome',template:'Welcome {{license_name}}! Reply for setup help.'}});
    const job=await h.prepare();h.state.expectedBodies=[job.body];
    const p=await h.delivery().control(h.session,{action:'prepare',revision:null,jobIds:[job.jobId],startsAt:h.state.now,expiresAt:h.state.now+3600000,dailyLimit:1,cumulativeLimit:1});
    if(stage==='after-activate')await h.delivery().control(h.session,{action:'activate',revision:p.revision,acknowledgement:'exact-reviewed-scope-v1'});
    const changed=await h.store().loadJob(h.session.tenantId,job.jobId);changed.value={...changed.value,body:'Changed unapproved text'};await h.store().transition(changed,'approved');
    if(stage==='before-activate')await assert.rejects(h.delivery().control(h.session,{action:'activate',revision:p.revision,acknowledgement:'exact-reviewed-scope-v1'}),e=>e.code==='COMMUNITY_RECHECK_REQUIRED');
    else await h.delivery().process(h.work(job));assert.equal(h.state.sends,0);
  }
});

import test from 'node:test';
import { readFileSync } from 'node:fs';
import { BETA_CONTEXT_ACCOUNT_ID, BETA_CONTEXT_DISCLOSURE, BETA_CONTEXT_DISCLOSURE_HASH } from './owner-beta-context-consent.mjs';
import assert from 'node:assert/strict';
import { createOwnerBetaContext } from './owner-beta-context.mjs';
import { OWNER_BETA_CANONICAL_ACCOUNT as OWNER } from './owner-beta-scheduler.mjs';
import { createSqliteD1 } from './storage/d1-sqlite-shim.mjs';
import { createD1WalletSessionStore } from './storage/d1-session-store.mjs';
import { readMigrations } from './storage/migration-fixtures.mjs';
import { ACCOUNT_DISCLOSURE as TERMS } from '../src/lib/account-disclosure.mjs';
const START=Date.parse('2026-10-09T13:00:00.000Z'), BETA=BETA_CONTEXT_ACCOUNT_ID, ORG='org_'+'b'.repeat(32);
const HANDLE='s'.repeat(43), TOKEN='local-stub-transient-bearer-only', WALLET='0x'+'1'.repeat(40), SUBJECT='owner-subject';
const OWNER_SCOPE={tenantId:OWNER,subjectId:SUBJECT,walletAddress:WALLET,chainId:1};
async function harness(t){
  const db=createSqliteD1();t.after(()=>db.close());for(const m of readMigrations())if(Number(m.name.slice(0,4))<=27||m.name.startsWith('0029')||m.name.startsWith('0030'))db.exec(m.sql);
  const stamp=new Date(START-1000).toISOString();
  await db.prepare("INSERT INTO accounts(id,unetwork_subject,wallet_address,plan_id,created_at,updated_at) VALUES (?,?,?,'free',?,?)").bind(BETA,SUBJECT,WALLET,stamp,stamp).run();
  await db.prepare("INSERT INTO organizations(id,account_id,name,created_at) VALUES (?,?,'Local owner fixture',?)").bind(ORG,BETA,stamp).run();
  await db.prepare("INSERT INTO organization_members(organization_id,account_id,subject_id,wallet_address,role,created_at) VALUES (?,?,?,?,'owner',?)").bind(ORG,BETA,SUBJECT,WALLET,stamp).run();
  const revision=crypto.randomUUID();
  await db.prepare("INSERT INTO account_acceptance(account_id,subject_id,revision,mutation_id,terms_version,privacy_version,google_version,google_decision,accepted_at,updated_at,action) VALUES (?,?,?,?,?,?,?,'declined',?,?,'accept_terms')").bind(BETA,SUBJECT,revision,crypto.randomUUID(),TERMS.termsVersion,TERMS.privacyVersion,TERMS.googleVersion,stamp,stamp).run();
  await db.prepare("INSERT INTO account_acceptance_events(id,account_id,subject_id,revision,terms_version,privacy_version,google_version,google_decision,accepted_at,recorded_at,action) VALUES (?,?,?,?,?,?,?,'declined',?,?,'accept_terms')").bind(crypto.randomUUID(),BETA,SUBJECT,revision,TERMS.termsVersion,TERMS.privacyVersion,TERMS.googleVersion,stamp,stamp).run();
  const state={now:START,calls:[],rpc:[],hasMore:false,unread:true,foreign:false,token:TOKEN};
  const env={DB:db,NODEHUB_STORAGE_KEY:'ab'.repeat(32),NODEHUB_RELEASE_CHANNEL:'beta',NODE_ENV:'production',BFF_MODE:'live',NODEHUB_DEPLOYMENT:'cloudflare-workers',UNETWORK_ALLOWED_ORIGINS:'https://beta.unetworknodes.io',NODEHUB_BETA_NETWORK_ACCESS:'public',UNETWORK_LIVE_MUTATIONS:'0',UNETWORK_LIVE_MESSAGING:'0',NODEHUB_REVIEWED_MESSAGING:'0',NODEHUB_ACCOUNT_SETTINGS_ENABLED:'0',NODEHUB_PUBLIC_DEMO:'0',BFF_LOCAL_AUTH:'0',BFF_DEMO_SESSION:'0',SUPPORT_ASSIST_SELF_SERVICE:'0',SUPPORT_KNOWLEDGE_TEXT_ONLY:'1',OWNER_BETA_OCR_ENABLED:'0',OWNER_COMMUNITY_GENERATION:'0',OWNER_BETA_CONTEXT_72H_ENABLED:'0',NODEHUB_BETA_SCHEDULER_ENABLED:'1',NODEHUB_COMMUNITY_BACKGROUND:'0',NODEHUB_COMMUNITY_DELIVERY:'0',NODEHUB_COMMUNITY_EXECUTOR_APPROVED:'0',NODEHUB_LICENSE_PASS_ISSUING:'0',NODEHUB_LICENSE_PASS_WRITES_FROZEN:'1',OWNER_BETA_SOURCE_SHA:'a'.repeat(40),OWNER_BETA_MANIFEST_SHA256:'b'.repeat(64)};
  const writer=createD1WalletSessionStore({db,storageKey:env.NODEHUB_STORAGE_KEY,now:()=>state.now});
  writer.sessions.set(HANDLE,{tenantId:BETA,organizationId:ORG,subjectId:SUBJECT,walletAddress:WALLET,chainId:1,origin:env.UNETWORK_ALLOWED_ORIGINS,accessToken:TOKEN,refreshToken:'local-stub-refresh-only',accessExpires:START+86400000,expires:START+86400000,refreshing:null});writer.persist();await writer.flush();
  const cutover=crypto.randomUUID(), settings=crypto.randomUUID();
  env.OWNER_BETA_API={
    async assertSchedulerAuthority(credentials,options){state.rpc.push({method:'authority',credentials,options});assert.deepEqual(Object.keys(credentials).sort(),['accessToken','sessionId']);assert.equal(credentials.accessToken,state.token);return {ok:true,data:{canonicalAccountId:OWNER,cutoverRevision:cutover,lunaSettingsRevision:settings,sourceSha:env.OWNER_BETA_SOURCE_SHA,manifestSha256:env.OWNER_BETA_MANIFEST_SHA256,approvedAt:new Date(START-2000).toISOString()}};},
    async createScheduledNativeRun(credentials,command){state.rpc.push({method:'native',credentials,command});return {ok:true,data:{runId:crypto.randomUUID(),availability:'generated'}};},
  };
  const conversation={id:'conversation-one',licenseId:'license-one',leaseId:'lease-one',unoUserId:SUBJECT,uloUserId:'ulo-one'};
  const fetchImpl=async(input,init)=>{
    const url=new URL(input),path=url.pathname;state.calls.push({path,method:init.method});assert.equal(init.headers.authorization,'Bearer '+state.token);let value;
    if(path==='/auth/v1/user'){const sub='web3:ethereum:'+WALLET;value={id:SUBJECT,identities:[{id:sub,user_id:SUBJECT,provider:'web3',identity_data:{sub}}]};}
    else if(path.endsWith('messaging_conversations_list'))value=state.unread?[{id:'conversation-one',licenseId:'license-one',unreadCount:1,isArchived:false}]:[];
    else if(path.endsWith('messaging_conversation_get'))value={conversation:{...conversation,unoUserId:state.foreign?'foreign-owner':SUBJECT},hasMore:state.hasMore,messages:[{id:'message-one',senderUserId:'ulo-one',sentAt:new Date(START-1000).toISOString(),body:'Local fixture question'}]};
    else if(path.endsWith('messaging_contact_eligibility_get'))value=[{isEligible:true,reason:'OK',activeLeaseId:'lease-one',conversationId:'conversation-one',unoUserId:SUBJECT,uloUserId:'ulo-one',unoOptedIn:true,uloOptedIn:true}];
    else if(path.endsWith('licenses_get_all_ids'))value=[{id:'license-one',alias:null,isBound:true,isLeased:true,attested:null}];
    else if(path.endsWith('licenses_get_licenses'))value=[{id:'license-one',alias:'Local fixture',ownerWalletAddress:WALLET,nodeId:'node-one',leaseUserId:'ulo-one',leaseTo:'2027-01-01T00:00:00.000Z'}];
    else if(path.endsWith('get_lease_id_by_license'))value={leaseCode:'lease-one',startAt:'2026-09-01T00:00:00.000Z',endAt:'2027-01-01T00:00:00.000Z',sharePercentage:45,minUptimePercentage:60};
    else if(path.endsWith('messaging_conversation_get_for_lease'))value=conversation;
    else throw new Error('Unexpected local fixture read');
    return Response.json(value);
  };
  const context=()=>createOwnerBetaContext({env,fetchImpl,now:()=>state.now});
  const enable=()=>context().setSchedule({sessionId:HANDLE,accessToken:TOKEN},OWNER_SCOPE,{enabled:true,expectedRevision:null,mutationId:crypto.randomUUID()});
  return {db,state,env,context,enable};
}
test('private context surface is bounded and opt-in stores handle without token or public handle leakage',async t=>{
  const h=await harness(t);assert.deepEqual(Object.keys(h.context()).sort(),['scheduleStatus','setSchedule','setTesting','snapshot','tick']);
  assert.deepEqual(await h.context().tick(OWNER_SCOPE),{state:'disabled',processed:0});assert.equal(h.state.calls.length,0);
  const enabled=await h.enable();assert.equal(enabled.enabled,true);assert.doesNotMatch(JSON.stringify(enabled),new RegExp(TOKEN+'|'+HANDLE));
  const row=await h.db.prepare('SELECT * FROM owner_beta_schedules').first();assert.equal(row.session_id,HANDLE);assert.doesNotMatch(JSON.stringify(row),/local-stub-transient|refreshToken|storageKey/);
  const status=await h.context().scheduleStatus({sessionId:HANDLE,accessToken:TOKEN},OWNER_SCOPE);assert.equal(status.executionAvailable,true);assert.doesNotMatch(JSON.stringify(status),new RegExp(TOKEN+'|'+HANDLE));
});
test('actual readonly discovery validates ownership/latest inbound and sends only transient credentials to native broker',async t=>{
  const h=await harness(t);await h.enable();assert.equal((await h.context().tick(OWNER_SCOPE)).state,'completed');
  const native=h.state.rpc.filter(call=>call.method==='native');assert.equal(native.length,1);assert.deepEqual(native[0].credentials,{sessionId:HANDLE,accessToken:TOKEN});assert.equal(native[0].command.expectedLatestMessageId,'message-one');
  assert.ok(h.state.calls.some(call=>call.path.endsWith('licenses_get_all_ids')));assert.ok(h.state.calls.every(call=>call.path==='/auth/v1/user'||call.path.startsWith('/rest/v1/rpc/')||call.path.endsWith('licenses_get_licenses')));
  assert.equal((await h.db.prepare('SELECT count(*) n FROM support_runs').first()).n,0);
});
test('fresh encrypted session load observes logout, expiry, replacement bearer and foreign owner before broker dispatch',async t=>{
  for(const kind of ['logout','expiry','ciphertext','owner']){
    const h=await harness(t);await h.enable();h.state.rpc=[];
    if(kind==='logout')await h.db.prepare('DELETE FROM sessions').run();
    if(kind==='expiry')h.state.now+=86400000;
    if(kind==='ciphertext')await h.db.prepare("UPDATE sessions SET encrypted_access_token='corrupt'").run();
    await assert.rejects(h.context().tick(kind==='owner'?{...OWNER_SCOPE,tenantId:'acct_'+'c'.repeat(32)}:OWNER_SCOPE));assert.equal(h.state.rpc.length,0);
  }
});
test('incomplete or foreign conversation pauses truthful coverage and never calls paid broker',async t=>{
  for(const kind of ['partial','foreign']){
    const h=await harness(t);await h.enable();h.state.hasMore=kind==='partial';h.state.foreign=kind==='foreign';
    const result=await h.context().tick(OWNER_SCOPE);assert.equal(result.state,'paused');assert.equal(result.errorCode,kind==='partial'?'OWNER_BETA_CONVERSATION_INCOMPLETE':'UPSTREAM_SUBJECT_MISMATCH');assert.equal(h.state.rpc.filter(call=>call.method==='native').length,0);
  }
});
test('native scheduling remains allowed with Google declined and no paid or provider write transport exists',async t=>{
  const h=await harness(t);h.state.unread=false;await h.enable();assert.equal((await h.context().tick(OWNER_SCOPE)).state,'completed');assert.equal(h.state.rpc.filter(call=>call.method==='native').length,0);
  assert.equal((await h.db.prepare('SELECT google_decision FROM account_acceptance').first()).google_decision,'declined');assert.ok(h.state.calls.every(call=>!call.path.includes('send')&&!call.path.includes('mark_read')&&!call.path.includes('openai')));
});

test('same context observes a genuine encrypted token rotation without retaining a cached bearer',async t=>{
  const h=await harness(t);await h.enable();const context=h.context();
  await context.scheduleStatus({sessionId:HANDLE,accessToken:TOKEN},OWNER_SCOPE);
  const store=createD1WalletSessionStore({db:h.db,storageKey:h.env.NODEHUB_STORAGE_KEY,now:()=>h.state.now});
  const session=await store.loadSession(HANDLE);session.accessToken='local-stub-rotated-transient-bearer';store.persist();await store.flush();h.state.token=session.accessToken;
  await assert.rejects(context.scheduleStatus({sessionId:HANDLE,accessToken:TOKEN},OWNER_SCOPE),{code:'OWNER_BETA_SESSION_REQUIRED'});
  assert.equal((await context.tick(OWNER_SCOPE)).state,'completed');
  const native=h.state.rpc.find(call=>call.method==='native');assert.equal(native.credentials.accessToken,h.state.token);
});
test('scheduler flag and reviewed API RPCs gate status and owner opt-in',async t=>{
  for(const {enabled,missingApi,gateCode} of [
    {enabled:'0',missingApi:false,gateCode:'OWNER_BETA_SCHEDULER_DISABLED'},
    {enabled:'1',missingApi:true,gateCode:'BETA_UNSAFE_CONFIGURATION'},
  ]){
    const h=await harness(t);h.env.NODEHUB_BETA_SCHEDULER_ENABLED=enabled;if(missingApi)delete h.env.OWNER_BETA_API;
    if(missingApi){assert.throws(()=>h.context(),/BETA_UNSAFE_CONFIGURATION/);assert.throws(()=>h.enable(),/BETA_UNSAFE_CONFIGURATION/);assert.equal((await h.db.prepare('SELECT count(*) n FROM owner_beta_schedules').first()).n,0);continue;}
    const result=await h.context().scheduleStatus({sessionId:HANDLE,accessToken:TOKEN},OWNER_SCOPE);
    assert.equal(result.executionAvailable,false);assert.equal(result.executionGateCode,gateCode);
    await assert.rejects(h.enable(),{code:gateCode});
    assert.equal((await h.db.prepare('SELECT count(*) n FROM owner_beta_schedules').first()).n,0);
  }
});
test('audited later Google revocation preserves native Terms history without granting OCR',async t=>{
  const h=await harness(t);const old=await h.db.prepare('SELECT * FROM account_acceptance').first();const revision=crypto.randomUUID(),at=new Date(START-500).toISOString();
  await h.db.prepare("UPDATE account_acceptance SET revision=?,action='revoke_google',google_decision='revoked',updated_at=?").bind(revision,at).run();
  await h.db.prepare("INSERT INTO account_acceptance_events(id,account_id,subject_id,revision,terms_version,privacy_version,google_version,google_decision,accepted_at,recorded_at,action) VALUES (?,?,?,?,?,?,?,'revoked',?,?,'revoke_google')").bind(crypto.randomUUID(),BETA,SUBJECT,revision,TERMS.termsVersion,TERMS.privacyVersion,TERMS.googleVersion,old.accepted_at,at).run();
  h.state.unread=false;await h.enable();assert.equal((await h.context().tick(OWNER_SCOPE)).state,'completed');assert.equal((await h.db.prepare('SELECT google_decision FROM account_acceptance').first()).google_decision,'revoked');
});
test('structured RPC rejection preserves safe native gate code without result fabrication',async t=>{
  const h=await harness(t);await h.enable();
  h.env.OWNER_BETA_API.createScheduledNativeRun=async()=>({ok:false,error:{code:'OWNER_BETA_CUTOVER_CHANGED',status:409}});
  const result=await h.context().tick(OWNER_SCOPE);assert.equal(result.state,'paused');assert.equal(result.errorCode,'OWNER_BETA_CUTOVER_CHANGED');
  assert.equal((await h.db.prepare('SELECT results FROM owner_beta_schedule_slots').first()).results,'[]');
});
test('broker scheduledTime is preserved across due-hour boundary and stale events are rejected',async t=>{
  const h=await harness(t);h.state.unread=false;await h.enable();
  h.state.now=START+61*60000;
  const result=await h.context().tick(OWNER_SCOPE,{scheduledTime:START+59*60000});assert.equal(result.state,'completed');
  await assert.rejects(h.context().tick(OWNER_SCOPE,{scheduledTime:START}),{code:'OWNER_BETA_TICK_INVALID'});
});
test('missing or outdated Terms permits genuine schedule status and opt-out metadata only',async t=>{
  for(const kind of ['missing','outdated']){
    const h=await harness(t);const enabled=await h.enable();h.state.rpc=[];
    if(kind==='missing')await h.db.prepare('DELETE FROM account_acceptance').run();else await h.db.prepare("UPDATE account_acceptance SET terms_version='old'").run();
    const status=await h.context().scheduleStatus({sessionId:HANDLE,accessToken:TOKEN},OWNER_SCOPE);
    assert.equal(status.enabled,true);assert.equal(status.executionAvailable,false);assert.equal(status.executionGateCode,'OWNER_BETA_TERMS_REQUIRED');
    const disabled=await h.context().setSchedule({sessionId:HANDLE,accessToken:TOKEN},OWNER_SCOPE,{enabled:false,expectedRevision:enabled.revision,mutationId:crypto.randomUUID()});
    assert.equal(disabled.enabled,false);assert.equal(disabled.executionAvailable,false);assert.equal(disabled.executionGateCode,'OWNER_BETA_TERMS_REQUIRED');
    assert.equal((await h.db.prepare('SELECT enabled FROM owner_beta_schedules').first()).enabled,0);assert.equal(h.state.rpc.length,0);
    await assert.rejects(h.context().setSchedule({sessionId:HANDLE,accessToken:TOKEN},OWNER_SCOPE,{enabled:true,expectedRevision:disabled.revision,mutationId:crypto.randomUUID()}),{code:'OWNER_BETA_ACCEPTANCE_REQUIRED'});
    await assert.rejects(h.context().snapshot({sessionId:HANDLE,accessToken:TOKEN},OWNER_SCOPE),{code:'OWNER_BETA_ACCEPTANCE_REQUIRED'});
    assert.equal((await h.db.prepare('SELECT count(*) n FROM support_runs').first()).n,0);
  }
});
test('identity-only opt-out still rejects logged-out or foreign provider identity',async t=>{
  const h=await harness(t);const enabled=await h.enable();await h.db.prepare('DELETE FROM account_acceptance').run();await h.db.prepare('DELETE FROM sessions').run();
  await assert.rejects(h.context().setSchedule({sessionId:HANDLE,accessToken:TOKEN},OWNER_SCOPE,{enabled:false,expectedRevision:enabled.revision,mutationId:crypto.randomUUID()}),{code:'OWNER_BETA_SESSION_REQUIRED'});
  assert.equal((await h.db.prepare('SELECT enabled FROM owner_beta_schedules').first()).enabled,1);
});


test('manual testing toggle authenticates fixed owner and genuine beta proof, stores only control metadata',async t=>{
  const h=await harness(t),credentials={sessionId:HANDLE,accessToken:TOKEN};
  const command={paused:false,expectedRevision:null,mutationId:crypto.randomUUID()};
  await assert.rejects(h.context().setTesting(credentials,{...OWNER_SCOPE,tenantId:'acct_'+'c'.repeat(32)},command),{code:'OWNER_BETA_OWNER_REQUIRED'});
  const enabled=await h.context().setTesting(credentials,OWNER_SCOPE,command);
  assert.equal(enabled.paused,false);assert.equal(Date.parse(enabled.expiresAt),START+3600000);
  assert.doesNotMatch(JSON.stringify(await h.db.prepare('SELECT * FROM owner_beta_testing').first()),/local-stub|refresh|session_id|access_token/);
  assert.equal((await h.db.prepare('SELECT count(*) n FROM owner_beta_schedules').first()).n,0);
  assert.equal((await h.db.prepare('SELECT count(*) n FROM support_runs').first()).n,0);
  assert.equal(h.state.rpc.length,0);
  await h.db.prepare('DELETE FROM sessions').run();
  await assert.rejects(h.context().setTesting(credentials,OWNER_SCOPE,{paused:true,expectedRevision:enabled.revision,mutationId:crypto.randomUUID()}),{code:'OWNER_BETA_SESSION_REQUIRED'});
});


test('tagged separate consent requires flag, authenticates owner, and never starts existing testing',async t=>{
 const h=await harness(t),credentials={sessionId:HANDLE,accessToken:TOKEN};
 const body={action:'context_consent',decision:'accept',expectedRevision:null,mutationId:crypto.randomUUID(),disclosureVersion:BETA_CONTEXT_DISCLOSURE.version,disclosureHash:BETA_CONTEXT_DISCLOSURE_HASH};
 await assert.rejects(h.context().setTesting(credentials,OWNER_SCOPE,body),{code:'OWNER_BETA_CONTEXT_NOT_ACTIVATED'});
 h.db.exec(readFileSync(new URL('../owner-beta-migrations/beta/0034_owner_beta_context_consent.sql',import.meta.url),'utf8'));h.env.OWNER_BETA_CONTEXT_72H_ENABLED='1';
 const accepted=await h.context().setTesting(credentials,OWNER_SCOPE,body);assert.equal(accepted.accepted,true);
 assert.equal(await h.db.prepare('SELECT * FROM owner_beta_testing').first(),null);
 await assert.rejects(h.context().setTesting(credentials,OWNER_SCOPE,{...body,decision:'send'}),{code:'OWNER_BETA_CONTEXT_CONSENT_INVALID'});
 const revoked=await h.context().setTesting(credentials,OWNER_SCOPE,{...body,decision:'revoke',expectedRevision:accepted.revision,mutationId:crypto.randomUUID()});assert.equal(revoked.accepted,false);
 assert.equal((await h.db.prepare('SELECT count(*) n FROM owner_beta_context_consent_events').first()).n,2);assert.equal(await h.db.prepare('SELECT * FROM owner_beta_testing').first(),null);
});

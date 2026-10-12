import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { readMigrationSql } from './storage/migration-fixtures.mjs';
import { createD1SupportAISettingsStore } from './storage/d1-support-ai-settings.mjs';
import { createD1WalletSessionStore } from './storage/d1-session-store.mjs';
import { ACCOUNT_DISCLOSURE } from './owner-manual-account-disclosure.mjs';
import { BETA_CONTEXT_ACCOUNT_ID, BETA_CONTEXT_DISCLOSURE, BETA_CONTEXT_DISCLOSURE_HASH, changeOwnerBetaContextConsent } from './owner-beta-context-consent.mjs';
import { changeOwnerBetaTesting } from './owner-beta-testing.mjs';
import { LUNA_TERMS } from './support-ai-settings.mjs';
import { OWNER_BETA_ACCOUNT_ID } from './owner-manual-canonical-store.mjs';

test('production wrapper delegates default handlers and keeps ten private RPC methods; workerd denies every other capability', {timeout:60000}, async t => {
  const file=new URL('./owner-manual-production-worker.mjs',import.meta.url);
  const source=readFileSync(file,'utf8'),ast=ts.createSourceFile('wrapper.mjs',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
  const declaration=ast.statements.find(n=>ts.isClassDeclaration(n)&&n.name?.text==='OwnerManualDraftApi');
  assert.deepEqual(declaration.members.map(n=>n.name?.getText(ast)),['status','setTesting','create','get','feedback','copied','scheduleStatus','setSchedule','assertSchedulerAuthority','createScheduledNativeRun']);
  assert.match(source,/export default createOwnerBetaProductionWorker\(\{ productionWorker \}\);/);
  const baselineImport=ast.statements.find(n=>ts.isImportDeclaration(n)&&n.moduleSpecifier.text==='./cloudflare-worker.mjs');
  assert.equal(baselineImport.importClause.name.text,'productionWorker');
  const root=fileURLToPath(new URL('../',import.meta.url));
  const result=await build({stdin:{resolveDir:root,contents:`import original from './server/cloudflare-worker.mjs';
    import wrapped from './server/owner-manual-production-worker.mjs';
    export {OwnerManualDraftApi} from './server/owner-manual-production-worker.mjs';
    if(wrapped===original||typeof wrapped.fetch!=='function'||typeof wrapped.scheduled!=='function'||typeof wrapped.queue!=='function')throw Error('Default handler surface changed');
    export default wrapped;`},bundle:true,write:false,format:'esm',platform:'node',external:['node:*','cloudflare:workers']});
  const mf=new Miniflare(convertV4MiniflareOptions({workers:[
    {name:'gateway',modules:true,compatibilityDate:'2026-09-14',compatibilityFlags:['nodejs_compat'],serviceBindings:{RPC:{name:'production',entrypoint:'OwnerManualDraftApi'},HTTP:'production'},script:`export default {async fetch(request,env){
      if(new URL(request.url).pathname==='/http')return env.HTTP.fetch(new Request('https://manage.unetworknodes.io/health'));
      const credentials={sessionId:'a'.repeat(43),accessToken:'synthetic-bearer'},safe=[];for(const method of ['setTesting','status','create','get','feedback','copied'])safe.push(await env.RPC[method](credentials,'invalid'));
      safe.push(await env.RPC.scheduleStatus(credentials));safe.push(await env.RPC.setSchedule(credentials,'invalid'));
      const denied=[];for(const method of ['env','ctx','constructor','query','resolveOwner','runtime','settings','snapshot','send','verifiedSent','fetch','tick']){
        try{await env.RPC[method]();denied.push([method,false]);}catch{denied.push([method,true]);}
      }return Response.json({safe,denied});
    }};`},
    {name:'production',outboundService:()=>{throw Error('External requests denied');},script:result.outputFiles[0].text,modules:true,compatibilityDate:'2026-09-14',compatibilityFlags:['nodejs_compat']}
  ].map(worker=>({...worker,outboundService:worker.outboundService??(()=>{throw Error('External requests denied');})})),outboundService:()=>{throw Error('External requests denied');}}));
  t.after(()=>mf.dispose());
  const data=await(await mf.dispatchFetch('https://local.test/check')).json();
  assert.equal(data.safe.length,8); assert.ok(data.denied.every(([,value])=>value),JSON.stringify(data.denied));
  for(const reply of data.safe)assert.deepEqual(reply,{ok:false,error:{code:'OWNER_MANUAL_NOT_CONNECTED',status:503}});
  assert.doesNotMatch(JSON.stringify(data),/synthetic-bearer|storageKey|accessToken|stack|cause/);
  const http=await mf.dispatchFetch('https://local.test/http');
  assert.notEqual(http.status,200,'Unconfigured default production still rejects invalid runtime');
});

// SQLite, rather than semicolon splitting, resolves complete migration statements.
async function migrate(db, sql) {
  const scratch=new DatabaseSync(':memory:'); let start=0;
  try {
    for(let n=0;n<sql.length;n++) {
      if(sql[n]!==';')continue;
      const candidate=sql.slice(start,n+1);
      try{scratch.prepare(candidate);}catch{continue;}
      scratch.exec(candidate); await db.prepare(candidate).run(); start=n+1;
    }
    assert.equal(sql.slice(start).replace(/--[^\n]*/g,'').trim(),'');
  }finally{scratch.close();}
}

test('flag1 production wrapper requires separate72 receipt over unchanged canonicalv1 using two real local D1 bindings and private snapshot RPC; status never invokes inference and logout revokes it', {timeout:60000}, async t => {
  const key='ab'.repeat(32),betaKey='cd'.repeat(32),subject='synthetic-owner',wallet='0x'+'12'.repeat(20),beta=BETA_CONTEXT_ACCOUNT_ID,handle='s'.repeat(43);
  const token='synthetic-private-bearer',now=Date.now(),stamp=new Date(now-1000).toISOString(),org='org_'+'33'.repeat(16),calls=[];
  const built=await build({entryPoints:[fileURLToPath(new URL('./owner-manual-production-worker.mjs',import.meta.url))],bundle:true,write:false,format:'esm',platform:'node',external:['node:*','cloudflare:workers']});
  const modelPackets=[];
  const conversation=()=>({id:'local-conversation',licenseId:'local-license',leaseId:'local-lease',unoUserId:subject,uloUserId:'local-customer',unoBlockedAt:null,uloBlockedAt:null,createdAt:stamp,updatedAt:stamp});
  const syntheticIdentity=async request=>{
    const url=new URL(request.url),route=url.pathname.split('/').at(-1);
    if(url.hostname==='api.openai.com'){
      assert.equal(request.method,'POST');assert.equal(request.headers.get('authorization'),'Bearer sk-synthetic-local-only');
      const body=await request.json();
      if(route==='input_tokens')return Response.json({input_tokens:16000});
      assert.equal(body.store,false);assert.equal(body.model,'gpt-6-luna');
      assert.equal(route,'responses');const packet=JSON.parse(body.input);modelPackets.push(packet);
      const policy=packet.policies.find(p=>p.policyId.startsWith('tenant-beta-'));assert.ok(policy);
      const draft=policy.content;
      return Response.json({status:'completed',usage:{input_tokens:16000,output_tokens:100},output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({replyNeeded:true,intent:'general',issueSummary:'Local connection question',customerDraft:draft,escalationRecommended:false,escalationReason:null,missingFacts:[],usedPolicyIds:[policy.policyId],claimSupport:[{claim:draft,sourceIds:[policy.policyId]}],toneCheck:{enthusiastic:true,sympathetic:true,naturalSpokenEnglish:true,personableCare:true,revised:false}})}]}]});
    }
    assert.equal(url.hostname,'api.unityedge.io');
    if(route!=='user'){
      assert.equal(request.method,'POST');assert.equal(request.headers.get('authorization'),'Bearer '+token);calls.push(route);
      switch(route){
       case 'licenses_get_all_ids':return Response.json([{id:'local-license',alias:'Local node',isBound:true,isLeased:true,attested:null}]);
       case 'licenses_get_licenses':return Response.json([{id:'local-license',alias:'Local node',ownerWalletAddress:wallet,isLeased:true,leaseUserId:'local-customer',flagged:false,isOnline:true,uptime:0.98}]);
       case 'get_lease_id_by_license':return Response.json({leaseCode:'local-lease',startAt:'2026-09-01T00:00:00Z',endAt:'2027-09-01T00:00:00Z',sharePercentage:37,minUptimePercentage:60});
       case 'messaging_conversation_get_for_lease':return Response.json(conversation());
       case 'messaging_contact_eligibility_get':return Response.json([{activeLeaseId:'local-lease',conversationId:'local-conversation',isEligible:true,reason:'OK',unoUserId:subject,uloUserId:'local-customer',unoOptedIn:true,uloOptedIn:true}]);
       case 'messaging_conversation_get':return Response.json({conversation:conversation(),userRole:'uno',myOptIn:true,theirOptIn:true,isArchived:false,hasMore:false,messages:[{id:'old-context',conversationId:'local-conversation',senderUserId:'local-customer',body:'OLDER73 must be excluded',sentAt:new Date(now-73*3600000).toISOString(),readAt:null},{id:'recent-context',conversationId:'local-conversation',senderUserId:'local-customer',body:'RECENT60 connection context',sentAt:new Date(now-60*3600000).toISOString(),readAt:null},{id:'local-question',conversationId:'local-conversation',senderUserId:'local-customer',body:'How can I check my connection?',sentAt:new Date(now-1000).toISOString(),readAt:null}]});
       case 'statistics_license_daily':case 'rewards_get_withdrawals':return Response.json([]);
       case 'kyc_get_status':return Response.json({status:'unknown',isVerified:false});
       default:assert.fail('Unexpected synthetic route '+route);
      }
    }

    assert.equal(request.url,'https://api.unityedge.io/auth/v1/user');assert.equal(request.method,'GET');assert.equal(request.headers.get('authorization'),'Bearer '+token);calls.push(request.url);
    const sub='web3:ethereum:'+wallet;return Response.json({id:subject,identities:[{id:sub,user_id:subject,provider:'web3',identity_data:{sub}}]});
  };
  const contextBuild=await build({stdin:{resolveDir:fileURLToPath(new URL('../',import.meta.url)),contents:`
    import {WorkerEntrypoint} from 'cloudflare:workers';
    import {finalizeOwnerBetaContext} from './server/owner-beta-context-consent.mjs';
    export class Context extends WorkerEntrypoint {
      snapshot(credentials,owner){if(credentials.sessionId!=='${handle}'||credentials.accessToken!=='${token}'||owner.tenantId!=='${OWNER_BETA_ACCOUNT_ID}'||owner.subjectId!=='${subject}')throw Error('Incorrect context wiring');return {ok:true,data:{snapshotId:'synthetic-beta-snapshot',sharedRevisionId:'synthetic-shared',tenantRevisionId:'synthetic-beta-revision',policies:[{policyId:'tenant-local',category:'general',content:'Check your connection and restart the app.',sourceId:'synthetic-reviewed-source',evidenceSourceIds:[],version:'synthetic-beta-revision',authority:'Account owner reviewed tenant knowledge'}],guideRefs:[]}};}
      async setTesting(credentials,owner,body){if(body.action!=='context_finalize'||credentials.sessionId!=='${handle}'||owner.tenantId!=='${OWNER_BETA_ACCOUNT_ID}')throw Error('Denied test callback');const session=await this.env.DB.prepare('SELECT updated_at FROM sessions WHERE id=?').bind(credentials.sessionId).first(),acceptance=await this.env.DB.prepare('SELECT revision FROM account_acceptance WHERE account_id=?').bind('${beta}').first();return {ok:true,data:await finalizeOwnerBetaContext(this.env.DB,{...owner,betaAccountId:'${beta}',sessionId:credentials.sessionId,sessionUpdatedAt:session.updated_at,acceptanceRevision:acceptance.revision},body)};}
    }
    export default {fetch(){return new Response(null,{status:403});}};`},bundle:true,write:false,format:'esm',platform:'node',external:['node:*','cloudflare:workers']});
  const mf=new Miniflare(convertV4MiniflareOptions({workers:[
    {name:'gateway',modules:true,compatibilityDate:'2026-09-14',serviceBindings:{API:{name:'production',entrypoint:'OwnerManualDraftApi'}},script:`export default {fetch(request,env){const credentials={sessionId:'${handle}',accessToken:'${token}'};return(new URL(request.url).pathname==='/create'?env.API.create(credentials,{licenseId:'local-license',conversationId:'local-conversation',expectedLatestMessageId:'local-question',idempotencyKey:'synthetic-first'}):env.API.status(credentials)).then(Response.json);}};`},
    {name:'production',outboundService:syntheticIdentity,modules:true,script:built.outputFiles[0].text,compatibilityDate:'2026-09-14',compatibilityFlags:['nodejs_compat'],d1Databases:{DB:'synthetic-canonical',BETA_PROOF_DB:'synthetic-beta'},serviceBindings:{OWNER_MANUAL_BETA_CONTEXT:{name:'context',entrypoint:'Context'}},bindings:{OWNER_BETA_CONTEXT_72H_ENABLED:'1',NODEHUB_STORAGE_KEY:key,OWNER_MANUAL_BETA_ENABLED:'1',NODE_ENV:'production',NODEHUB_DEPLOYMENT:'cloudflare-workers',BFF_MODE:'live',UNETWORK_ALLOWED_ORIGINS:'https://manage.unetworknodes.io'}},
    {name:'context',modules:true,compatibilityDate:'2026-09-14',compatibilityFlags:['nodejs_compat'],d1Databases:{DB:'synthetic-beta'},script:contextBuild.outputFiles[0].text,outboundService:syntheticIdentity}
  ].map(worker=>({...worker,outboundService:worker.outboundService??(()=>{throw Error('External requests denied');})})),outboundService:syntheticIdentity}));
  t.after(()=>mf.dispose());
  const canonical=await mf.getD1Database('DB','production'),proof=await mf.getD1Database('BETA_PROOF_DB','production');
  const sql=readMigrationSql(),extra=readFileSync(new URL('./test-fixtures/owner-manual-beta-proof.sql',import.meta.url),'utf8');
  await migrate(canonical,sql);await migrate(proof,sql+'\n'+extra+'\n'+readFileSync(new URL('./test-fixtures/owner-beta-testing.sql',import.meta.url),'utf8'));
  for(const [db,id] of [[canonical,OWNER_BETA_ACCOUNT_ID],[proof,beta]]) {
    await db.prepare("INSERT INTO accounts(id,unetwork_subject,wallet_address,plan_id,created_at,updated_at) VALUES(?,?,?,'pilot',?,?)").bind(id,subject,wallet,stamp,stamp).run();
  }
  await canonical.prepare('INSERT INTO organizations(id,account_id,name,created_at) VALUES(?,?,?,?)').bind(org,OWNER_BETA_ACCOUNT_ID,'Synthetic owner',stamp).run();
  await canonical.prepare("INSERT INTO organization_members(organization_id,account_id,subject_id,wallet_address,role,created_at) VALUES(?,?,?,?,'owner',?)").bind(org,OWNER_BETA_ACCOUNT_ID,subject,wallet,stamp).run();
  await proof.prepare('INSERT INTO organizations(id,account_id,name,created_at) VALUES(?,?,?,?)').bind(org,beta,'Synthetic owner',stamp).run();
  await proof.prepare("INSERT INTO organization_members(organization_id,account_id,subject_id,wallet_address,role,created_at) VALUES(?,?,?,?,'owner',?)").bind(org,beta,subject,wallet,stamp).run();
  const sessions=createD1WalletSessionStore({db:proof,storageKey:betaKey,now:()=>now});
  sessions.sessions.set(handle,{tenantId:beta,organizationId:org,subjectId:subject,walletAddress:wallet,chainId:1,origin:'https://beta.unetworknodes.io',accessToken:token,refreshToken:'synthetic-refresh',accessExpires:now+3600000,expires:now+7200000});
  sessions.persist();await sessions.flush();
  const revision=randomUUID(),values=[beta,subject,revision,ACCOUNT_DISCLOSURE.termsVersion,ACCOUNT_DISCLOSURE.privacyVersion,ACCOUNT_DISCLOSURE.googleVersion,'declined',stamp,stamp,'accept_terms'];
  await proof.prepare('INSERT INTO account_acceptance(account_id,subject_id,revision,terms_version,privacy_version,google_version,google_decision,accepted_at,updated_at,action,mutation_id) VALUES(?,?,?,?,?,?,?,?,?,?,?)').bind(...values,randomUUID()).run();
  await proof.prepare('INSERT INTO account_acceptance_events(account_id,subject_id,revision,terms_version,privacy_version,google_version,google_decision,accepted_at,recorded_at,action,id) VALUES(?,?,?,?,?,?,?,?,?,?,?)').bind(...values,randomUUID()).run();
  await createD1SupportAISettingsStore({db:canonical,storageKey:key}).save(OWNER_BETA_ACCOUNT_ID,subject,null,{revision:randomUUID(),updatedAt:stamp,enabled:true,apiKey:'sk-synthetic-local-only',termsVersion:LUNA_TERMS.version,accessVerifiedAt:stamp,consentAcceptedAt:stamp});
  await migrate(proof,readFileSync(new URL('./test-fixtures/context72-beta.sql',import.meta.url),'utf8'));
  const missing=await(await mf.dispatchFetch('https://local.test/status')).json();
  assert.equal(missing.ok,true,JSON.stringify(missing)); assert.equal(missing.data.enabled,false); assert.equal(missing.data.contextConsent.accepted,false);
  const sessionRow=await proof.prepare('SELECT updated_at FROM sessions WHERE id=?').bind(handle).first();
  const contextProof={betaAccountId:beta,tenantId:OWNER_BETA_ACCOUNT_ID,subjectId:subject,walletAddress:wallet,sessionId:handle,sessionUpdatedAt:sessionRow.updated_at,acceptanceRevision:revision};
  await changeOwnerBetaTesting(proof,contextProof,{paused:false,expectedRevision:null,mutationId:randomUUID()},()=>now);
  const missingCreate=await(await mf.dispatchFetch('https://local.test/create')).json();assert.equal(missingCreate.ok,false);assert.equal(missingCreate.error.code,'OWNER_BETA_CONTEXT_CONSENT_REQUIRED');assert.equal(modelPackets.length,0);assert.equal((await canonical.prepare('SELECT COUNT(*) AS n FROM support_runs').first()).n,0);
  const accepted=await changeOwnerBetaContextConsent(proof,contextProof,{action:'context_consent',decision:'accept',expectedRevision:null,mutationId:randomUUID(),disclosureVersion:BETA_CONTEXT_DISCLOSURE.version,disclosureHash:BETA_CONTEXT_DISCLOSURE_HASH},()=>now).catch(async error=>{console.error('synthetic consent persisted rows',await proof.prepare('SELECT COUNT(*) AS n FROM owner_beta_context_consent').first(),await proof.prepare('SELECT COUNT(*) AS n FROM owner_beta_context_consent_events').first());throw error;});
  const reply=await(await mf.dispatchFetch('https://local.test/status')).json();
  assert.equal(reply.ok,true,JSON.stringify(reply));assert.equal(reply.data.enabled,true);assert.equal(reply.data.keyConfigured,true);assert.equal(reply.data.schedulerConnected,false);assert.equal(reply.data.usedRuns,0);assert.equal(reply.data.testing.paused,false);assert.equal(reply.data.privateBetaKnowledgeRevision,'synthetic-beta-revision');
  const run=await(await mf.dispatchFetch('https://local.test/create')).json();assert.equal(run.ok,true,JSON.stringify(run));assert.equal(run.data.availability,'generated',JSON.stringify(run));assert.equal(run.data.historyWindow.hours,72);assert.equal(modelPackets.length,2);assert.ok(modelPackets.every(p=>p.transcript.some(m=>m.body.includes('RECENT60'))&&!p.transcript.some(m=>m.body.includes('OLDER73'))));assert.equal((await canonical.prepare('SELECT COUNT(*) AS n FROM support_runs').first()).n,1);
  assert.equal(reply.data.contextConsent.accepted,true); assert.equal(reply.data.contextConsent.disclosure.contextHours,72);
  await changeOwnerBetaContextConsent(proof,contextProof,{action:'context_consent',decision:'revoke',expectedRevision:accepted.revision,mutationId:randomUUID(),disclosureVersion:BETA_CONTEXT_DISCLOSURE.version,disclosureHash:BETA_CONTEXT_DISCLOSURE_HASH},()=>now);
  const revoked=await(await mf.dispatchFetch('https://local.test/status')).json(); assert.equal(revoked.ok,true); assert.equal(revoked.data.enabled,false); assert.equal(revoked.data.contextConsent.accepted,false);
  const revokedCreate=await(await mf.dispatchFetch('https://local.test/create')).json();assert.equal(revokedCreate.ok,false);assert.equal(revokedCreate.error.code,'OWNER_BETA_CONTEXT_CONSENT_REQUIRED');assert.equal(modelPackets.length,2);
  assert.ok(calls.length>0);assert.doesNotMatch(JSON.stringify(reply),/sk-synthetic|synthetic-private-bearer|storageKey|accessToken|stack|cause/);
  assert.equal((await canonical.prepare('SELECT COUNT(*) AS n FROM support_runs').first()).n,1);
  await proof.prepare('DELETE FROM sessions').run();
  assert.deepEqual(await(await mf.dispatchFetch('https://local.test/status')).json(),{ok:false,error:{code:'OWNER_BETA_SESSION_REQUIRED',status:401}});
});

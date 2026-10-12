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
import { LUNA_TERMS } from './support-ai-settings.mjs';
import { OWNER_BETA_ACCOUNT_ID } from './owner-manual-canonical-store.mjs';
import { BETA_CONTEXT_ACCOUNT_ID } from './owner-beta-context-consent.mjs';

test('production wrapper retains the exact default handler and ten private RPC methods; workerd denies every other capability', {timeout:60000}, async t => {
  const file=new URL('./owner-manual-production-worker.mjs',import.meta.url);
  const source=readFileSync(file,'utf8'),ast=ts.createSourceFile('wrapper.mjs',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
  const declaration=ast.statements.find(n=>ts.isClassDeclaration(n)&&n.name?.text==='OwnerManualDraftApi');
  assert.deepEqual(declaration.members.map(n=>n.name?.getText(ast)),['status','setTesting','create','get','feedback','copied','scheduleStatus','setSchedule','assertSchedulerAuthority','createScheduledNativeRun']);
  assert.match(source,/export default productionWorker;/);
  const baselineImport=ast.statements.find(n=>ts.isImportDeclaration(n)&&n.moduleSpecifier.text==='./cloudflare-worker.mjs');
  assert.equal(baselineImport.importClause.name.text,'productionWorker');
  const root=fileURLToPath(new URL('../',import.meta.url));
  const result=await build({stdin:{resolveDir:root,contents:`import original from './server/cloudflare-worker.mjs';
    import wrapped from './server/owner-manual-production-worker.mjs';
    export {OwnerManualDraftApi,OwnerCommunityApi} from './server/owner-manual-production-worker.mjs';
    if(wrapped!==original)throw Error('Default handler identity changed');
    export default wrapped;`},bundle:true,write:false,format:'esm',platform:'node',external:['node:*','cloudflare:workers']});
  const mf=new Miniflare(convertV4MiniflareOptions({workers:[
    {name:'gateway',modules:true,compatibilityDate:'2026-09-14',compatibilityFlags:['nodejs_compat'],serviceBindings:{RPC:{name:'production',entrypoint:'OwnerManualDraftApi'},COMMUNITY:{name:'production',entrypoint:'OwnerCommunityApi'},HTTP:'production'},script:`export default {async fetch(request,env){
      if(new URL(request.url).pathname==='/http')return env.HTTP.fetch(new Request('https://manage.unetworknodes.io/health'));
      const credentials={sessionId:'a'.repeat(43),accessToken:'synthetic-bearer'};
      const safe=[];for(const method of ['status','create','get','feedback','copied','scheduleStatus'])safe.push(await env.RPC[method](credentials,'invalid'));
      safe.push(await env.RPC.setTesting(credentials,{paused:true,expectedRevision:null,mutationId:'11111111-1111-4111-8111-111111111111'}));
      safe.push(await env.RPC.setSchedule(credentials,{enabled:false,expectedRevision:null,mutationId:'22222222-2222-4222-8222-222222222222'}));
      safe.push(await env.RPC.assertSchedulerAuthority(credentials,{releaseSha:'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',manifestSha256:'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'}));
      safe.push(await env.RPC.createScheduledNativeRun(credentials,{}));
      const community=await env.COMMUNITY.generate(credentials,{});
      const denied=[];for(const method of ['env','ctx','constructor','query','resolveOwner','runtime','settings','snapshot','send','verifiedSent','fetch','tick']){
        try{await env.RPC[method]();denied.push([method,false]);}catch{denied.push([method,true]);}
      }return Response.json({safe,community,denied});
    }};`},
    {name:'production',outboundService:()=>{throw Error('External requests denied');},script:result.outputFiles[0].text,modules:true,compatibilityDate:'2026-09-14',compatibilityFlags:['nodejs_compat']}
  ].map(worker=>({...worker,outboundService:worker.outboundService??(()=>{throw Error('External requests denied');})})),outboundService:()=>{throw Error('External requests denied');}}));
  t.after(()=>mf.dispose());
  const data=await(await mf.dispatchFetch('https://local.test/check')).json();
  assert.equal(data.safe.length,10); assert.equal(data.community.ok,false); assert.equal(data.community.error.code,'COMMUNITY_GENERATION_NOT_ACTIVATED'); assert.ok(data.denied.every(([,value])=>value),JSON.stringify(data.denied));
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

test('enabled production wrapper uses two real local D1 bindings and private snapshot RPC; status never invokes inference and logout revokes it', {timeout:60000}, async t => {
  const key='ab'.repeat(32),betaKey='cd'.repeat(32),subject='synthetic-owner',wallet='0x'+'12'.repeat(20),beta=BETA_CONTEXT_ACCOUNT_ID,handle='s'.repeat(43);
  const token='synthetic-private-bearer',now=Date.now(),stamp=new Date(now-1000).toISOString(),org='org_'+'33'.repeat(16),calls=[];
  const built=await build({entryPoints:[fileURLToPath(new URL('./owner-manual-production-worker.mjs',import.meta.url))],bundle:true,write:false,format:'esm',platform:'node',external:['node:*','cloudflare:workers']});
  const syntheticIdentity=request=>{
    assert.equal(request.url,'https://api.unityedge.io/auth/v1/user');assert.equal(request.method,'GET');assert.equal(request.headers.get('authorization'),'Bearer '+token);calls.push(request.url);
    const sub='web3:ethereum:'+wallet;return Response.json({id:subject,identities:[{id:sub,user_id:subject,provider:'web3',identity_data:{sub}}]});
  };
  const mf=new Miniflare(convertV4MiniflareOptions({workers:[
    {name:'gateway',modules:true,compatibilityDate:'2026-09-14',serviceBindings:{API:{name:'production',entrypoint:'OwnerManualDraftApi'}},script:`export default {fetch(_request,env){return env.API.status({sessionId:'${handle}',accessToken:'${token}'}).then(Response.json);}};`},
    {name:'production',outboundService:syntheticIdentity,modules:true,script:built.outputFiles[0].text,compatibilityDate:'2026-09-14',compatibilityFlags:['nodejs_compat'],d1Databases:{DB:'synthetic-canonical',BETA_PROOF_DB:'synthetic-beta'},serviceBindings:{OWNER_MANUAL_BETA_CONTEXT:{name:'context',entrypoint:'Context'}},bindings:{NODEHUB_STORAGE_KEY:key,OWNER_MANUAL_BETA_ENABLED:'1',NODE_ENV:'production',NODEHUB_DEPLOYMENT:'cloudflare-workers',BFF_MODE:'live',UNETWORK_ALLOWED_ORIGINS:'https://manage.unetworknodes.io'}},
    {name:'context',modules:true,compatibilityDate:'2026-09-14',script:`import {WorkerEntrypoint} from 'cloudflare:workers';export class Context extends WorkerEntrypoint {snapshot(credentials,owner){if(credentials.sessionId!=='${handle}'||credentials.accessToken!=='${token}'||owner.tenantId!=='${OWNER_BETA_ACCOUNT_ID}'||owner.subjectId!=='${subject}')throw Error('Incorrect context wiring');return {ok:true,data:{snapshotId:'synthetic-beta-snapshot',sharedRevisionId:'synthetic-shared',tenantRevisionId:'synthetic-beta-revision',policies:[],guideRefs:[]}};}scheduleStatus(credentials,owner){if(credentials.sessionId!=='${handle}'||credentials.accessToken!=='${token}'||owner.tenantId!=='${OWNER_BETA_ACCOUNT_ID}'||owner.subjectId!=='${subject}')throw Error('Incorrect schedule status wiring');return {ok:true,data:{enabled:false,revision:null,executionContext:'owner-beta-native',nextMessageRun:null,scheduleTimezone:'America/Chicago',executionAvailable:false,executionGateCode:'OWNER_BETA_SCHEDULER_DISABLED'}};}setSchedule(credentials,owner){if(credentials.sessionId!=='${handle}'||credentials.accessToken!=='${token}'||owner.tenantId!=='${OWNER_BETA_ACCOUNT_ID}'||owner.subjectId!=='${subject}')throw Error('Incorrect schedule mutation wiring');return {ok:true,data:{enabled:false,revision:null,executionContext:'owner-beta-native',nextMessageRun:null,scheduleTimezone:'America/Chicago',executionAvailable:false,executionGateCode:'OWNER_BETA_SCHEDULER_DISABLED'}};}setTesting(credentials,owner){if(credentials.sessionId!=='${handle}'||credentials.accessToken!=='${token}'||owner.tenantId!=='${OWNER_BETA_ACCOUNT_ID}'||owner.subjectId!=='${subject}')throw Error('Incorrect testing wiring');return {ok:true,data:{paused:true,revision:null,expiresAt:null}};}}export default {fetch(){return new Response(null,{status:403});}};`}
  ].map(worker=>({...worker,outboundService:worker.outboundService??(()=>{throw Error('External requests denied');})})),outboundService:syntheticIdentity}));
  t.after(()=>mf.dispose());
  const canonical=await mf.getD1Database('DB','production'),proof=await mf.getD1Database('BETA_PROOF_DB','production');
  const sql=readMigrationSql();
  await migrate(canonical,sql);await migrate(proof,sql);
  for(const [db,id] of [[canonical,OWNER_BETA_ACCOUNT_ID],[proof,beta]]) {
    await db.prepare("INSERT INTO accounts(id,unetwork_subject,wallet_address,plan_id,created_at,updated_at) VALUES(?,?,?,'pilot',?,?)").bind(id,subject,wallet,stamp,stamp).run();
  }
  await canonical.prepare('INSERT INTO organizations(id,account_id,name,created_at) VALUES(?,?,?,?)').bind(org,OWNER_BETA_ACCOUNT_ID,'Synthetic owner',stamp).run();
  await canonical.prepare("INSERT INTO organization_members(organization_id,account_id,subject_id,wallet_address,role,created_at) VALUES(?,?,?,?,'owner',?)").bind(org,OWNER_BETA_ACCOUNT_ID,subject,wallet,stamp).run();
  const sessions=createD1WalletSessionStore({db:proof,storageKey:betaKey,now:()=>now});
  sessions.sessions.set(handle,{tenantId:beta,organizationId:org,subjectId:subject,walletAddress:wallet,chainId:1,origin:'https://beta.unetworknodes.io',accessToken:token,refreshToken:'synthetic-refresh',accessExpires:now+3600000,expires:now+7200000});
  sessions.persist();await sessions.flush();
  const revision=randomUUID(),values=[beta,subject,revision,ACCOUNT_DISCLOSURE.termsVersion,ACCOUNT_DISCLOSURE.privacyVersion,ACCOUNT_DISCLOSURE.googleVersion,'declined',stamp,stamp,'accept_terms'];
  await proof.prepare('INSERT INTO account_acceptance(account_id,subject_id,revision,terms_version,privacy_version,google_version,google_decision,accepted_at,updated_at,action,mutation_id) VALUES(?,?,?,?,?,?,?,?,?,?,?)').bind(...values,randomUUID()).run();
  await proof.prepare('INSERT INTO account_acceptance_events(account_id,subject_id,revision,terms_version,privacy_version,google_version,google_decision,accepted_at,recorded_at,action,id) VALUES(?,?,?,?,?,?,?,?,?,?,?)').bind(...values,randomUUID()).run();
  await createD1SupportAISettingsStore({db:canonical,storageKey:key}).save(OWNER_BETA_ACCOUNT_ID,subject,null,{revision:randomUUID(),updatedAt:stamp,enabled:true,apiKey:'sk-synthetic-local-only',termsVersion:LUNA_TERMS.version,accessVerifiedAt:stamp,consentAcceptedAt:stamp});
  const reply=await(await mf.dispatchFetch('https://local.test/status')).json();
  assert.equal(reply.ok,true,JSON.stringify(reply));assert.equal(reply.data.enabled,false);assert.equal(reply.data.contextConsent.available,false);assert.equal(reply.data.keyConfigured,true);assert.equal(reply.data.schedulerConnected,true);assert.equal(reply.data.usedRuns,0);assert.deepEqual(reply.data.testing,{paused:true,revision:null,expiresAt:null});assert.equal(reply.data.privateBetaKnowledgeRevision,'synthetic-beta-revision');
  assert.ok(calls.length>0);assert.doesNotMatch(JSON.stringify(reply),/sk-synthetic|synthetic-private-bearer|storageKey|accessToken|stack|cause/);
  assert.equal((await canonical.prepare('SELECT COUNT(*) AS n FROM support_runs').first()).n,0);
  await proof.prepare('DELETE FROM sessions').run();
  assert.deepEqual(await(await mf.dispatchFetch('https://local.test/status')).json(),{ok:false,error:{code:'OWNER_BETA_SESSION_REQUIRED',status:401}});
});

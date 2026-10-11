import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { readMigrations } from './storage/migration-fixtures.mjs';
import { DatabaseSync } from 'node:sqlite';
import { COMMUNITY_TEMPLATES } from './broadcast-community-policy.mjs';

// Real workerd + disposable D1; every external destination is forbidden.
// This verifies runtime semantics, not the production Free Worker CPU budget.
test('community review uses encrypted D1 CAS and durable tenant isolation in workerd without egress', { timeout: 60_000 }, async t => {
  const config = await readFile(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
  const compatibilityDate = config.match(/"compatibility_date"\s*:\s*"([0-9-]+)"/)[1];
  const compatibilityFlags = JSON.parse(config.match(/"compatibility_flags"\s*:\s*(\[[^\]]*\])/)[1]);
  const source = `
    import { createBroadcastCommunity } from './server/broadcast-community.mjs';
    import { createD1BroadcastCommunityStore } from './server/storage/d1-broadcast-community-store.mjs';
    export default { async fetch(request, env) {
      const session = { tenantId: new URL(request.url).searchParams.get('tenant') ?? 'tenant-workerd', subjectId:'synthetic-uno' };
      const now = () => Date.parse('2026-10-07T12:00:00Z');
      const community = createBroadcastCommunity({
        store:createD1BroadcastCommunityStore({db:env.DB, storageKey:'ab'.repeat(32), now}), now,
        defaultEnabledTenantId:'tenant-workerd', assertOwner:()=>{}, loadSupportState:async()=>false,
        loadTarget:async (s,{licenseId})=>({licenseId, leaseId:'synthetic-lease',conversationId:'synthetic-thread',alias:'Synthetic runtime node',
          leaseStartAt:'2026-10-06T00:00:00Z',status:{flagged:false},eligibility:{uloUserId:'synthetic-ulo',isEligible:true,unoOptedIn:true,uloOptedIn:true}}),
        loadConversation:async (s,target)=>({conversation:{id:target.conversationId,leaseId:target.leaseId,licenseId:target.licenseId,
          unoUserId:s.subjectId,uloUserId:'synthetic-ulo'},messages:[],hasMore:false,myOptIn:true,theirOptIn:true,isArchived:false})
      });
      try { return Response.json(request.method === 'POST' ? await community.command(session,await request.json()) : await community.status(session)); }
      catch(error) { return Response.json({code:error.code ?? error.message},{status:error.status ?? 503}); }
    } };`;
  const bundle = await build({ stdin:{ contents:source, resolveDir:fileURLToPath(new URL('../',import.meta.url)) }, bundle:true, write:false, format:'esm', platform:'node', external:['node:*'] });
  const runtime = new Miniflare(convertV4MiniflareOptions({ name:'community-runtime', script:bundle.outputFiles[0].text,
    modules:true,compatibilityDate,compatibilityFlags,d1Databases:{DB:'community-local-synthetic'},
    outboundService:()=>{ assert.fail('Community planning must not make external requests'); } }));
  t.after(()=>runtime.dispose());
  const db = await runtime.getD1Database('DB');
  const migration = await readFile(new URL('../migrations/0023_broadcast_community.sql',import.meta.url),'utf8');
  for (const sql of migration.replace(/^--.*$/gm,'').split(';').map(s=>s.trim()).filter(Boolean)) await db.prepare(sql).run();
  const call = async (body,tenant='tenant-workerd') => {
    const response = await runtime.dispatchFetch('https://local.invalid/?tenant='+tenant,{method:body?'POST':'GET',
      ...(body?{headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{})});
    return {status:response.status,body:await response.json()};
  };
  const defaults = await call();assert.equal(defaults.body.policy.enabled,true);assert.equal(defaults.body.liveDispatchEnabled,false);
  const saved = await call({action:'settings',revision:defaults.body.revision,policy:{...defaults.body.policy,dailyLimit:1}});
  assert.equal(saved.status,200);
  const preview = await call({action:'preview',licenseId:'synthetic-license'});
  assert.equal(preview.status,200);assert.equal(preview.body.state,'review');
  assert.deepEqual((await call({action:'preview',licenseId:'synthetic-license'})).body,preview.body,'new adapter repeats durable preview');
  const reviews = await Promise.all([call({action:'review',jobId:preview.body.jobId,revision:preview.body.revision,decision:'approve'}),
    call({action:'review',jobId:preview.body.jobId,revision:preview.body.revision,decision:'approve'})]);
  assert.equal(reviews.filter(r=>r.status===200 && r.body.state==='approved').length,1);
  assert.equal(reviews.filter(r=>r.status===409).length,1);
  const next = await call();assert.equal(next.body.jobs[0].state,'approved');assert.equal(next.body.liveDispatchEnabled,false);
  const other = await call(undefined,'other-tenant');assert.equal(other.body.policy.enabled,false);assert.deepEqual(other.body.jobs,[]);
  assert.equal((await call({action:'review',jobId:preview.body.jobId,revision:preview.body.revision,decision:'approve'},'other-tenant')).status,404);
  const rows = await db.prepare('SELECT payload FROM community_jobs').all();
  assert.equal(rows.results.length,1);assert.doesNotMatch(rows.results[0].payload,/Synthetic|synthetic|Welcome/);
  await db.prepare("UPDATE community_jobs SET reason='TAMPERED'").run();
  assert.equal((await call()).body.code,'STORAGE_DECRYPT_FAILED');
});

test('community delivery and scoped authority/final fences use real workerd D1 and intercepted provider POSTs', {timeout:60000},async t=>{
  const config=await readFile(new URL('../wrangler.jsonc',import.meta.url),'utf8');
  const compatibilityDate=config.match(/"compatibility_date"\s*:\s*"([0-9-]+)"/)[1];
  const compatibilityFlags=JSON.parse(config.match(/"compatibility_flags"\s*:\s*(\[[^\]]*\])/)[1]);
  const tenant='acct_'+'2'.repeat(32),handle='r'.repeat(43),now=Date.parse('2026-10-07T12:00:00Z');
  const source=`
    import {createBroadcastCommunity} from './server/broadcast-community.mjs';
    import {createCommunityDelivery} from './server/broadcast-community-delivery.mjs';
    import {createCommunityKnowledge} from './server/broadcast-community-knowledge.mjs';
    import {createKnowledgeService,retrieveKnowledge} from './server/luna-knowledge.mjs';
    import {createD1KnowledgeStore} from './server/storage/d1-luna-knowledge.mjs';
    import {createD1BroadcastCommunityStore} from './server/storage/d1-broadcast-community-store.mjs';
    import {createD1MessagingOutbox} from './server/storage/d1-messaging-outbox.mjs';
    const session={tenantId:'${tenant}',subjectId:'synthetic-uno',accessToken:'synthetic-access'};
    const now=()=>${now};
    const target=async(s,{licenseId})=>({licenseId,leaseId:'lease-'+licenseId,conversationId:'thread-'+licenseId,alias:'Synthetic '+licenseId,
      leaseStartAt:'2026-10-06T12:00:00Z',status:{flagged:false},eligibility:{isEligible:true,uloUserId:'ulo-'+licenseId,unoOptedIn:true,uloOptedIn:true}});
    const conversation=async(s,t)=>(await fetch('https://community-provider.invalid/conversation?licenseId='+t.licenseId)).json();
    export default {async fetch(request,env){
      const url=new URL(request.url),body=request.method==='POST'?await request.json():null;
      const knowledgeService=createKnowledgeService({store:createD1KnowledgeStore({db:env.DB,storageKey:'ab'.repeat(32)}),assertOwner:()=>{},now});
      const base=createD1BroadcastCommunityStore({db:env.DB,storageKey:'ab'.repeat(32),now});
      const store={...base,fenceDelivery:async(...args)=>{
        if(url.searchParams.get('race')==='mute'){
          const job=args[0],contact=await base.loadRecord(session.tenantId,'contact',job.row.recipient_hash);
          await base.saveRecord(session.tenantId,'contact',job.row.recipient_hash,contact.revision,{...contact.value,muted:true});
        }
        if(url.searchParams.get('race')==='knowledge'){
          const latest=await knowledgeService.status(session);
          await knowledgeService.command(session,{action:'archive',revision:latest.revision,idempotencyKey:'workerd-late-archive'});
        }
        return base.fenceDelivery(...args);
      }};
      const community=createBroadcastCommunity({store,now,knowledge:createCommunityKnowledge({service:knowledgeService,retrieve:retrieveKnowledge}),assertOwner:()=>{},loadTarget:target,loadConversation:conversation,
        loadSupportState:async()=>false,defaultEnabledTenantId:session.tenantId});
      const delivery=createCommunityDelivery({store,community,now,accepted:url.pathname!=='/disabled',executor:url.pathname.includes('scoped')?{enabled:true,tenantId:session.tenantId,id:'production-workerd-v1'}:null,
        outbox:createD1MessagingOutbox({db:env.DB,storageKey:'ab'.repeat(32),now}),requireTenantSession:async()=>session,
        assertTenantSession:()=>{},assertOwner:()=>{},sessionProof:()=>({id:'${handle}'}),readOwnedMessagingTarget:target,readMessagingConversation:conversation,
        request:async(path,options)=>{
          const res=await fetch('https://community-provider.invalid'+path,{method:options.method,headers:{'content-type':'application/json',authorization:'Bearer '+options.accessToken},body:JSON.stringify(options.body)});
          if(!res.ok)throw new Error('Synthetic response loss');return res.json();
        }});
      if(url.pathname==='/prepare' || url.pathname==='/prepare-scoped'){
        const latest=await knowledgeService.status(session);
        if(!latest.active){
          const draft=await knowledgeService.command(session,{action:'save',revision:latest.revision,text:'Reviewed runtime connection advice.'});
          await knowledgeService.command(session,{action:'publish',revision:draft.revision,draftId:draft.draft.id,reviewed:true,reviewedIssues:[],idempotencyKey:'workerd-publish-'+body.licenseId});
        }
        const preview=await community.command(session,{action:'preview',licenseId:body.licenseId});
        const job=await community.command(session,{action:'review',jobId:preview.jobId,revision:preview.revision,decision:'approve'});
        const prior=await store.loadRecord(session.tenantId,'policy','activation');
        if(url.pathname==='/prepare-scoped'){
          const prepared=await delivery.control(session,{action:'prepare',revision:prior.revision,jobIds:[job.jobId],startsAt:now(),expiresAt:now()+1800000,dailyLimit:2,cumulativeLimit:1});
          const active=await delivery.control(session,{action:'activate',revision:prepared.revision,acknowledgement:'exact-reviewed-scope-v1'});
          return Response.json({job,active});
        }
        await delivery.prepareActivation(session,{enabled:true,jobIds:[job.jobId],recipientHashes:[job.contactId],categories:[job.category],startsAt:now(),expiresAt:now()+86400000,dailyLimit:5,cumulativeLimit:20},prior.revision);
        return Response.json(job);
      }
      if(body)return Response.json(await delivery.process('work-community-delivery-'+body.jobId));
      return Response.json(await community.status(session));
    }};`;
  const bundled=await build({stdin:{contents:source,resolveDir:fileURLToPath(new URL('../',import.meta.url))},bundle:true,write:false,format:'esm',platform:'node',external:['node:*']});
  let sends=0;const messages=new Map();
  const runtime=new Miniflare(convertV4MiniflareOptions({name:'community-delivery-runtime',script:bundled.outputFiles[0].text,modules:true,
    compatibilityDate,compatibilityFlags,d1Databases:{DB:'community-delivery-local-synthetic'},outboundService:async request=>{
      const url=new URL(request.url);assert.equal(url.origin,'https://community-provider.invalid');
      if(url.pathname==='/conversation'){
        const id=url.searchParams.get('licenseId');return Response.json({conversation:{id:'thread-'+id,licenseId:id,leaseId:'lease-'+id,unoUserId:'synthetic-uno',uloUserId:'ulo-'+id,createdAt:new Date(now-86400000).toISOString(),updatedAt:new Date(now).toISOString()},
          messages:messages.get(id)??[],hasMore:false,isArchived:false,myOptIn:true,theirOptIn:true,userRole:'uno'});
      }
      assert.equal(url.pathname,'/functions/v1/messaging_send_message');assert.equal(request.method,'POST');assert.equal(request.headers.get('authorization'),'Bearer synthetic-access');
      const body=await request.json();assert.deepEqual(Object.keys(body).sort(),['body','leaseId']);assert.equal(body.body,COMMUNITY_TEMPLATES.welcome);sends++;
      const id=body.leaseId.slice('lease-'.length);messages.set(id,[{id:'runtime-sent-'+sends,conversationId:'thread-'+id,senderUserId:'synthetic-uno',body:body.body,sentAt:new Date(now).toISOString(),readAt:null}]);
      return new Response('Synthetic loss after commit',{status:502});
    }}));
  t.after(()=>runtime.dispose());const db=await runtime.getD1Database('DB');
  for (const sql of readD1MigrationStatements()) await db.prepare(sql).run();
  const wallet='0x'+'bc'.repeat(20),stamp=new Date(now).toISOString();
  await db.prepare("INSERT INTO accounts (id,unetwork_subject,wallet_address,plan_id,created_at,updated_at) VALUES (?,'synthetic-uno',?,'free',?,?)").bind(tenant,wallet,stamp,stamp).run();
  await db.prepare("INSERT INTO sessions (id,account_id,unetwork_subject,wallet_address,chain_id,origin,encrypted_access_token,encrypted_refresh_token,access_expires_at,expires_at,created_at,updated_at) VALUES (?,?,'synthetic-uno',?,1,'http://localhost:5173','synthetic-encrypted','synthetic-encrypted',?,?,?,?)").bind(handle,tenant,wallet,now+3600000,now+3600000,stamp,stamp).run();
  const call=async(path,body)=>{
    const response=await runtime.dispatchFetch('https://local.invalid'+path,{method:body?'POST':'GET',...(body?{headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{})});
    assert.equal(response.status,200,await response.clone().text());return response.json();
  };
  const a=await call('/prepare',{licenseId:'license-runtime-a'});
  const results=await Promise.all([call('/dispatch',{jobId:a.jobId}),call('/dispatch',{jobId:a.jobId})]);
  assert.ok(results.some(r=>r.delivery==='verified'));assert.equal(sends,1);
  assert.equal((await call('/dispatch',{jobId:a.jobId})).state,'completed');assert.equal(sends,1);
  const scoped=await call('/prepare-scoped',{licenseId:'license-runtime-scoped'});assert.equal(scoped.active.state,'active');assert.equal(scoped.active.liveDispatchEnabled,true);
  const scopedResults=await Promise.all([call('/dispatch-scoped',{jobId:scoped.job.jobId}),call('/dispatch-scoped',{jobId:scoped.job.jobId})]);
  assert.ok(scopedResults.some(r=>r.delivery==='verified'));assert.equal(sends,2);
  await call('/dispatch-scoped',{jobId:scoped.job.jobId});assert.equal(sends,2);
  const b=await call('/prepare',{licenseId:'license-runtime-b'});
  assert.equal((await call('/dispatch?race=mute',{jobId:b.jobId})).delivery,'suppressed');assert.equal(sends,2);
  assert.equal((await call('/disabled',{jobId:b.jobId})).state,'disabled');
  const c=await call('/prepare',{licenseId:'license-runtime-c'});
  assert.equal((await call('/dispatch?race=knowledge',{jobId:c.jobId})).delivery,'suppressed');assert.equal(sends,2);
  const status=await call('/');assert.equal(status.liveDispatchEnabled,false);assert.equal(status.metrics.verified,2);
  const rows=await db.prepare('SELECT payload FROM community_jobs UNION ALL SELECT payload FROM messaging_outbox').all();
  assert.doesNotMatch(JSON.stringify(rows.results),/synthetic-access|Welcome|confirmationId/);
});

function readD1MigrationStatements({ excludePrefixes = [] } = {}) {
  const scratch = new DatabaseSync(':memory:');
  const output = [];
  try {
    for (const migration of readMigrations().filter(m => !excludePrefixes.some(prefix => m.name.startsWith(prefix)))) {
      let start = 0, lastError;
      for (let i = 0; i < migration.sql.length; i++) {
        if (migration.sql[i] !== ';') continue;
        const candidate = migration.sql.slice(start, i + 1);
        try { scratch.prepare(candidate); } catch (error) { lastError = error; continue; }
        scratch.exec(candidate); output.push(candidate); start = i + 1; lastError = null;
      }
      if (migration.sql.slice(start).replace(/--[^\n]*/g, '').trim()) throw lastError ?? Error('MIGRATION_SQL_INCOMPLETE');
    }
    return output;
  } finally { scratch.close(); }
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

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

import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { fileURLToPath } from 'node:url';
import { betaOCRHarness } from './owner-beta-ocr-fixture.mjs';
import { readD1MigrationStatements, readMigrations } from './storage/migration-fixtures.mjs';
test('real two-D1 workerd RPC keeps secrets/canonical spending in production, fences beta receipt and rejects generic access', {timeout:60000},async t=>{
  const h=await betaOCRHarness(t),p=await h.prepare();
  const root=fileURLToPath(new URL('../',import.meta.url));
  const bundle=await build({stdin:{contents:"export{OwnerBetaOCR}from'./server/owner-beta-ocr-worker.mjs';export default{fetch(){return new Response(null,{status:403})}}",resolveDir:root},bundle:true,write:false,format:'esm',platform:'node',external:['node:*','cloudflare:workers']});
  const {DB:_canonical,BETA_PROOF_DB:_beta,...bindings}=h.env;
  const mf=new Miniflare(convertV4MiniflareOptions({workers:[
    {name:'beta',modules:true,compatibilityDate:'2026-09-14',compatibilityFlags:['nodejs_compat'],d1Databases:{DB:'synthetic-beta'},
      serviceBindings:{OCR:{name:'production',entrypoint:'OwnerBetaOCR'},HTTP:'production'},script:`export default{async fetch(req,env){
        const b=await req.json();if(b.method==='http')return env.HTTP.fetch(new Request(req.url));
        if(b.method==='generic'){try{await env.OCR.query('SELECT private_key');return Response.json({denied:false});}catch{return Response.json({denied:true});}}
        return Response.json(await env.OCR[b.method](...b.args));}}`},
    {name:'production',modules:true,script:bundle.outputFiles[0].text,compatibilityDate:'2026-09-14',compatibilityFlags:['nodejs_compat'],
      d1Databases:{DB:'synthetic-canonical',BETA_PROOF_DB:'synthetic-beta'},bindings,
      outboundService:async req=>h.fetchImpl(req.url,{method:req.method,headers:req.headers,redirect:'manual',body:req.method==='GET'?undefined:await req.text()})},
  ]}));
  t.after(()=>mf.dispose());
  const canonical=await mf.getD1Database('DB','production'),beta=await mf.getD1Database('DB','beta');
  for(const [db,limit] of [[canonical,24],[beta,33]]) {
    const excludePrefixes=readMigrations().filter(m=>Number(m.name.slice(0,4))>limit).map(m=>m.name);
    for(const sql of readD1MigrationStatements({excludePrefixes}))await db.prepare(sql).run();
  }
  for(const [source,dest] of [[h.canonical,canonical],[h.beta,beta]])for(const table of (source===h.canonical ? ['accounts','organizations','organization_members'] : ['accounts','organizations','organization_members','sessions','account_acceptance','account_acceptance_events','owner_beta_testing','luna_knowledge','owner_beta_ocr_receipts'])){
    const rows=(await source.prepare('SELECT * FROM '+table).all()).results;
    for(const row of rows){const cols=Object.keys(row);await dest.prepare(`INSERT INTO ${table}(${cols.join(',')}) VALUES(${cols.map(()=>'?').join(',')})`).bind(...cols.map(c=>row[c])).run();}
  }
  const call=async(method,...args)=>mf.dispatchFetch('https://local.test/',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({method,args})});
  assert.equal((await call('http')).status,403);assert.deepEqual(await(await call('generic')).json(),{denied:true});
  const profile=await(await call('profile',h.credentials)).json();assert.equal(profile.ok,true);assert.equal(profile.data.usedUnits,0);
  const result=await(await call('extract',h.credentials,p.body)).json();assert.equal(result.ok,true,JSON.stringify(result));assert.equal(result.data.text,'Synthetic image text');
  const replay=await(await call('extract',h.credentials,p.body)).json();assert.equal(replay.ok,false);assert.equal(h.calls.length,1);
  assert.equal((await canonical.prepare('SELECT sum(units) AS n FROM luna_ocr_reservations').first()).n,1);
  assert.equal((await beta.prepare('SELECT count(*) AS n FROM luna_ocr_reservations').first()).n,0);
  assert.equal((await beta.prepare('SELECT phase FROM owner_beta_ocr_receipts').first()).phase,'dispatched');
  assert.doesNotMatch(JSON.stringify([profile,replay]),/PRIVATE KEY|synthetic-transient|synthetic-oauth|stack|cause/);
});

// Actual local workerd/D1; provider is another synthetic local Worker.
// No credentials, external requests, model calls or dispatch implementation.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
const out='artifacts/broadcast-audience-workerd';await mkdir(out,{recursive:true});
const bundled=await build({bundle:true,write:false,format:'esm',platform:'neutral',external:['node:*'],
  stdin:{resolveDir:process.cwd(),contents:`
import {createMessagingBroadcast} from './server/license-broadcast.mjs';
import {createD1BroadcastAudienceStore} from './server/storage/d1-broadcast-audience-store.mjs';
const session={tenantId:'synthetic-tenant',subjectId:'synthetic-owner'};
export default {async fetch(request,env){
  const url=new URL(request.url);let providerReads=0;
  const read=async path=>{providerReads++;const response=await env.PROVIDER.fetch('https://synthetic.invalid/'+path);if(!response.ok)throw Error('Synthetic provider read failed');return response.json();};
  const service=createMessagingBroadcast({sessions:{requireSession:async()=>session},audienceStore:createD1BroadcastAudienceStore({db:env.DB,storageKey:'ab'.repeat(32)}),sessionProof:()=>({id:'s'.repeat(43)}),
    readMessagingOptIn:()=>read('opt-in'),readLicenseIdentities:()=>read('identities'),readMessagingEligibility:(_,id)=>read('eligible?licenseId='+id)});
  try{const result=request.method==='GET'?await service.audience({},url.searchParams):await service.preview({},await request.json());return Response.json({...result,diagnostics:{providerReads}});}
  catch(error){return Response.json({error:{code:error.code??'SYNTHETIC_FAILURE'}},{status:error.status??503});}
}};`}});
const provider=`export default {fetch(request){
  if(request.method!=='GET')return new Response('No provider writes',{status:403});
  const url=new URL(request.url);
  if(url.pathname==='/opt-in')return Response.json(true);
  if(url.pathname==='/identities')return Response.json(Array.from({length:3345},(_,i)=>({id:'license-'+String(i).padStart(5,'0'),alias:'Synthetic '+String(i).padStart(5,'0'),isBound:true,isLeased:true})));
  if(url.pathname==='/eligible'){const n=Number(url.searchParams.get('licenseId').slice(-5));return Response.json([{unoUserId:'synthetic-owner',uloUserId:'private-operator-'+n%29,isEligible:true,unoOptedIn:true,uloOptedIn:true,activeLeaseId:'private-lease'}]);}
  return new Response('No route',{status:404});
}};`;
const mf=new Miniflare(convertV4MiniflareOptions({workers:[{name:'audience',modules:true,script:bundled.outputFiles[0].text,compatibilityDate:'2026-09-14',compatibilityFlags:['nodejs_compat'],d1Databases:{DB:'synthetic-broadcast-db'},serviceBindings:{PROVIDER:'provider'}},
  {name:'provider',modules:true,script:provider,compatibilityDate:'2026-09-14'}],outboundService:()=>{throw Error('External requests forbidden');}}));
const report={scope:'actual local workerd/D1 with synthetic read-only provider Worker; no live target',checks:[],pages:0,providerReads:0,maxReadsPerInvocation:0,maximumPageElapsedMs:0};
try{
  const db=await mf.getD1Database('DB');
  for(const sql of readFileSync(new URL('../migrations/0036_broadcast_audience_walk.sql',import.meta.url),'utf8').replace(/^--.*$/gm,'').split(';').map(s=>s.trim()).filter(Boolean))await db.prepare(sql).run();
  let cursor=null,last=0,result;
  do{
    const start=performance.now();const response=await mf.dispatchFetch('https://local.invalid/api/licenses/messaging/broadcast/audience?audience=all_eligible_ulos'+(cursor?'&cursor='+encodeURIComponent(cursor):''));
    assert.equal(response.status,200);result=await response.json();
    report.maximumPageElapsedMs=Math.max(report.maximumPageElapsedMs,performance.now()-start);
    report.pages++;report.providerReads+=result.diagnostics.providerReads;report.maxReadsPerInvocation=Math.max(report.maxReadsPerInvocation,result.diagnostics.providerReads);
    assert.ok(result.data.audience.checkedLicenses>last);last=result.data.audience.checkedLicenses;cursor=result.data.nextCursor;
  }while(cursor);
  assert.equal(report.pages,134);assert.equal(last,3345);assert.equal(result.data.counts.eligible,29);assert.equal(result.data.audience.excludedLicenses,3316);
  assert.equal(report.providerReads,3345+134*2);assert.equal(report.maxReadsPerInvocation,27);assert.equal(result.state,'ok');
  report.checks.push('3345 candidates across134 bounded actual Worker invocations;29 operators deduped across all pages');
  const response=await mf.dispatchFetch('https://local.invalid/api/licenses/messaging/broadcast/preview',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({audience:'all_eligible_ulos',body:'Synthetic exact text',resolutionId:result.data.resolutionId})});
  assert.equal(response.status,200);const preview=await response.json();assert.equal(preview.recipientCount,29);assert.equal(preview.liveAccepted,false);assert.equal(preview.diagnostics.providerReads,2);
  report.checks.push('completed durable Worker snapshot supports exact-text review without a second eligibility sweep');
}finally{await mf.dispose();await writeFile(out+'/report.json',JSON.stringify(report,null,2)+'\n');}
console.log(JSON.stringify(report,null,2));

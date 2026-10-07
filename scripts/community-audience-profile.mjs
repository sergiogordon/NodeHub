// Offline workerd diagnostic. Synthetic owner/data; no deployment or egress.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { readMigrations } from '../server/storage/migration-fixtures.mjs';

const root = new URL('../', import.meta.url).pathname;
const label = process.argv[2] ?? 'baseline';
assert.match(label, /^[a-z0-9-]{1,60}$/);
const baseline = 'b8d2392afcacfa15cdad19a5140f3cc0437babba';
const baselineSource = execFileSync('git', ['show', baseline + ':server/license-broadcast.mjs'], { cwd: root, encoding: 'utf8' });
const runtimeSource = label.startsWith('baseline') ? baselineSource : await readFile(root + 'server/license-broadcast.mjs', 'utf8');
const out = root + 'artifacts/community-audience/' + label;
await mkdir(out, { recursive: true });
const account = privateKeyToAccount(generatePrivateKey());
const config = await readFile(root + 'wrangler.jsonc', 'utf8');
const catalog = Array.from({ length: 3346 }, (_, i) => ({ id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, alias: `Synthetic license ${i}`, isBound: true, isLeased: true, attested: null }));
// Deterministic shuffled order, including ascending/reverse runs only as controls.
for (let i = catalog.length - 1; i > 0; i--) { const j = (i * 2654435761 >>> 0) % (i + 1); [catalog[i], catalog[j]] = [catalog[j], catalog[i]]; }
const eligibility = Object.fromEntries(catalog.map(r => [r.id, JSON.stringify([{ isEligible: true, reason: 'OK', activeLeaseId: 'lease-' + r.id, conversationId: 'thread-' + r.id, unoUserId: 'audience-owner', uloUserId: 'ulo-' + r.id, unoOptedIn: true, uloOptedIn: true }])]));
const source = `
import { createCloudflareRuntime } from './server/runtime/cloudflare-runtime.mjs';
import { createMessagingBroadcast } from './server/license-broadcast.mjs';
let runtime, fixture, identities;
const compareId=(a,b)=>a.localeCompare(b);
export default {async fetch(request, env) {
  fixture ??= JSON.parse(env.ELIGIBILITY);
  const url=new URL(request.url), scope=request.headers.get('x-fixture-scope');
  if(url.pathname==='/__sort') {
    identities ??= JSON.parse(env.CATALOG);
    const ids=identities.map(r=>({...r}));
    ids.sort((a,b)=>compareId(a.id,b.id));
    return Response.json({count:ids.length,first:ids[0].id,last:ids.at(-1).id});
  }
  if(url.pathname==='/__service') {
    identities ??= JSON.parse(env.CATALOG);
    const service=createMessagingBroadcast({sessions:{requireSession:async()=>({subjectId:'audience-owner'})},readMessagingOptIn:async()=>true,readLicenseIdentities:async()=>identities,readMessagingEligibility:async(_,id)=>JSON.parse(fixture[id])});
    return Response.json(await service.communityAudience({}));
  }
  const cold=request.headers.get('x-fixture-cold')==='1';
  if(!runtime || cold || scope!==runtime.scope) {
    const api=createCloudflareRuntime({env:{...env,NODE_ENV:'production',NODEHUB_DEPLOYMENT:'cloudflare-workers',BFF_MODE:'live',UNETWORK_ALLOWED_ORIGINS:'https://audience.nodehub.invalid',NODEHUB_STORAGE_KEY:'ab'.repeat(32),SUPPORT_ASSIST_SELF_SERVICE:'1',SUPPORT_KNOWLEDGE_TEXT_ONLY:'1',NODEHUB_COMMUNITY_REVIEW:'0',...(scope?{NODEHUB_COMMUNITY_REVIEW_TENANT_ID:scope}:{}),NODEHUB_COMMUNITY_DEFAULT_TENANT_ID:scope,ASSETS:{fetch:async()=>new Response('<html></html>')},AUTOMATION_QUEUE:{send:()=>{throw new Error('Queue forbidden')}}},upstreamFetch:async(raw,options={})=>{
      const u=new URL(raw),rpc=u.pathname.split('/').at(-1);
      if(rpc==='token')return Response.json({access_token:'synthetic-access',refresh_token:'synthetic-refresh',expires_in:3600,token_type:'bearer',user:{id:'audience-owner'}});
      if(rpc==='user'){const sub='web3:ethereum:'+env.TEST_WALLET.toLowerCase();return Response.json({id:'audience-owner',identities:[{id:sub,user_id:'audience-owner',provider:'web3',identity_data:{sub}}]});}
      if(rpc==='messaging_opt_in_get')return new Response('true');
      if(rpc==='licenses_get_all_ids')return new Response(env.CATALOG);
      if(rpc==='messaging_contact_eligibility_get')return new Response(fixture[JSON.parse(options.body).p_license_id]);
      throw new Error('Unexpected synthetic upstream: '+u.hostname+'/'+rpc);
    }});
    runtime={scope,api};
  }
  const headers=new Headers(request.headers);headers.set('host',url.host);
  return runtime.api.fetch(new Request(request,{headers}));
}};`;
const plugins = label.startsWith('baseline') ? [{ name: 'frozen-audience-baseline', setup(b) {
  b.onLoad({ filter: /server\/license-broadcast\.mjs$/ }, () => ({ contents: baselineSource, loader: 'js', resolveDir: root + 'server' }));
} }] : [];
const bundled = await build({ stdin: { contents: source, resolveDir: root }, bundle: true, write: false, format: 'esm', platform: 'node', external: ['node:*'], plugins });
const mf = new Miniflare(convertV4MiniflareOptions({ name: 'audience-offline', script: bundled.outputFiles[0].text, modules: true,
  compatibilityDate: config.match(/"compatibility_date"\s*:\s*"([^"]+)"/)[1], compatibilityFlags: JSON.parse(config.match(/"compatibility_flags"\s*:\s*(\[[^\]]*\])/)[1]),
  d1Databases: { DB: 'audience-local' }, bindings: { TEST_WALLET: account.address, CATALOG: JSON.stringify(catalog), ELIGIBILITY: JSON.stringify(eligibility) }, inspectorPort: 0,
  outboundService: () => assert.fail('External requests forbidden') }));
const report = { label, baseline, head:execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim(),
  modified: execFileSync('git',['status','--porcelain'],{cwd:root,encoding:'utf8'}).trim(),
  runtimeSourceSha256:createHash('sha256').update(runtimeSource).digest('hex'),catalogSize:catalog.length,catalogBytes:Buffer.byteLength(JSON.stringify(catalog)), scope:'Synthetic 3,346 bound/leased licenses. Local workerd CDP 100us sampled active JS/GC; not Cloudflare billed CPU. Provider catalog/eligibility JSON pre-serialized outside profiled isolate; no external egress. Cold cases reconstruct runtime/stores, not full fresh-process startup. The full JSON transport remains in every audience request; no partial or cached membership is used.', cases:[] };
let cookie='', scope, socket;
const call = async (path, body, headers={}) => {
  const response=await mf.dispatchFetch('https://audience.nodehub.invalid'+path,{method:body===undefined?'GET':'POST',headers:{host:'audience.nodehub.invalid',origin:'https://audience.nodehub.invalid',cookie,...(scope?{'x-fixture-scope':scope}:{}),...headers,...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});
  const cookies=response.headers.getSetCookie();if(cookies.length)cookie=cookies.map(c=>c.split(';')[0]).join('; ');
  const value=await response.json();assert.equal(response.status,200,JSON.stringify(value));return value;
};
try {
  const db=await mf.getD1Database('DB');
  for(const m of readMigrations())for(const sql of m.sql.replace(/^[ \t]*--.*$/gm,'').split(';').map(s=>s.trim()).filter(Boolean))await db.prepare(sql).run();
  const challenge=await call('/api/auth/challenge',{address:account.address,chainId:1});
  await call('/api/auth/verify',{message:challenge.message,signature:await account.signMessage({message:challenge.message})});
  scope=(await db.prepare("SELECT id FROM accounts WHERE unetwork_subject='audience-owner'").first()).id;
  assert.equal((await call('/api/session')).data.communityAvailable,true);
  assert.equal((await call('/api/settings/luna')).data.enabled,false);
  const inspector=await mf.getInspectorURL(),base=new URL(inspector);base.protocol=inspector.protocol==='wss:'?'https:':'http:';
  const targets=await(await fetch(new URL('/json/list',base))).json();socket=new WebSocket(targets[0].webSocketDebuggerUrl);
  await new Promise((resolve,reject)=>{socket.onopen=resolve;socket.onerror=reject;});
  let id=0;const waiting=new Map();socket.onmessage=e=>{const m=JSON.parse(e.data),p=waiting.get(m.id);if(p){waiting.delete(m.id);m.error?p.reject(new Error(JSON.stringify(m.error))):p.resolve(m.result);}};
  const send=(method,params={})=>new Promise((resolve,reject)=>{const n=++id;waiting.set(n,{resolve,reject});socket.send(JSON.stringify({id:n,method,params}));});
  await send('Profiler.enable');await send('Profiler.setSamplingInterval',{interval:100});
  for(const [name,path,runs,headers] of [['sort','/__sort',5,{}],['service','/__service',5,{}],['bff-first','/api/licenses/messaging/broadcast/community/audience',1,{}],['bff-warm','/api/licenses/messaging/broadcast/community/audience',8,{}],['bff-reconstructed','/api/licenses/messaging/broadcast/community/audience',3,{'x-fixture-cold':'1'}]]) {
    for(let i=0;i<runs;i++) {
      await send('Profiler.start');const start=performance.now();const result=await call(path,undefined,headers);const wallMs=performance.now()-start;const {profile}=await send('Profiler.stop');
      await writeFile(out+'/'+name+'-'+i+'.cpuprofile',JSON.stringify(profile));
      if(name.startsWith('bff')){assert.equal(result.data.checked,4);assert.equal(result.data.total,3346);assert.equal(result.data.unresolved,0);assert.equal(result.data.recipients.length,4);}
      const nodes=new Map(profile.nodes.map(n=>[n.id,n]));let activeUs=0,programUs=0;const frames=new Map();
      for(let j=0;j<(profile.samples?.length??0);j++) {const frame=nodes.get(profile.samples[j]).callFrame,us=profile.timeDeltas[j];if(frame.functionName==='(idle)')continue;if(frame.functionName==='(program)'){programUs+=us;continue;}activeUs+=us;const key=frame.functionName+' '+frame.url+':'+frame.lineNumber;frames.set(key,(frames.get(key)??0)+us);}
      report.cases.push({name,index:i,wallMs,sampledActiveJsGcMs:activeUs/1000,sampledProgramMs:programUs/1000,topFunctions:[...frames].sort((a,b)=>b[1]-a[1]).slice(0,12).map(([frame,us])=>({frame,ms:us/1000}))});
    }
  }
  await writeFile(out+'/report.json',JSON.stringify(report,null,2));
  for(const name of new Set(report.cases.map(c=>c.name))){const cases=report.cases.filter(c=>c.name===name);console.log(name, cases.map(c=>Number(c.sampledActiveJsGcMs.toFixed(3))),cases[0].topFunctions.slice(0,3));}
} finally {socket?.close();await mf.dispose();}

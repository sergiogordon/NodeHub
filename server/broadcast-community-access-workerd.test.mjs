import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { readMigrations } from './storage/migration-fixtures.mjs';

test('exact review scope reaches the real authenticated BFF and D1 in workerd, with no egress', { timeout: 60000 }, async t => {
  const account = privateKeyToAccount(generatePrivateKey());
  const config = await readFile(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
  const catalog = [{id:'license-one',alias:'Synthetic node',isBound:true,isLeased:true,attested:null},
    ...Array.from({length:3345},(_,i)=>({id:'license-'+String(i).padStart(6,'0'),alias:'Synthetic node '+i,isBound:true,isLeased:true,attested:null}))].reverse();
  const source = `
    import { createCloudflareRuntime } from './server/runtime/cloudflare-runtime.mjs';
    const cache=new Map(),eligibilityReads=[];
    export default {async fetch(request,env){
      if(new URL(request.url).pathname==='/__fixture_reads')return Response.json(eligibilityReads);
      const rawScope=request.headers.get('x-local-test-scope');
      const scope=rawScope===null?undefined:JSON.parse(rawScope), global=request.headers.get('x-local-test-global')??'0';
      const key=JSON.stringify([scope,global]);
      if(!cache.has(key))cache.set(key,createCloudflareRuntime({env:{...env,
        NODE_ENV:'production',NODEHUB_DEPLOYMENT:'cloudflare-workers',BFF_MODE:'live',
        UNETWORK_ALLOWED_ORIGINS:'https://local-review.invalid',NODEHUB_STORAGE_KEY:'ab'.repeat(32),
        SUPPORT_ASSIST_SELF_SERVICE:'1',SUPPORT_KNOWLEDGE_TEXT_ONLY:'1',
        NODEHUB_COMMUNITY_REVIEW:global,...(scope===undefined?{}:{NODEHUB_COMMUNITY_REVIEW_TENANT_ID:scope}),
        NODEHUB_COMMUNITY_DEFAULT_TENANT_ID:scope,
        ASSETS:{fetch:async()=>new Response('<html></html>')},
        AUTOMATION_QUEUE:{send:()=>{throw new Error('Queue must remain inert')}}
      },upstreamFetch:async(url,options={})=>{
        const rpc=new URL(url).pathname.split('/').at(-1);
        if(rpc==='token')return Response.json({access_token:'synthetic-access',refresh_token:'synthetic-refresh',expires_in:3600,token_type:'bearer',user:{id:'review-owner'}});
        if(rpc==='user'){const sub='web3:ethereum:'+env.TEST_WALLET.toLowerCase();return Response.json({id:'review-owner',identities:[{id:sub,user_id:'review-owner',provider:'web3',identity_data:{sub}}]});}
        if(new URL(url).hostname==='api.openai.com')throw new Error('No model request allowed');
        if(rpc==='licenses_get_all_ids')return new Response(env.TEST_CATALOG);
        if(rpc==='licenses_get_licenses')return Response.json([{id:'license-one',alias:'Synthetic node',ownerWalletAddress:env.TEST_WALLET,isLeased:true,leaseUserId:'ulo-one',flagged:false,isOnline:true,uptime:0.98}]);
        if(rpc==='get_lease_id_by_license')return Response.json({leaseCode:'lease-one',startAt:'2026-10-06T00:00:00Z',endAt:'2027-09-01T00:00:00Z',sharePercentage:45,minUptimePercentage:60});
        const conversation={id:'conversation-one',licenseId:'license-one',leaseId:'lease-one',unoUserId:'review-owner',uloUserId:'ulo-one',unoBlockedAt:null,uloBlockedAt:null,createdAt:'2026-10-06T00:00:00Z',updatedAt:'2026-10-06T00:00:00Z'};
        if(rpc==='messaging_conversation_get_for_lease')return Response.json(conversation);
        if(rpc==='messaging_opt_in_get')return Response.json(true);
        if(rpc==='messaging_contact_eligibility_get'){
          const id=JSON.parse(options.body).p_license_id;eligibilityReads.push(id);
          return Response.json([{activeLeaseId:'lease-one',conversationId:'conversation-one',isEligible:true,reason:'OK',unoUserId:'review-owner',uloUserId:id==='license-one'?'ulo-one':'ulo-'+id,unoOptedIn:true,uloOptedIn:true}]);
        }
        if(rpc==='messaging_conversation_get')return Response.json({conversation,userRole:'uno',myOptIn:true,theirOptIn:true,isArchived:false,hasMore:false,messages:[]});
        console.error('Unexpected controlled fixture read: '+rpc);
        throw new Error('Unexpected controlled fixture read: '+rpc);
      }}));
      // Miniflare's transport Host is localhost; the logical URL retains
      // the canonical Host Cloudflare supplies in production.
      const headers=new Headers(request.headers);headers.set('host',new URL(request.url).host);
      return cache.get(key).fetch(new Request(request,{headers}));
    }};`;
  const bundle = await build({ stdin: { contents: source, resolveDir: fileURLToPath(new URL('../', import.meta.url)) }, bundle: true, write: false, format: 'esm', platform: 'node', external: ['node:*'] });
  const runtime = new Miniflare(convertV4MiniflareOptions({ name: 'review-access-local', script: bundle.outputFiles[0].text, modules: true,
    compatibilityDate: config.match(/"compatibility_date"\s*:\s*"([0-9-]+)"/)[1],
    compatibilityFlags: JSON.parse(config.match(/"compatibility_flags"\s*:\s*(\[[^\]]*\])/)[1]),
    bindings: { TEST_WALLET: account.address, TEST_CATALOG: JSON.stringify(catalog) }, d1Databases: { DB: 'review-access-synthetic' },
    outboundService: () => assert.fail('No external network allowed in workerd acceptance') }));
  t.after(() => runtime.dispose());
  const db = await runtime.getD1Database('DB');
  // The wallet-scoped License Pass migration contains trigger bodies with
  // internal semicolons. This Community-only worker fixture uses a deliberately
  // simple statement splitter and does not exercise License Pass storage, so
  // stop at the preceding schema rather than splitting those triggers apart.
  for (const migration of readMigrations().filter(item => !item.name.startsWith('0025_') && !item.name.startsWith('0040_') && !item.name.startsWith('0049_') && !item.name.startsWith('0051_') && !item.name.startsWith('0052_') && !item.name.startsWith('0053_') && !item.name.startsWith('0056_') && !item.name.startsWith('0059_license_pass_reconcile_scheduler') && !item.name.startsWith('0060_') && !item.name.startsWith('0065_'))) for (const sql of migration.sql.replace(/^[ \t]*--.*$/gm, '').split(';').map(s => s.trim()).filter(Boolean)) await db.prepare(sql).run();
  let cookie = '';
  const call = async (path, body, scope, global = '0') => {
    const response = await runtime.dispatchFetch('https://local-review.invalid' + path, { method: body === undefined ? 'GET' : 'POST',
      headers: { host: 'local-review.invalid', origin: 'https://local-review.invalid', 'sec-fetch-site': 'same-origin', cookie, 'x-local-test-global': global,
        ...(scope === undefined ? {} : { 'x-local-test-scope': JSON.stringify(scope) }),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const cookies = response.headers.getSetCookie();
    if (cookies.length) cookie = cookies.map(v => v.split(';')[0]).join('; ');
    return { status: response.status, body: await response.json() };
  };
  const challenge = await call('/api/auth/challenge', { address: account.address, chainId: 1 });
  assert.equal(challenge.status, 200, JSON.stringify(challenge.body));
  const verified = await call('/api/auth/verify', { message: challenge.body.message, signature: await account.signMessage({ message: challenge.body.message }) });
  assert.equal(verified.status, 200, JSON.stringify(verified.body));
  const { id } = await db.prepare("SELECT id FROM accounts WHERE unetwork_subject='review-owner'").first();
  const route = '/api/licenses/messaging/broadcast/community';
  assert.equal((await call('/api/session', undefined, id)).body.data.communityAvailable, true);
  const status = await call(route, undefined, id);
  assert.equal(status.status, 200, JSON.stringify(status.body));
  assert.equal(status.body.data.policy.enabled, true);
  assert.equal(status.body.data.liveDispatchEnabled, false);
  const first = await call(route + '/audience', undefined, id);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.data.total, 3346);
  assert.equal(first.body.data.checked, 4);
  assert.equal(first.body.data.unresolved, 0);
  assert.equal(first.body.data.nextCursor, 'license-000003');
  assert.deepEqual(first.body.data.recipients.map(row=>row.licenseId), ['license-000000','license-000001','license-000002','license-000003']);
  const middle = await call(route + '/audience?cursor=license-001671', undefined, id);
  assert.equal(middle.status, 200, JSON.stringify(middle.body));
  assert.equal(middle.body.data.total, 3346);
  assert.equal(middle.body.data.nextCursor, 'license-001675');
  assert.deepEqual(middle.body.data.recipients.map(row=>row.licenseId), ['license-001672','license-001673','license-001674','license-001675']);
  const last = await call(route + '/audience?cursor=license-003344', undefined, id);
  assert.equal(last.status, 200, JSON.stringify(last.body));
  assert.equal(last.body.data.total, 3346);
  assert.equal(last.body.data.checked, 1);
  assert.equal(last.body.data.nextCursor, null);
  assert.deepEqual(last.body.data.recipients.map(row=>row.licenseId), ['license-one']);
  assert.deepEqual((await call('/__fixture_reads')).body, ['license-000000','license-000001','license-000002','license-000003',
    'license-001672','license-001673','license-001674','license-001675','license-one']);
  const preview = await call(route, { action: 'preview', licenseId: 'license-one' }, id);
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.equal((await call('/api/settings/luna', undefined, id)).body.data.enabled, false);
  for (const [scope, global, expected] of [['acct_' + 'f'.repeat(32), '0', 403], ['acct_' + 'f'.repeat(32), '1', 403], ['', '1', 503], ['*', '1', 503], [undefined, '0', 503]]) {
    assert.equal((await call('/api/session', undefined, scope, global)).body.data.communityAvailable, false, JSON.stringify({ scope, global }));
    for (const path of [route, route + '/summary', route + '/audience']) assert.equal((await call(path, undefined, scope, global)).status, expected);
    assert.equal((await call(route, { action: 'preview', licenseId: 'license-one' }, scope, global)).status, expected);
  }
  await db.prepare('DELETE FROM sessions WHERE account_id=?').bind(id).run();
  assert.equal((await call(route, undefined, id)).status, 401, 'warm workerd cache cannot bypass durable revocation');
});

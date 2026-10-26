import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Miniflare,convertV4MiniflareOptions } from 'miniflare';
import { runMigrationStatements } from './storage/migration-fixtures.mjs';

test('bulk workerd: real D1 atomic batch begin, response HMAC, encrypted stock, no real egress', {timeout:30000},async t=>{
  const root=fileURLToPath(new URL('../',import.meta.url));
  const source=`
    import {createLicensePass} from './server/license-pass.mjs';
    import {createD1LicensePassStore} from './server/storage/d1-license-pass-store.mjs';
    const tenantId='acct_workerd_bulk_fixture',wallet='0x'+'a'.repeat(40),subjectId='owner-workerd-bulk';
    const now=Date.parse('2026-10-01T00:00:00.000Z'),stamp=new Date(now).toISOString();
    const session={tenantId,subjectId,walletAddress:wallet,accessToken:'synthetic-no-egress'};
    const rows=Array.from({length:3},(_,i)=>({id:'synthetic-workerd-'+i,ownerWalletAddress:wallet,isBound:false,isLeased:false,
      flagged:false,inTransit:false,leaseFrom:null,leaseTo:null,deviceId:null,activationStartAt:null,activationEndAt:null}));
    const leases=new Map();let calls=0;
    const settings={licenseLeaseDefaultSharePercentage:45,licenseLeaseDefaultDurationMonths:12,licenseLeaseDefaultMinUptimePercentage:55,licenseMarketplaceOn:false};
    const owner={subjectId,walletAddress:wallet};
    export default {async fetch(request,env){
      const store=createD1LicensePassStore({db:env.DB,storageKey:'5b'.repeat(32)});
      const feature=createLicensePass({store,now:()=>now,env:{NODEHUB_LICENSE_PASS_BULK_TENANTS:tenantId,NODEHUB_LICENSE_PASS_SCALABLE_ENABLED:'1',
        NODEHUB_LICENSE_PASS_ISSUING:'1',UNETWORK_LIVE_MUTATIONS:'1',NODEHUB_LICENSE_PASS_EXISTING_CODES_ONLY:'0',NODEHUB_GROK_LICENSE_PASS_READY_POOL:'1'},
        sessions:{requireSession:async()=>session},providerSessionForTenant:async()=>session,resolveTenantOwner:async()=>({tenantId,...owner}),
        readOwnedLicenses:async(_s,ids)=>rows.filter(r=>ids.includes(r.id)),
        readWalletPassOptions:async()=>({owner,groups:[],walletSettings:settings}),
        readWalletInventory:async()=>({owner,groups:[],walletSettings:settings,snapshot:{state:'ready',licenses:rows,coverage:{state:'complete',indexedCount:3,providerTotal:3,indexedAt:stamp}}}),
        validateWalletSelection:async(_s,{licenseId})=>({owner,target:rows.find(r=>r.id===licenseId),groups:[],walletSettings:settings}),
        readLeaseCode:async(_s,id)=>leases.get(id)??null,
        readPublishedInventory:async()=>({generation:1,licenseIds:rows.map(r=>r.id)}),
        writeGate:()=>({enabled:true}),
        request:async(path,{body})=>{
          if(path!=='/rest/v1/rpc/licenses_bulk_create_license_leases')throw Error('UNEXPECTED_PROVIDER_WRITE');
          calls++;return body.license_ids.map(id=>{
            const leaseCode='SYNTHETIC-WORKERD-CODE-'+id,endAt='2027-10-01T00:00:00.000Z';
            leases.set(id,{licenseId:id,leaseCode,startAt:stamp,endAt,sharePercentage:body.sharePercentage,minUptimePercentage:body.minUptimePercentage});
            Object.assign(rows.find(r=>r.id===id),{leaseFrom:stamp,leaseTo:endAt,leaseSettings:{sharePercentage:body.sharePercentage,
              durationMonths:body.durationMonths,minUptimePercentage:body.minUptimePercentage,marketplaceOn:body.marketplaceOn}});
            return {license_id:id,success:true,lease_id:leaseCode,error:null};
          });
        }});
      const created=(await feature.ownerPassUpdate({tenantId},{action:'wallet-create',name:'Workerd bulk fixture',explicitOptIn:true,inventoryLimit:3,
        policy:{hardLimit:0,allowedOrigins:['https://fixture.invalid'],passExpiresAt:null}})).data;
      const published=(await feature.ownerPassUpdate({tenantId},{action:'publish',widgetId:created.widget.widgetId,expectedRevision:created.widget.revision})).data;
      const opened=(await feature.ownerPassUpdate({tenantId},{action:'open',widgetId:published.widget.widgetId,expectedRevision:published.widget.revision})).data;
      await feature.ownerPassUpdate({tenantId},{action:'refresh-pool',widgetId:opened.widget.widgetId,expectedRevision:opened.widget.revision});
      await feature.setReadyLeaseLimitAutomation({tenantId,widgetName:opened.widget.name,readyLeaseLimit:25,expectedRevision:opened.widget.revision});
      const result=await feature.replenishReadyLeases({maxCreates:3});
      const ops=(await env.DB.prepare('SELECT state,batch_size,provider_outcome,response_code_hmac,egress_at FROM license_pass_ready_operations').all()).results;
      const stock=(await env.DB.prepare('SELECT lease_code FROM license_pass_ready_leases').all()).results;
      return Response.json({result,calls,ops,stock});
    }};`;
  const bundled=await build({stdin:{contents:source,resolveDir:root},bundle:true,write:false,format:'esm',platform:'node',external:['node:*']});
  const mf=new Miniflare(convertV4MiniflareOptions({name:'bulk-prepared-fixture',script:bundled.outputFiles[0].text,modules:true,
    compatibilityDate:'2026-09-14',compatibilityFlags:['nodejs_compat'],d1Databases:['DB'],
    outboundService:()=>assert.fail('Real provider egress is prohibited in this fixture')}));
  t.after(()=>mf.dispose());
  const db=await mf.getD1Database('DB');
  await runMigrationStatements(db);
  const response=await mf.dispatchFetch('https://local.invalid');
  assert.equal(response.status,200);
  const data=await response.json();
  assert.equal(data.result.created,3);
  assert.equal(data.calls,1);
  assert.equal(data.ops.length,3);
  assert.ok(data.ops.every(x=>x.state==='ready' && x.batch_size===3 && x.provider_outcome==='success' && x.egress_at && /^[0-9a-f]{64}$/.test(x.response_code_hmac)));
  assert.equal(data.stock.length,3);
  assert.ok(data.stock.every(x=>x.lease_code.startsWith('v1.') && !x.lease_code.includes('SYNTHETIC')));
});

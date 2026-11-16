import assert from 'node:assert/strict';
import test from 'node:test';
import { d1ReadyHarness,openWalletPass,SITE } from './test-fixtures/license-pass-burst.mjs';
import { buildBulkLeaseBody,classifyBulkResponse,classifyBulkEndResponse,assertFreshBulkTarget } from './license-pass-bulk.mjs';
import { createLiveData } from './live-data.mjs';

const TENANT='acct_synthetic_pilot';
async function setup(t,options={}) {
  t.mock.method(console,'log',()=>{});
  const h=d1ReadyHarness({...options,licenseCount:options.licenseCount??8,envPatch:{NODEHUB_LICENSE_PASS_BULK_TENANTS:TENANT,...options.envPatch}});
  t.after(h.close);
  const pass=await openWalletPass(h.feature,{tenantId:h.tenantId,inventoryLimit:h.rows.size});
  await h.feature.setReadyLeaseLimitAutomation({tenantId:h.tenantId,widgetName:pass.widget.name,readyLeaseLimit:options.readyLimit??25,expectedRevision:pass.widget.revision});
  const fill=(maxCreates=3)=>h.feature.replenishReadyLeases({maxCreates,tenantId:h.tenantId,widgetId:pass.widget.widgetId});
  const ops=()=>h.db.prepare('SELECT * FROM license_pass_ready_operations ORDER BY license_id').all().then(x=>x.results);
  return {h,pass,fill,ops};
}

test('bulk D1: one RPC prepares three, preserves gates, encrypts codes and atomically assigns exact stock',async t=>{
  const {h,pass,fill,ops}=await setup(t);
  const result=await fill();
  assert.equal(result.created,3);
  assert.equal(h.metrics.bulkCalls,1);
  assert.equal(h.metrics.createAttempts,3);
  assert.equal(h.metrics.settings,0);
  const records=await ops();
  assert.equal(new Set(records.map(x=>x.batch_id)).size,1);
  assert.ok(records.every(x=>x.state==='ready' && x.batch_size===3 && x.egress_at && x.provider_outcome==='success' && /^[0-9a-f]{64}$/.test(x.response_code_hmac)));
  const stored=(await h.db.prepare('SELECT lease_code FROM license_pass_ready_leases').all()).results;
  assert.equal(stored.length,3);
  assert.ok(!JSON.stringify(stored).includes('SYNTHETIC-CODE'));
  h.resetMetrics();
  const key='bulk-prepared-request-fixture',email='bulk@example.com';
  const config=await h.store.readConfigByWidget(pass.widget.widgetId);
  h.admissions.set(key,{email,tokenHash:config.tokenHash,tenantId:h.tenantId,widgetId:pass.widget.widgetId});
  const outcomes=await Promise.all(Array.from({length:20},()=>h.newIsolate().request({widgetId:pass.widget.widgetId,token:pass.token,requestKey:key,email},{origin:SITE,clientKey:'bulk-fixture'})));
  assert.equal(new Set(outcomes.map(x=>x.data.leaseCode)).size,1);
  assert.equal(h.metrics.bulkCalls,0);
  assert.equal(h.metrics.createAttempts,0);
});

test('bulk D1: partial HTTP200 errors preserve successes and cooldown only explicit errors',async t=>{
  const {h,fill,ops}=await setup(t,{licenseCount:3,failLicenseIds:new Set(['synthetic-1'])});
  assert.equal((await fill()).created,2);
  const records=await ops();
  assert.equal(records.filter(x=>x.state==='ready').length,2);
  assert.equal(records.find(x=>x.license_id==='synthetic-1').state,'rejected');
  assert.equal((await h.db.prepare('SELECT COUNT(*) AS n FROM license_pass_ready_create_cooldown').first()).n,1);
});

for(const fault of ['missing','timeout','duplicate','wrongCode','duration','oldWindow','futureWindow']) test(`bulk D1: ${fault} remains fenced and never retries mutation`,async t=>{
  const faults={};
  if(fault==='timeout') faults.bulkError='PROVIDER_TIMEOUT';
  if(fault==='missing') faults.bulkResponse=r=>r.slice(1);
  if(fault==='duplicate') faults.bulkResponse=r=>[r[0],r[0],r[2]];
  if(fault==='wrongCode') faults.bulkResponse=r=>r.map(x=>({...x,lease_id:'SYNTHETIC-WRONG-CODE'}));
  if(['duration','oldWindow','futureWindow'].includes(fault)) faults.bulkResponse=(r,leases)=>{
    for(const lease of leases.values()) {
      if(fault==='duration') lease.endAt=new Date(Date.parse(lease.startAt)+60*86400000).toISOString();
      if(fault==='oldWindow') lease.startAt=new Date(Date.parse(lease.startAt)-86400000).toISOString();
      if(fault==='futureWindow') lease.startAt=new Date(Date.parse(lease.startAt)+60000).toISOString();
    }
    return r;
  };
  const {h,fill,ops}=await setup(t,{licenseCount:3,faults});
  const result=await fill();
  assert.equal(result.created,fault==='missing'?2:0);
  const before=await ops();
  assert.ok(before.some(x=>x.state==='uncertain'));
  assert.equal((await h.db.prepare('SELECT COUNT(*) AS n FROM license_pass_ready_create_cooldown').first()).n,0);
  h.advance(6*60_000);
  await fill(0);
  await fill();
  assert.equal(h.metrics.bulkCalls,1);
  assert.equal(h.metrics.createAttempts,3);
  assert.ok((await ops()).some(x=>x.state==='uncertain'));
});

test('bulk D1: stored response fingerprint recovers after unavailable readback without a second write',async t=>{
  const faults={readback:true};
  const {h,fill,ops}=await setup(t,{licenseCount:3,faults});
  assert.equal((await fill()).created,0);
  assert.equal(h.metrics.bulkCalls,1);
  faults.readback=false; h.advance(6*60_000);
  await fill(0); await fill(0);
  assert.ok((await ops()).every(x=>x.state==='ready'));
  assert.equal(h.metrics.bulkCalls,1);
});

test('bulk D1: config change during egress leaves all rows fenced, with no ready stock',async t=>{
  const faults={}; const {h,fill,ops,pass}=await setup(t,{licenseCount:3,faults});
  faults.beforeBulk=async()=>{await h.db.prepare('UPDATE license_pass_definitions SET revision=revision+1 WHERE widget_id=?').bind(pass.widget.widgetId).run();};
  assert.equal((await fill()).created,0);
  assert.ok((await ops()).every(x=>x.state==='uncertain'));
  assert.equal(h.metrics.bulkCalls,1);
});

test('bulk D1: marketplace/default readback disagreement stays uncertain',async t=>{
  const faults={};const {h,fill,ops}=await setup(t,{licenseCount:3,faults});
  faults.bulkResponse=r=>{for(const row of h.rows.values())row.leaseSettings.marketplaceOn=true;return r;};
  assert.equal((await fill()).created,0);
  assert.ok((await ops()).every(x=>x.state==='uncertain'));
});

test('bulk D1: a 429 stops this producer run and keeps all dispatched licenses fenced',async t=>{
  const {h,fill,ops}=await setup(t,{faults:{bulkError:'PROVIDER_HTTP_429'}});
  const result=await fill(4);
  assert.equal(result.limited,true);
  assert.equal(result.created,0);
  assert.equal(h.metrics.bulkCalls,1);
  assert.ok((await ops()).every(x=>x.state==='uncertain'));
});

test('bulk D1: device binding during creation prevents publishing any affected code',async t=>{
  const faults={}; const {h,fill,ops}=await setup(t,{licenseCount:3,faults});
  faults.bulkResponse=r=>{for(const row of h.rows.values())Object.assign(row,{isBound:true,deviceId:'synthetic-device'});return r;};
  assert.equal((await fill()).created,0);
  assert.ok((await ops()).every(x=>x.state==='uncertain'));
});

test('bulk D1: a response HMAC cannot be moved to another operation',async t=>{
  const faults={readback:true}; const {h,fill,ops}=await setup(t,{licenseCount:3,faults});
  await fill();const rows=await ops();
  await h.db.prepare('UPDATE license_pass_ready_operations SET response_code_hmac=? WHERE operation_id=?').bind(rows[0].response_code_hmac,rows[1].operation_id).run();
  faults.readback=false;h.advance(6*60_000);await fill(0);await fill(0);
  assert.equal((await ops()).find(x=>x.operation_id===rows[1].operation_id).state,'uncertain');
  assert.equal(h.metrics.bulkCalls,1);
});

test('bulk D1: delayed preflight cannot evade the dispatch budget, and lock starts at egress',async t=>{
  const faults={readback:true};const {h,fill,ops}=await setup(t,{faults,licenseCount:8});
  faults.beforeReadLease=(_id,metrics)=>{if(metrics.readbacks===3)h.advance(50_000);};
  await fill();const first=await ops();
  assert.equal(first.length,3);
  assert.ok(first.every(x=>Date.parse(x.expires_at)-Date.parse(x.egress_at)===5*60_000));
  h.advance(11_000);
  await fill();
  assert.equal(h.metrics.bulkCalls,1,'all three earlier sends still count even though their reservations are older than a minute');
});

test('bulk D1: current published historical windows are excluded before provider preflight',async t=>{
  const tenantId='acct_'+'b'.repeat(32);
  const {h,fill}=await setup(t,{tenantId,envPatch:{NODEHUB_LICENSE_PASS_BULK_TENANTS:tenantId},licenseCount:3});
  await h.db.prepare('INSERT INTO early_match_snapshots(tenant_id,published_generation,published_at,updated_at) VALUES(?,1,?,?)').bind(tenantId,h.now(),h.now()).run();
  await h.db.prepare("INSERT INTO early_match_license_rows(tenant_id,generation,license_id,is_leased,lease_from) VALUES(?,1,'synthetic-0',0,'2025-01-01T00:00:00Z')").bind(tenantId).run();
  assert.equal((await fill()).created,2);
  assert.ok(!h.creates.includes('synthetic-0'));
});

test('bulk D1: missing responses remain fenced without repeated provider recovery reads',async t=>{
  const {h,fill,ops}=await setup(t,{licenseCount:3,faults:{bulkResponse:()=>[]}});
  await fill();h.resetMetrics();h.advance(6*60_000);
  await fill(0);await fill(0);
  assert.equal(h.metrics.readbacks,0);
  assert.equal(h.metrics.bulkCalls,0);
  assert.ok((await ops()).every(x=>x.state==='uncertain'));
});

test('bulk D1: concurrent isolates respect one in-flight bulk call and four licenses per minute',async t=>{
  const {h,fill}=await setup(t,{providerDelayMs:5});
  await Promise.all(Array.from({length:8},()=>h.newIsolate().replenishReadyLeases({maxCreates:3})));
  assert.ok(h.metrics.createAttempts<=4);
  await fill(); assert.ok(h.metrics.createAttempts<=4);
});

test('bulk D1: a second batch cannot dispatch while the first RPC is in flight',async t=>{
  let release,entered;
  const barrier=new Promise(resolve=>{release=resolve;}),started=new Promise(resolve=>{entered=resolve;});
  const faults={beforeBulk:async()=>{entered();await barrier;}};
  const {h,fill}=await setup(t,{faults,licenseCount:8});
  const first=fill(2);await started;
  try {
    const second=await h.newIsolate().replenishReadyLeases({maxCreates:2});
    assert.equal(second.created,0);
    assert.equal(second.blocked,true);
    assert.equal(h.metrics.bulkCalls,1);
  } finally {release();}
  assert.equal((await first).created,2);
  assert.equal(h.metrics.bulkCalls,1);
});

test('bulk D1: existing codes and old windows are never overwritten',async t=>{
  const {h,fill}=await setup(t,{licenseCount:3,rowsPatch:rows=>{rows.get('synthetic-1').leaseFrom='2025-01-01T00:00:00Z';}});
  h.leases.set('synthetic-0',{leaseCode:'SYNTHETIC-EXTERNAL-CODE',endAt:'2027-01-01T00:00:00Z'});
  assert.equal((await fill()).created,1);
  assert.equal(h.metrics.createAttempts,1);
  assert.deepEqual(h.creates,['synthetic-2']);
  assert.equal(h.leases.get('synthetic-0').leaseCode,'SYNTHETIC-EXTERNAL-CODE');
});

for(const flag of ['NODEHUB_LICENSE_PASS_WRITES_FROZEN','NODEHUB_LICENSE_PASS_ISSUING','UNETWORK_LIVE_MUTATIONS']) test(`bulk D1: ${flag} still gates egress`,async t=>{
  const {h,fill}=await setup(t);
  h.env[flag]=flag==='NODEHUB_LICENSE_PASS_WRITES_FROZEN'?'1':'0';
  await fill(); assert.equal(h.metrics.bulkCalls,0);
});

test('bulk contract: exact default keys, bounded IDs, and duplicate code rejection',()=>{
  const payload=buildBulkLeaseBody(['a','b','c'],{sharePercentage:45,minUptimePercentage:55,durationMonths:12,marketplaceOn:false});
  assert.deepEqual(payload,{license_ids:['a','b','c'],sharePercentage:45,minUptimePercentage:55,durationMonths:12,leaseDefaultSharePercentage:45,leaseDefaultMinUptimePercentage:55,leaseDefaultDurationMonths:12,marketplaceOn:false});
  assert.throws(()=>buildBulkLeaseBody(['a','a'],{}));
  assert.ok(classifyBulkResponse([{license_id:'a',success:true,lease_id:'same',error:null},{license_id:'b',success:true,lease_id:'same',error:null}],['a','b']).every(x=>x.outcome==='unknown'));
});

test('bulk create response classifies mixed and absent results independently',()=>{
  const ids=['a','b','c'];
  const rows=classifyBulkResponse([
    {license_id:'b',success:false,lease_id:null,error:'rejected'},
    {license_id:'a',success:true,lease_id:'synthetic-code',error:null},
  ],ids);
  assert.deepEqual(rows.map(row=>row.outcome),['success','error','missing']);
  assert.equal(rows[0].code,'synthetic-code');
  assert.equal(rows[1].code,null);
  assert.equal(rows[2].code,null);
  assert.deepEqual(classifyBulkResponse(null,ids).map(row=>row.outcome),['unknown','unknown','unknown']);
});

test('bulk end classifies mixed, missing, null and malformed responses conservatively',()=>{
  const ids=['a','b','c'];
  assert.deepEqual(classifyBulkEndResponse([{license_id:'a',success:true,error:null},{license_id:'b',success:false,error:'rejected'}],ids).map(row=>row.outcome),['success','error','missing']);
  assert.deepEqual(classifyBulkEndResponse(null,ids).map(row=>row.outcome),['unknown','unknown','unknown']);
  assert.deepEqual(classifyBulkEndResponse([{license_id:'a',success:true},{license_id:'a',success:true}],ids).map(row=>row.outcome),['unknown','unknown','unknown']);
});

test('bulk provider projection retains official point-row settings, windows and device facts with membership fallback',async()=>{
  const session={subjectId:'synthetic-owner',walletAddress:'0x'+'a'.repeat(40),accessToken:'synthetic'};
  const row={id:'synthetic-point',ownerWalletAddress:session.walletAddress,flagged:false,inTransit:false,
    leaseFrom:null,leaseTo:null,deviceId:null,activationStartAt:null,activationEndAt:null,
    settings:{leaseDefaultSharePercentage:45,leaseDefaultDurationMonths:12,leaseDefaultMinUptimePercentage:55,marketplaceOn:false}};
  const live=createLiveData({request:async path=>{
    if(path.endsWith('licenses_get_licenses'))return [row];
    if(path.endsWith('licenses_get_all_ids'))return [{id:row.id,alias:null,attested:null,isBound:false,isLeased:false,flagged:false,inTransit:false}];
    throw Error('UNEXPECTED_FIXTURE_READ');
  }});
  const read=()=>live.validateLicensePassSelection(session,{licenseId:row.id,ownerWalletAddress:session.walletAddress,includeWalletSettings:false});
  const target=(await read()).target;
  assert.deepEqual(target.leaseSettings,{sharePercentage:45,durationMonths:12,minUptimePercentage:55,marketplaceOn:false});
  assert.doesNotThrow(()=>assertFreshBulkTarget(target,row.id,session.walletAddress));
  row.leaseFrom='2025-01-01T00:00:00Z';row.deviceId='synthetic-bound-device';
  const changed=(await read()).target;
  assert.equal(changed.leaseFrom,row.leaseFrom);assert.equal(changed.deviceId,row.deviceId);
  assert.throws(()=>assertFreshBulkTarget(changed,row.id,session.walletAddress));
});

test('bulk D1: incomplete 0053 schema blocks without falling back to single creates',async t=>{
  const {h,fill}=await setup(t);
  h.db.exec('ALTER TABLE license_pass_ready_operations DROP COLUMN response_code_hmac');
  const result=await fill();
  assert.equal(result.blocked,true);
  assert.equal(result.reason,'LICENSE_PASS_BULK_SCHEMA_REQUIRED');
  assert.equal(h.metrics.createAttempts,0);
});

test('bulk D1: allowlist off keeps the existing producer, not a second bulk lane',async t=>{
  const {h,fill}=await setup(t,{envPatch:{NODEHUB_LICENSE_PASS_BULK_TENANTS:''}});
  assert.equal((await fill()).created,2);
  assert.equal(h.metrics.bulkCalls,0);
  assert.equal(h.metrics.createAttempts,2);
});

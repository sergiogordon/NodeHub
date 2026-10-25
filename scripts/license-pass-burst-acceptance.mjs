/** Isolated real Worker HTTP + ephemeral D1; no provider egress is permitted. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
import { CCV_ADMISSION_URL } from '../server/license-pass-admission.mjs';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { createD1TenantDirectory } from '../server/storage/d1-tenant-store.mjs';
import { runMigrationStatements } from '../server/storage/migration-fixtures.mjs';
import { d1ReadyHarness, openWalletPass, SITE, START } from '../server/test-fixtures/license-pass-burst.mjs';

const STORAGE_KEY = '5b'.repeat(32); // Synthetic local encryption key only.
const bundled = await build({ entryPoints: ['server/cloudflare-worker.mjs'], bundle: true, write: false, format: 'esm', platform: 'node', external: ['node:*', 'cloudflare:workers'] });
const report = { scope: 'Local actual Worker HTTP and Workerd D1, synthetic stock and durable-admission attestor fixture; all provider egress denied', scenarios: [] };
const usedPorts = new Set();
async function startFixture(workerOptions, workerNames) {
  // Reserve the proxy port as well as every direct port, keeping all sockets
  // held until the entire set is allocated. Never fall back to shared8787.
  for (let attempt = 0; attempt < 3; attempt++) {
    const servers = [], ports = [];
    try {
      while (ports.length <= workerNames.length) {
        const server = createServer();
        await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
        const port = server.address().port;
        if (usedPorts.has(port)) { await new Promise(resolve=>server.close(resolve)); continue; }
        usedPorts.add(port); servers.push(server); ports.push(port);
      }
    } finally { await Promise.all(servers.map(server=>new Promise(resolve=>server.close(resolve)))); }
    const mf = new Miniflare(convertV4MiniflareOptions({host:'127.0.0.1',port:ports[0],cf:false,
      workers:workerNames.map((name,index)=>({...workerOptions,name,
        bindings:{...workerOptions.bindings,UNETWORK_ALLOWED_ORIGINS:`http://127.0.0.1:${ports[index+1]}`},
        d1Databases:{DB:'synthetic-shared-burst-db'},unsafeDirectSockets:[{host:'127.0.0.1',port:ports[index+1],proxy:false}]}))}));
    try {
      const db = await mf.getD1Database('DB',workerNames[0]);
      const directURLs = await Promise.all(workerNames.map(name=>mf.unsafeGetDirectURL(name)));
      return {mf,db,directURLs,startupRetries:attempt};
    } catch(error) {
      await mf.dispose();
      // Only retry a local bind race before any database setup or test traffic.
      if(error?.code !== 'ERR_ADDRESS_IN_USE' || attempt === 2) throw error;
    }
  }
}
for (const scenario of [{mode:'0',kind:'admitted'},{mode:'1',kind:'admitted'},{mode:'0',kind:'admitted-fleet'},{mode:'0',kind:'invented'},{mode:'0',kind:'attestor-outage'},{mode:'0',kind:'foreign-widget'},{mode:'0',kind:'proof-abuse-isolation'}]) {
  const {mode,kind}=scenario;
  let outboundAttempts = 0, admissionChecks = 0, currentTokenHash = null;
  const accepted = new Map();
  const workerOptions = { modules: true, script: bundled.outputFiles[0].text,
    compatibilityDate: '2026-09-14', compatibilityFlags: ['nodejs_compat'], cf: false,
    d1Databases: ['DB'], d1Persist: false,
    serviceBindings: { ASSETS: () => new Response('<html></html>', { headers: { 'content-type': 'text/html' } }) },
    outboundService: async request => {
      if (request.url === CCV_ADMISSION_URL && request.method === 'POST') {
        admissionChecks++;
        if (kind === 'attestor-outage') return new Response(null,{status:503});
        const demand = await request.json();
        const admitted = accepted.get(demand.requestKey) === demand.email;
        return Response.json({version:1,admitted, ...(admitted ? {widgetTokenHash:kind==='foreign-widget'?'b'.repeat(64):currentTokenHash} : {})});
      }
      outboundAttempts++;
      return new Response('SYNTHETIC_EGRESS_DENIED', {status:503});
    },
    bindings: { NODE_ENV: 'development', NODEHUB_DEPLOYMENT: 'cloudflare-workers', NODEHUB_STORAGE_KEY: STORAGE_KEY,
      BFF_MODE: 'live', SUPPORT_KNOWLEDGE_TEXT_ONLY: '1',
      NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: '1', NODEHUB_LICENSE_PASS_ISSUING: '1', UNETWORK_LIVE_MUTATIONS: '1',
      NODEHUB_LICENSE_PASS_EXISTING_CODES_ONLY: mode, NODEHUB_GROK_LICENSE_PASS_READY_POOL: '1' },
  };
  const fleetSize=kind==='admitted-fleet'?5:1;
  const workerNames=Array.from({length:fleetSize},(_,i)=>`license-pass-fixture-${i}`);
  const {mf,db,directURLs,startupRetries} = await startFixture(workerOptions,workerNames);
  try {
    assert.ok(directURLs.every(url=>url.hostname==='127.0.0.1'),'all direct test sockets remain loopback-only');
    await runMigrationStatements(db);
    const directory = createD1TenantDirectory({ db, storageKey: STORAGE_KEY });
    await directory.hydrate();
    const ownerWallet = `0x${'a'.repeat(40)}`;
    const tenant = directory.provisionForIdentity({ subjectId: 'owner-synthetic-worker', walletAddress: ownerWallet });
    await directory.flush();
    const h = d1ReadyHarness({ licenseCount: 50, tenantId: tenant.accountId, ownerSubjectId: 'owner-synthetic-worker', ownerWallet,
      dbOverride: { prepare: db.prepare.bind(db), batch: db.batch.bind(db), exec() {}, close() {} } });
    h.advance(Date.now() - START);
    const pass = await openWalletPass(h.feature, { tenantId: tenant.accountId, inventoryLimit: 50 });
    await h.feature.setReadyLeaseLimitAutomation({ tenantId: tenant.accountId, widgetName: pass.widget.name, readyLeaseLimit: 50, expectedRevision: pass.widget.revision });
    const entries = await h.store.listPool(tenant.accountId, { widgetId: pass.widget.widgetId, limit: 1000 });
    for (const entry of entries) assert.equal(await h.store.importReadyLease({ tenantId: tenant.accountId, widgetId: pass.widget.widgetId, entryId: entry.entryId, licenseId: entry.licenseId,
      leaseCode: `SYNTHETIC-WORKER-STOCK-${entry.licenseId}`, leaseStartAt: new Date(h.now()).toISOString(), leaseEndAt: new Date(h.now()+365.25*86400000).toISOString(),
      sharePercentage: 45, minUptimePercentage: 50, durationMonths: 12, marketplaceOn: false, verifiedAt: new Date(h.now()).toISOString() }), true);
    currentTokenHash=createHash('sha256').update(pass.token).digest('hex');
    const requestKey = i=>`00000000-0000-4000-8000-${String(i+1).padStart(12,'0')}`;
    if (kind !== 'invented') for(let i=0;i<50;i++) accepted.set(requestKey(i),`synthetic-${i}@example.com`);
    let deniedAttackRequests = 0, attackAdmissionChecks = 0;
    if (kind === 'proof-abuse-isolation') {
      // Bound local concurrency and account for real clock window boundaries;
      // this is not a provider or live load test.
      const attackStartedAt=Date.now();
      for (let offset=0;offset<500;offset+=25) await Promise.all(Array.from({length:25},async(_,index)=>{
        const i=offset+index;
        const response=await fetch(new URL('/api/public/license-pass/request',directURLs[0]),{method:'POST',headers:{'content-type':'application/json',origin:SITE,'cf-connecting-ip':'192.0.2.99'},
          body:JSON.stringify({widgetId:pass.widget.widgetId,token:pass.token,requestKey:requestKey(i+1000),email:`attack-${i}@example.com`})});
        const value=await response.json();
        assert.ok(response.status===403 && value.error?.code==='LICENSE_PASS_ADMISSION_REQUIRED' || response.status===429 && value.error?.code==='LICENSE_PASS_RATE_LIMITED');
        deniedAttackRequests++;
      }));
      attackAdmissionChecks=admissionChecks;
      const minuteWindows=Math.floor(Date.now()/60000)-Math.floor(attackStartedAt/60000)+1;
      assert.ok(attackAdmissionChecks<=120*minuteWindows,'one client cannot dispatch more than its minute proof quota');
      assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM license_pass_ready_leases WHERE state='ready'").first()).n,50);
    }
    const timings = [], statuses = {}, errors = {};
    const started = performance.now();
    const responses = await Promise.all(Array.from({ length: 50 }, async (_, i) => {
      const begin = performance.now();
      const response = await fetch(new URL('/api/public/license-pass/request',directURLs[i%fleetSize]), { method: 'POST', headers: { 'content-type':'application/json', origin: SITE, 'cf-connecting-ip':'192.0.2.1' },
        body: JSON.stringify({ widgetId: pass.widget.widgetId, token: pass.token, requestKey: requestKey(i), email: `synthetic-${i}@example.com` }) });
      const raw = await response.text();
      assert.ok(response.headers.get('content-type')?.includes('application/json'),JSON.stringify({status:response.status,kind,body:raw.slice(0,120)}));
      const body = JSON.parse(raw); timings.push(performance.now()-begin);
      statuses[response.status] = (statuses[response.status]??0)+1;
      if (body.error) errors[body.error.code] = (errors[body.error.code]??0)+1;
      return { status: response.status, body };
    }));
    timings.sort((a,b)=>a-b);
    const row = { mode, kind, workerIsolates:fleetSize, startupRetries, deniedAttackRequests, attackAdmissionChecks, statuses, errors, uniqueCodes: new Set(responses.filter(r=>r.status===200).map(r=>r.body.data.leaseCode)).size,
      elapsedMs: Math.round(performance.now()-started), p50Ms: Math.round(timings[24]), p95Ms: Math.round(timings[47]), maxMs: Math.round(timings[49]), providerEgressAttempts:outboundAttempts, admissionChecks };
    report.scenarios.push(row);
    const success = kind === 'admitted' || kind === 'admitted-fleet' || kind === 'proof-abuse-isolation';
    assert.deepEqual(statuses, success ? {200:50} : {403:50}, JSON.stringify(row));
    assert.equal(row.uniqueCodes, success ? 50 : 0);
    assert.equal(admissionChecks,50+attackAdmissionChecks);
    assert.equal(outboundAttempts,0);
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM license_pass_allocations WHERE state='issued'").first()).n, success ? 50 : 0);
    if (!success) assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM license_pass_ready_leases WHERE state='ready'").first()).n,50);
  } finally { await mf.dispose(); }
}
console.log(JSON.stringify(report, null, 2));

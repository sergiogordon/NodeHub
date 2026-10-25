/** Isolated real Worker HTTP + ephemeral D1; no provider egress is permitted. */
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { createD1TenantDirectory } from '../server/storage/d1-tenant-store.mjs';
import { runMigrationStatements } from '../server/storage/migration-fixtures.mjs';
import { d1ReadyHarness, openWalletPass, SITE, START } from '../server/test-fixtures/license-pass-burst.mjs';

const STORAGE_KEY = '5b'.repeat(32); // Synthetic local encryption key only.
const origin = 'http://127.0.0.1:8787';
const bundled = await build({ entryPoints: ['server/cloudflare-worker.mjs'], bundle: true, write: false, format: 'esm', platform: 'node', external: ['node:*', 'cloudflare:workers'] });
const report = { scope: 'Local actual Worker HTTP and Workerd D1, synthetic stock, all outbound requests denied', scenarios: [] };
for (const mode of ['0','1']) {
  let outboundAttempts = 0;
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: bundled.outputFiles[0].text,
    compatibilityDate: '2026-09-14', compatibilityFlags: ['nodejs_compat'], cf: false,
    d1Databases: ['DB'], d1Persist: false,
    serviceBindings: { ASSETS: () => new Response('<html></html>', { headers: { 'content-type': 'text/html' } }) },
    outboundService: () => { outboundAttempts++; return new Response('SYNTHETIC_EGRESS_DENIED', { status: 503 }); },
    bindings: { NODE_ENV: 'development', NODEHUB_DEPLOYMENT: 'cloudflare-workers', NODEHUB_STORAGE_KEY: STORAGE_KEY,
      BFF_MODE: 'live', UNETWORK_ALLOWED_ORIGINS: origin, SUPPORT_KNOWLEDGE_TEXT_ONLY: '1',
      NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: '1', NODEHUB_LICENSE_PASS_ISSUING: '1', UNETWORK_LIVE_MUTATIONS: '1',
      NODEHUB_LICENSE_PASS_EXISTING_CODES_ONLY: mode, NODEHUB_GROK_LICENSE_PASS_READY_POOL: '1' },
  }));
  try {
    const db = await mf.getD1Database('DB');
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
    const timings = [], statuses = {}, errors = {};
    const started = performance.now();
    const responses = await Promise.all(Array.from({ length: 50 }, async (_, i) => {
      const begin = performance.now();
      const response = await mf.dispatchFetch(`${origin}/api/public/license-pass/request`, { method: 'POST', headers: { 'content-type':'application/json', origin: SITE, 'cf-connecting-ip':'192.0.2.1' },
        body: JSON.stringify({ widgetId: pass.widget.widgetId, token: pass.token, requestKey: `synthetic-worker-request-${i}`, email: `synthetic-${i}@example.com` }) });
      const body = await response.json(); timings.push(performance.now()-begin);
      statuses[response.status] = (statuses[response.status]??0)+1;
      if (body.error) errors[body.error.code] = (errors[body.error.code]??0)+1;
      return { status: response.status, body };
    }));
    timings.sort((a,b)=>a-b);
    const row = { mode, statuses, errors, uniqueCodes: new Set(responses.filter(r=>r.status===200).map(r=>r.body.data.leaseCode)).size,
      elapsedMs: Math.round(performance.now()-started), p50Ms: Math.round(timings[24]), p95Ms: Math.round(timings[47]), maxMs: Math.round(timings[49]), outboundAttempts };
    report.scenarios.push(row);
    assert.deepEqual(statuses, { 200: 50 }, JSON.stringify(row));
    assert.equal(row.uniqueCodes, 50);
    assert.equal(outboundAttempts, 0);
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM license_pass_allocations WHERE state='issued'").first()).n, 50);
  } finally { await mf.dispose(); }
}
console.log(JSON.stringify(report, null, 2));

import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyCCVAdmission } from './license-pass-admission.mjs';
import { hashLicensePassToken, LICENSE_PASS_READY_IDLE_DELAY_DEFAULT_SECONDS } from './license-pass.mjs';
import { d1ReadyHarness, openWalletPass, SITE } from './test-fixtures/license-pass-burst.mjs';

async function configure(h, limit = 50) {
  const pass = await openWalletPass(h.feature, { tenantId: h.tenantId, inventoryLimit: h.rows.size });
  await h.feature.setReadyLeaseLimitAutomation({ tenantId: h.tenantId, widgetName: pass.widget.name, readyLeaseLimit: limit, expectedRevision: pass.widget.revision });
  const config = await h.store.readConfigByWidget(pass.widget.widgetId);
  return { ...pass, widget: { ...pass.widget, revision: config.revision }, admit: (requestKey,email) => h.admissions.set(requestKey,{ email, tenantId:h.tenantId, widgetId:pass.widget.widgetId, tokenHash:config.tokenHash }) };
}

async function stock(h, pass, count) {
  const pool = await h.store.listPool(h.tenantId, { widgetId: pass.widget.widgetId, limit: 1000 });
  for (const entry of pool.slice(0, count)) {
    const lease = { licenseId: entry.licenseId, leaseCode: `SYNTHETIC-STOCK-${h.tenantId}-${entry.licenseId}`, startAt: new Date(h.now()).toISOString(), endAt: new Date(h.now() + 365.25 * 86400000).toISOString(), sharePercentage: 45, minUptimePercentage: 50 };
    h.leases.set(entry.licenseId, lease);
    assert.equal(await h.store.importReadyLease({ tenantId: h.tenantId, widgetId: pass.widget.widgetId, entryId: entry.entryId, licenseId: entry.licenseId, leaseCode: lease.leaseCode, leaseStartAt: lease.startAt, leaseEndAt: lease.endAt, sharePercentage: 45, minUptimePercentage: 50, durationMonths: 12, marketplaceOn: false, verifiedAt: new Date(h.now()).toISOString() }), true);
  }
}

function body(pass, index) {
  const requestKey = `burst-request-fixture-${index}`, email = `synthetic-${index}@example.com`;
  pass.admit(requestKey,email);
  return { widgetId: pass.widget.widgetId, token: pass.token, requestKey, email };
}
const options = { origin: SITE, clientKey: 'synthetic-ccv-shared-egress' };

function fixture(name, settings, run) {
  test(name, async t => {
    t.mock.method(console, 'log', () => {});
    const h = d1ReadyHarness(settings);
    t.after(h.close);
    const pass = await configure(h, settings.readyLimit ?? 50);
    await run(h, pass, t);
  });
}

for (const mode of ['0', '1']) fixture(`D1 burst: 50 distinct requests, 50 exact stock, shared egress, mode ${mode}`, { licenseCount: 50, envPatch: { NODEHUB_LICENSE_PASS_EXISTING_CODES_ONLY: mode } }, async (h, pass) => {
  await stock(h, pass, 50);
  h.resetMetrics();
  const results = await Promise.all(Array.from({ length: 50 }, (_, i) => h.newFeature().request(body(pass, i), options)));
  assert.equal(new Set(results.map(result => result.data.leaseCode)).size, 50);
  assert.equal(h.metrics.settings, 0);
  assert.equal(h.metrics.createAttempts, 0);
  assert.equal(h.metrics.readbacks, 0);
  assert.equal(h.metrics.targetReads, 0);
  assert.equal(h.metrics.sessions, 0);
  assert.equal((await h.db.prepare("SELECT COUNT(*) AS n FROM license_pass_allocations WHERE state='issued'").first()).n, 50);
  assert.equal(await h.store.countReadyLeases({ tenantId: h.tenantId, widgetId: pass.widget.widgetId, nowAt: new Date(h.now()).toISOString() }), 0);
});

fixture('D1 ready admission remains bounded across isolates sharing one address', { licenseCount: 50, envPatch: { NODEHUB_LICENSE_PASS_EXISTING_CODES_ONLY: '1' } }, async (h, pass) => {
  await stock(h, pass, 50);
  const results = await Promise.allSettled(Array.from({ length: 70 }, (_, i) => h.newFeature().request(body(pass, i), options)));
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 50);
  assert.equal(results.filter(result => result.status === 'rejected' && result.reason.code === 'LICENSE_PASS_RATE_LIMITED').length, 6);
  const rows = (await h.db.prepare('SELECT subject_hash, attempt_count, window_ms FROM license_pass_ready_admission').all()).results;
  assert.ok(rows.every(row => /^[0-9a-f]{64}$/.test(row.subject_hash)));
  assert.ok(!JSON.stringify(rows).includes(options.clientKey));
  assert.equal(h.metrics.createAttempts, 0);
});

fixture('D1 overlapping duplicates and later retries keep one stock assignment', { licenseCount: 50 }, async (h, pass) => {
  await stock(h, pass, 50);
  h.resetMetrics();
  const same = body(pass, 'same');
  const first = await Promise.all(Array.from({ length: 50 }, () => h.newFeature().request(same, options)));
  assert.equal(new Set(first.map(result => result.data.leaseCode)).size, 1);
  h.advance(2000);
  const replay = await h.newFeature().request(same, options);
  assert.deepEqual(replay.data, first[0].data);
  assert.equal((await h.db.prepare('SELECT COUNT(*) AS n FROM license_pass_reservations').first()).n, 1);
  assert.equal(h.metrics.createAttempts, 0);
});

fixture('D1 interrupted stock encryption/settlement resumes the same claim without provider access', { licenseCount: 1 }, async (h, pass) => {
  await stock(h, pass, 1);
  const batch = h.db.batch;
  let interrupted = false;
  h.db.batch = async statements => {
    if (!interrupted && statements[0]?.__sql.includes("UPDATE license_pass_reservations SET state = 'assigned'")) {
      interrupted = true;
      throw new Error('SYNTHETIC_INTERRUPTED_SETTLEMENT');
    }
    return batch(statements);
  };
  h.resetMetrics();
  await assert.rejects(() => h.feature.request(body(pass, 'interrupted'), options), /SYNTHETIC_INTERRUPTED_SETTLEMENT/);
  assert.equal(interrupted, true);
  h.db.batch = batch;
  const resumed = await h.newFeature().request(body(pass, 'interrupted'), options);
  assert.match(resumed.data.leaseCode, /^SYNTHETIC-STOCK-/);
  assert.equal((await h.db.prepare('SELECT COUNT(*) AS n FROM license_pass_reservations').first()).n, 1);
  assert.equal(h.metrics.createAttempts, 0);
  assert.equal(h.metrics.sessions, 0);
});

fixture('D1 expired stock inside the verification window is never assigned', { licenseCount: 1, envPatch: { NODEHUB_LICENSE_PASS_EXISTING_CODES_ONLY: '1' } }, async (h, pass) => {
  await stock(h, pass, 1);
  await h.db.prepare('UPDATE license_pass_ready_leases SET lease_end_at=?').bind(new Date(h.now() + 60000).toISOString()).run();
  h.advance(120000);
  await assert.rejects(() => h.feature.request(body(pass, 'expired'), options), { code: 'LICENSE_PASS_POOL_EMPTY' });
  assert.equal(await h.store.countReadyLeases({ tenantId: h.tenantId, widgetId: pass.widget.widgetId, nowAt: new Date(h.now()).toISOString() }), 0);
  assert.equal((await h.db.prepare('SELECT COUNT(*) AS n FROM license_pass_reservations').first()).n, 0);
});

fixture('D1 stale stock waits for read-only revalidation rather than creating a competing code', { licenseCount: 1 }, async (h, pass) => {
  await stock(h, pass, 1);
  h.advance(21 * 60000);
  h.resetMetrics();
  await assert.rejects(() => h.feature.request(body(pass, 'stale'), options), { code: 'LICENSE_PASS_BUSY' });
  assert.equal(h.metrics.createAttempts, 0);
  assert.equal((await h.db.prepare('SELECT COUNT(*) AS n FROM license_pass_reservations').first()).n, 0);
  await h.feature.replenishReadyLeases({ maxCreates: 1 });
  const verified = await h.feature.request(body(pass, 'stale'), options);
  assert.match(verified.data.leaseCode, /^SYNTHETIC-STOCK-/);
  assert.equal(h.metrics.createAttempts, 0);
});

for (const mode of ['0', '1']) fixture(`D1 zero creation limit still reviews stale stock in mode ${mode}`, { licenseCount: 2, readyLimit: 0, envPatch: { NODEHUB_LICENSE_PASS_EXISTING_CODES_ONLY: mode } }, async (h, pass) => {
  await stock(h, pass, 1);
  h.advance(21 * 60000);
  h.resetMetrics();
  await assert.rejects(() => h.feature.request(body(pass, 'zero-stale'), options), { code: 'LICENSE_PASS_BUSY' });
  const result = await h.feature.replenishReadyLeases({ maxCreates: 0 });
  assert.equal(result.reviewed, 1);
  assert.equal(result.created, 0);
  assert.match((await h.feature.request(body(pass, 'zero-stale'), options)).data.leaseCode, /^SYNTHETIC-STOCK-/);
  assert.equal(h.metrics.settings, 0);
  assert.equal(h.metrics.createAttempts, 0);
});

fixture('D1 exhausted creation budget still reviews already prepared stock', { licenseCount: 6 }, async (h, pass) => {
  await stock(h, pass, 1);
  h.advance(21 * 60000);
  await h.feature.replenishReadyLeases({ maxCreates: 4 });
  await h.feature.replenishReadyLeases({ maxCreates: 4 });
  assert.equal(h.metrics.createAttempts, 4);
  await h.db.prepare('UPDATE license_pass_ready_leases SET verified_at=?').bind(new Date(h.now() - 21 * 60000).toISOString()).run();
  h.resetMetrics();
  const result = await h.feature.replenishReadyLeases({ maxCreates: 4 });
  assert.equal(result.created, 0);
  assert.equal(result.reviewed, 4);
  assert.equal(h.metrics.createAttempts, 0);
});

test('D1 a queued zero-limit job maintains stock without creating and stops after consumption', async t => {
  t.mock.method(console, 'log', () => {});
  const messages = [];
  const h = d1ReadyHarness({ licenseCount: 2, sendReadyQueue: async message => messages.push(message) });
  t.after(h.close);
  const pass = await configure(h, 1);
  await stock(h, pass, 1);
  await h.store.signalReadyLeaseJob({ tenantId: h.tenantId, widgetId: pass.widget.widgetId, jobId:'lpf-zero-limit-fixture', nowAt:new Date(h.now()).toISOString() });
  const config = await h.store.readConfigByWidget(pass.widget.widgetId);
  await h.feature.setReadyLeaseLimitAutomation({ tenantId:h.tenantId, widgetName:config.name, readyLeaseLimit:0, expectedRevision:config.revision });
  h.advance(21 * 60000);
  h.resetMetrics();
  const result = await h.feature.processReadyLeaseJob('work-license-pass-ready-lpf-zero-limit-fixture-1');
  assert.equal(result.state, 'rescheduled');
  assert.equal(h.metrics.readbacks, 1);
  assert.equal(h.metrics.createAttempts, 0);
  assert.match((await h.feature.request(body(pass, 'zero-job'), options)).data.leaseCode, /^SYNTHETIC-STOCK-/);
  h.advance(61000);
  assert.deepEqual(await h.feature.processReadyLeaseJob(result.workId), { state:'done' });
  assert.equal(h.metrics.createAttempts, 0);
  assert.equal((await h.db.prepare('SELECT state FROM license_pass_ready_jobs').first()).state, 'idle');
});

fixture('D1 ownership changes invalidate stock during review without recycling an assigned code', { licenseCount: 1, envPatch: { NODEHUB_LICENSE_PASS_EXISTING_CODES_ONLY: '1' } }, async (h, pass) => {
  await stock(h, pass, 1);
  h.rows.get('synthetic-0').ownerWalletAddress = `0x${'b'.repeat(40)}`;
  h.advance(6 * 60000);
  await h.feature.replenishReadyLeases({ maxCreates: 1 });
  await assert.rejects(() => h.feature.request(body(pass, 'changed-owner'), options), { code: 'LICENSE_PASS_POOL_EMPTY' });
  assert.equal(h.metrics.createAttempts, 0);
});

fixture('D1 ten refill producers reserve one in-flight slot for a limit of one', { licenseCount: 20, readyLimit: 1, providerDelayMs: 1 }, async (h, pass) => {
  h.resetMetrics();
  await Promise.all(Array.from({ length: 10 }, () => h.newFeature().replenishReadyLeases({ maxCreates: 4 })));
  assert.equal(h.metrics.createAttempts, 1);
  assert.equal(await h.store.countReadyLeases({ tenantId: h.tenantId, widgetId: pass.widget.widgetId, nowAt: new Date(h.now()).toISOString() }), 1);
  assert.equal((await h.db.prepare("SELECT COUNT(*) AS n FROM license_pass_ready_operations WHERE state='ready'").first()).n, 1);
});

fixture('D1 systemic settings outage stops a 16-round automation after one attempt', { licenseCount: 10, faults: { settings: true } }, async (h, pass) => {
  h.resetMetrics();
  const result = await h.feature.replenishReadyLeasePoolAutomation({ tenantId: h.tenantId, widgetName: pass.widget.name, maxRounds: 16 });
  assert.equal(result.created, 0);
  assert.equal(h.metrics.settings, 1);
  assert.equal(h.metrics.createAttempts, 0);
  for (let i = 0; i < 10; i++) await h.newFeature().replenishReadyLeases({ maxCreates: 4 });
  assert.equal(h.metrics.settings, 4, 'failed attempts also exhaust the shared minute budget');
});

fixture('D1 candidate failures consume four attempt tokens, then progress in a later window', { licenseCount: 10, failLicenseIds: new Set(Array.from({ length: 10 }, (_, i) => `synthetic-${i}`)) }, async (h, pass) => {
  h.resetMetrics();
  await h.feature.replenishReadyLeasePoolAutomation({ tenantId: h.tenantId, widgetName: pass.widget.name });
  assert.equal(h.metrics.createAttempts, 4);
  await h.newFeature().replenishReadyLeases({ maxCreates: 4 });
  assert.equal(h.metrics.createAttempts, 4);
  h.advance(61000);
  await h.feature.replenishReadyLeasePoolAutomation({ tenantId: h.tenantId, widgetName: pass.widget.name });
  assert.equal(h.metrics.createAttempts, 8);
  assert.equal((await h.db.prepare('SELECT COUNT(*) AS n FROM license_pass_ready_create_cooldown').first()).n, 8);
});

for (const delayed of [false,true]) fixture(`D1 definitive400 with ${delayed ? 'delayed' : 'immediate'} absence frees capacity for a healthy candidate`, {licenseCount:3,readyLimit:1,failLicenseIds:new Set(['synthetic-0']),faults:{rejectReadback:delayed}},async(h,pass)=>{
  const [first]=await h.store.listReadyLeaseCandidates({tenantId:h.tenantId,widgetId:pass.widget.widgetId,limit:1,nowAt:new Date(h.now()).toISOString()});
  h.failLicenseIds.clear();h.failLicenseIds.add(first.licenseId);
  await h.feature.replenishReadyLeases({maxCreates:2});
  if(delayed) {
    assert.equal((await h.db.prepare("SELECT COUNT(*) AS n FROM license_pass_ready_operations WHERE state='uncertain'").first()).n,1);
    h.advance(61000);
    await h.feature.replenishReadyLeases({maxCreates:0});
    assert.equal((await h.db.prepare('SELECT reason_code FROM license_pass_ready_operations').first()).reason_code,'PROVIDER_HTTP_400');
    h.faults.rejectReadback=false;
    h.advance(61000);
    await h.feature.replenishReadyLeases({maxCreates:2});
  }
  assert.equal((await h.db.prepare("SELECT COUNT(*) AS n FROM license_pass_ready_operations WHERE state='rejected'").first()).n,1);
  assert.equal((await h.db.prepare("SELECT COUNT(*) AS n FROM license_pass_ready_operations WHERE state='uncertain'").first()).n,0);
  assert.equal(await h.store.countReadyLeases({tenantId:h.tenantId,widgetId:pass.widget.widgetId,nowAt:new Date(h.now()).toISOString()}),1);
  assert.equal(h.metrics.createAttempts,2,'one rejected candidate and one healthy create; never retry the rejected candidate');
});

for (const failure of ['readback', 'storage']) fixture(`D1 successful create with ${failure} failure recovers by readback, never another create`, { licenseCount: 1 }, async (h, pass) => {
  const put = h.store.putReadyLease;
  if (failure === 'readback') h.faults.readback = true;
  else h.store.putReadyLease = async () => { throw new Error('SYNTHETIC_STORAGE_FAILURE'); };
  h.resetMetrics();
  await h.feature.replenishReadyLeases({ maxCreates: 1 });
  assert.equal(h.metrics.createAttempts, 1);
  assert.equal((await h.db.prepare("SELECT COUNT(*) AS n FROM license_pass_ready_operations WHERE state='uncertain'").first()).n, 1);
  h.faults.readback = false;
  h.store.putReadyLease = put;
  h.advance(61000);
  await h.newFeature().replenishReadyLeases({ maxCreates: 1 });
  assert.equal(h.metrics.createAttempts, 1);
  assert.equal(await h.store.countReadyLeases({ tenantId: h.tenantId, widgetId: pass.widget.widgetId, nowAt: new Date(h.now()).toISOString() }), 1);
});

for (const edit of ['limit', 'terms', 'ownership']) fixture(`D1 uncertain ready recovery after a ${edit} edit validates original ownership and terms`, { licenseCount: 1, faults: { readback: true } }, async (h, pass) => {
  await h.feature.replenishReadyLeases({ maxCreates: 1 });
  assert.equal(h.metrics.createAttempts, 1);
  const config = await h.store.readConfigByWidget(pass.widget.widgetId);
  if (edit === 'terms') {
    await h.store.writeDefinition({ ...config, sharePercentage: 46, updatedAt: new Date(h.now()).toISOString() }, config.revision);
  } else {
    await h.feature.setReadyLeaseLimitAutomation({ tenantId: h.tenantId, widgetName: config.name, readyLeaseLimit: 0, expectedRevision: config.revision });
    if (edit === 'ownership') h.rows.get('synthetic-0').ownerWalletAddress = `0x${'b'.repeat(40)}`;
  }
  h.faults.readback = false;
  h.advance(61000);
  h.resetMetrics();
  await h.newFeature().replenishReadyLeases({ maxCreates: 0 });
  assert.equal(h.metrics.createAttempts, 0);
  assert.equal(h.metrics.settings, 0);
  const operation = await h.db.prepare('SELECT state FROM license_pass_ready_operations').first();
  assert.equal(operation.state, edit === 'limit' ? 'ready' : 'uncertain');
  assert.equal(await h.store.countReadyLeases({ tenantId: h.tenantId, widgetId: pass.widget.widgetId, nowAt: new Date(h.now()).toISOString() }), edit === 'limit' ? 1 : 0);
  assert.equal(h.metrics.readbacks, edit === 'limit' ? 1 : 0);
});

fixture('D1 an expired unassigned stock record can be replaced without overwriting issued history', { licenseCount: 1 }, async (h, pass) => {
  await stock(h, pass, 1);
  const [entry] = await h.store.listPool(h.tenantId, { widgetId: pass.widget.widgetId });
  await h.store.expireReadyLease({ tenantId: h.tenantId, entryId: entry.entryId, updatedAt: new Date(h.now()).toISOString(), releaseInventory: true });
  h.leases.delete(entry.licenseId);
  h.advance(61000);
  h.resetMetrics();
  await h.feature.replenishReadyLeases({ maxCreates: 1 });
  assert.equal(h.metrics.createAttempts, 1);
  const issued = await h.feature.request(body(pass, 'replacement'), options);
  assert.match(issued.data.leaseCode, /^SYNTHETIC-CODE-/);
  await h.store.expireReadyLease({ tenantId: h.tenantId, entryId: entry.entryId, updatedAt: new Date(h.now()).toISOString(), releaseInventory: true });
  assert.equal((await h.db.prepare("SELECT COUNT(*) AS n FROM license_pass_ready_leases WHERE state='claimed'").first()).n, 1);
});

test('D1 two tenants each fulfill a 50-request shared-egress burst without sharing stock or quotas', async t => {
  t.mock.method(console, 'log', () => {});
  const a = d1ReadyHarness({ licenseCount: 50, tenantId: 'acct_synthetic_tenant_a' });
  const b = d1ReadyHarness({ licenseCount: 50, tenantId: 'acct_synthetic_tenant_b', ownerWallet: `0x${'b'.repeat(40)}`, dbOverride: { ...a.db, exec: () => {}, close: () => {} } });
  t.after(a.close);
  const [pa, pb] = await Promise.all([configure(a), configure(b)]);
  await Promise.all([stock(a, pa, 50), stock(b, pb, 50)]);
  const result = await Promise.all([a, b].flatMap((h, index) => Array.from({ length: 50 }, (_, i) => h.newFeature().request(body(index ? pb : pa, `${index}-${i}`), options))));
  assert.equal(new Set(result.map(row => row.data.leaseCode)).size, 100);
  assert.equal(a.metrics.createAttempts + b.metrics.createAttempts, 0);
  const groups = (await a.db.prepare("SELECT tenant_id,COUNT(*) AS n FROM license_pass_reservations WHERE state='assigned' GROUP BY tenant_id").all()).results;
  assert.deepEqual(groups.map(row => row.n), [50, 50]);
});

test('D1 refill signals coalesce and duplicate queue delivery cannot duplicate provider work', async t => {
  t.mock.method(console, 'log', () => {});
  const messages = [];
  const h = d1ReadyHarness({ licenseCount: 100, sendReadyQueue: async message => { messages.push(message); } });
  t.after(h.close);
  const pass = await configure(h);
  await stock(h, pass, 50);
  await Promise.all(Array.from({ length: 50 }, (_, i) => h.newFeature().request(body(pass, i), options)));
  assert.equal(messages.length, 1);
  assert.equal((await h.db.prepare('SELECT COUNT(*) AS n FROM license_pass_ready_jobs').first()).n, 1);
  h.advance(61000);
  h.resetMetrics();
  const results = await Promise.all([h.newFeature().processReadyLeaseJob(messages[0].workId), h.newFeature().processReadyLeaseJob(messages[0].workId)]);
  assert.equal(results.filter(result => result.state === 'rescheduled').length, 1);
  assert.equal(results.filter(result => result.state === 'busy').length, 1);
  assert.equal(h.metrics.createAttempts, 2);
  const next = results.find(result => result.state === 'rescheduled');
  assert.notEqual(next.workId, messages[0].workId);
  const old = await h.newFeature().processReadyLeaseJob(messages[0].workId);
  assert.equal(old.state, 'rescheduled', 'redelivery can heal a lost next-generation queue send');
  assert.equal(old.workId, next.workId);
  assert.equal(h.metrics.createAttempts, 2);
  const second = await h.newFeature().processReadyLeaseJob(next.workId);
  assert.equal(h.metrics.createAttempts, 4);
  assert.equal(second.delaySeconds, 60);
});

fixture('D1 background discovery records existing-code observations without minting or importing', { licenseCount: 2, readyLimit: 1 }, async (h, pass) => {
  h.leases.set('synthetic-0', { licenseId: 'synthetic-0', leaseCode: 'SYNTHETIC-OTHER-DISPENSER-CODE', startAt: new Date(h.now()).toISOString(), endAt: new Date(h.now() + 365.25 * 86400000).toISOString(), sharePercentage: 45, minUptimePercentage: 50 });
  // Ensure the existing-code candidate is considered first regardless of the
  // randomly minted pool entry IDs.
  await h.db.prepare("UPDATE license_pass_pool SET added_at=? WHERE license_id='synthetic-0'").bind(new Date(h.now() - 1000).toISOString()).run();
  h.resetMetrics();
  await h.feature.replenishReadyLeases({ maxCreates: 1 });
  const observed = await h.db.prepare("SELECT observed_lease_end_at,observed_lease_checked_at FROM license_pass_wallet_pool_facts WHERE license_id='synthetic-0'").first();
  assert.ok(observed.observed_lease_end_at);
  assert.equal(observed.observed_lease_checked_at, new Date(h.now()).toISOString());
  assert.deepEqual(h.creates, ['synthetic-1']);
  assert.equal((await h.db.prepare("SELECT COUNT(*) AS n FROM license_pass_ready_leases WHERE license_id='synthetic-0'").first()).n, 0);
  assert.equal(h.metrics.createAttempts, 1);
  assert.equal(await h.store.countReadyLeases({ tenantId: h.tenantId, widgetId: pass.widget.widgetId, nowAt: new Date(h.now()).toISOString() }), 1);
});

fixture('D1 cooldown exclusions precede the inventory ceiling and do not become ownership locks', { licenseCount: 100, readyLimit: 1 }, async (h, pass) => {
  const config = await h.store.readConfigByWidget(pass.widget.widgetId);
  await h.feature.ownerPassUpdate({ tenantId: h.tenantId }, { action: 'wallet-configure', widgetId: config.widgetId, expectedRevision: config.revision,
    explicitOptIn: true, inventoryLimit: 50, readyLeaseLimit: 1, groupOverrides: [], name: config.name });
  const ids = [...h.rows.keys()].sort((a,b) => a.localeCompare(b));
  for (const id of ids.slice(0,50)) await h.store.putReadyCreateCooldown({ tenantId: h.tenantId, licenseId: id, cooldownUntil: new Date(h.now()+86400000).toISOString(), updatedAt: new Date(h.now()).toISOString(), reasonCode: 'PROVIDER_HTTP_400' });
  const latest = await h.store.readConfigByWidget(config.widgetId);
  await h.feature.ownerPassUpdate({ tenantId: h.tenantId }, { action: 'refresh-pool', widgetId: config.widgetId, expectedRevision: latest.revision });
  assert.deepEqual(await h.store.listLockedLicenseIds(h.tenantId, { licenseIds: ids }), []);
  h.resetMetrics();
  await h.feature.replenishReadyLeases({ maxCreates: 1 });
  assert.equal(h.metrics.createAttempts, 1);
  assert.ok(ids.slice(50).includes(h.creates[0]));
});

test('D1 a lost queue send preserves intent and a later cron signal heals delivery', async t => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  let unavailable = true;
  const messages = [];
  const h = d1ReadyHarness({ licenseCount: 4, sendReadyQueue: async message => { if (unavailable) throw new Error('SYNTHETIC_QUEUE_UNAVAILABLE'); messages.push(message); } });
  t.after(h.close);
  const pass = await configure(h, 1);
  await stock(h, pass, 1);
  const first = await h.feature.request(body(pass, 'lost-send'), options);
  assert.ok(first.data.leaseCode);
  assert.equal(messages.length, 0);
  assert.equal((await h.db.prepare('SELECT state FROM license_pass_ready_jobs').first()).state, 'queued');
  unavailable = false;
  h.advance(6 * 60000);
  await h.feature.scheduledWalletInventoryRefresh();
  assert.equal(messages.length, 1);
  await h.feature.processReadyLeaseJob(messages[0].workId);
  assert.equal(h.metrics.createAttempts, 1);
});

test('D1 a queued job stops when the owner closes the dispenser', async t => {
  t.mock.method(console, 'log', () => {});
  const messages = [];
  const h = d1ReadyHarness({ licenseCount: 4, sendReadyQueue: async message => messages.push(message) });
  t.after(h.close);
  const pass = await configure(h, 1);
  await stock(h, pass, 1);
  await h.feature.request(body(pass, 'close'), options);
  const config = await h.store.readConfigByWidget(pass.widget.widgetId);
  await h.feature.ownerPassUpdate({ tenantId: h.tenantId }, { action: 'close', widgetId: config.widgetId, expectedRevision: config.revision });
  h.resetMetrics();
  assert.deepEqual(await h.feature.processReadyLeaseJob(messages[0].workId), { state: 'done' });
  assert.equal(h.metrics.createAttempts, 0);
  assert.equal((await h.db.prepare('SELECT state FROM license_pass_ready_jobs').first()).state, 'idle');
});

test('D1 fifty empty-pool requests receive explicit backpressure and one refill signal, with no provider dispatch', async t => {
  t.mock.method(console, 'log', () => {});
  const messages = [];
  const h = d1ReadyHarness({ licenseCount: 100, sendReadyQueue: async message => messages.push(message) });
  t.after(h.close);
  const pass = await configure(h);
  h.resetMetrics();
  const result = await Promise.allSettled(Array.from({ length: 50 }, (_,i) => h.newFeature().request(body(pass, i), options)));
  assert.ok(result.every(row => row.status === 'rejected' && row.reason.code === 'LICENSE_PASS_POOL_EMPTY'));
  assert.equal(messages.length, 1);
  assert.equal(h.metrics.createAttempts, 0);
  assert.equal(h.metrics.settings, 0);
  assert.equal(h.metrics.sessions, 0);
  assert.equal((await h.db.prepare('SELECT COUNT(*) AS n FROM license_pass_reservations').first()).n, 0);
});

fixture('D1 recovery restores the original selected group after a lost create readback', { licenseCount: 1,
  groupData: [{ id: 'synthetic-group', name: 'Synthetic group', licenseIds: ['synthetic-0'] }] }, async (h, pass) => {
  const config = await h.store.readConfigByWidget(pass.widget.widgetId);
  await h.feature.ownerPassUpdate({ tenantId: h.tenantId }, { action: 'wallet-configure', widgetId: config.widgetId, expectedRevision: config.revision,
    explicitOptIn: true, inventoryLimit: 1, readyLeaseLimit: 1, groupOverrides: [{ groupId: 'synthetic-group', leaseTerms: { sharePercentage: 45 } }], name: config.name });
  const latest = await h.store.readConfigByWidget(config.widgetId);
  await h.feature.ownerPassUpdate({ tenantId: h.tenantId }, { action: 'refresh-pool', widgetId: config.widgetId, expectedRevision: latest.revision });
  h.faults.readback = true;
  h.resetMetrics();
  await h.feature.replenishReadyLeases({ maxCreates: 1 });
  assert.equal(h.metrics.createAttempts, 1);
  const op = await h.db.prepare('SELECT state,selected_group_id FROM license_pass_ready_operations').first();
  assert.deepEqual({ ...op }, { state: 'uncertain', selected_group_id: 'synthetic-group' });
  h.faults.readback = false;
  h.advance(61000);
  await h.newFeature().replenishReadyLeases({ maxCreates: 1 });
  assert.equal(h.metrics.createAttempts, 1);
  assert.equal((await h.db.prepare('SELECT state FROM license_pass_ready_operations').first()).state, 'ready');
});

for (const minutes of [16,21]) fixture(`D1 interrupted stock delivery retains its original owner after ${minutes} minutes and an expiry sweep`, { licenseCount: 1, readyLimit: 1 }, async (h, pass) => {
  await stock(h, pass, 1);
  const batch = h.db.batch;
  let interrupted = false;
  h.db.batch = async statements => {
    if (!interrupted && statements[0]?.__sql.includes("UPDATE license_pass_reservations SET state = 'assigned'")) {
      interrupted = true;
      throw new Error('SYNTHETIC_INTERRUPTED_SETTLEMENT');
    }
    return batch(statements);
  };
  const original = body(pass, 'delayed-original');
  await assert.rejects(() => h.feature.request(original, options), /SYNTHETIC_INTERRUPTED_SETTLEMENT/);
  h.db.batch = batch;
  h.advance(minutes*60000);
  await h.store.expireReservations(new Date(h.now()).toISOString());
  assert.equal((await h.db.prepare('SELECT state FROM license_pass_reservations').first()).state, 'reserved');
  h.resetMetrics();
  if (minutes > 20) {
    await assert.rejects(() => h.newFeature().request(original, options), { code: 'LICENSE_PASS_BUSY' });
    await h.newFeature().replenishReadyLeases({ maxCreates: 1 });
  }
  const recovered = await h.newFeature().request(original, options);
  assert.match(recovered.data.leaseCode, /^SYNTHETIC-STOCK-/);
  assert.equal((await h.db.prepare('SELECT COUNT(*) AS n FROM license_pass_reservations').first()).n, 1);
  assert.equal((await h.db.prepare('SELECT state FROM license_pass_reservations').first()).state, 'assigned');
  assert.equal(h.metrics.createAttempts, 0);
  await assert.rejects(() => h.newFeature().request(body(pass, 'other-visitor'), options), { code: 'LICENSE_PASS_POOL_EMPTY' });
});

for (const edit of ['limit','equivalent-limit-write','terms','stale-limit-cas']) fixture(`D1 interrupted stock settlement across ${edit} keeps the exact original claim fence`, {licenseCount:1,readyLimit:1},async(h,pass)=>{
  await stock(h,pass,1);
  const batch=h.db.batch;
  let interrupted=false;
  h.db.batch=async statements=>{
    if(!interrupted && statements[0]?.__sql.includes("UPDATE license_pass_reservations SET state = 'assigned'")) {interrupted=true;throw new Error('SYNTHETIC_INTERRUPTED_SETTLEMENT');}
    return batch(statements);
  };
  const original=body(pass,'limit-edit-original');
  await assert.rejects(()=>h.feature.request(original,options),/SYNTHETIC_INTERRUPTED_SETTLEMENT/);
  h.db.batch=batch;
  const config=await h.store.readConfigByWidget(pass.widget.widgetId);
  if(edit==='limit') await h.feature.setReadyLeaseLimitAutomation({tenantId:h.tenantId,widgetName:config.name,readyLeaseLimit:0,expectedRevision:config.revision});
  if(edit==='equivalent-limit-write') assert.equal(await h.store.writeDefinition({...config,readyLeaseLimit:0,updatedAt:new Date(h.now()).toISOString()},config.revision),true);
  if(edit==='terms') assert.equal(await h.store.writeDefinition({...config,sharePercentage:46,updatedAt:new Date(h.now()).toISOString()},config.revision),true);
  if(edit==='stale-limit-cas') assert.equal(await h.store.writeReadyLeaseLimit({tenantId:h.tenantId,widgetId:config.widgetId,readyLeaseLimit:0,expectedRevision:config.revision-1,updatedAt:new Date(h.now()).toISOString()}),false);
  const pending=await h.db.prepare('SELECT config_revision,ready_settlement_revision FROM license_pass_reservations').first();
  assert.equal(pending.config_revision,config.revision,'the original authorization binding stays immutable');
  assert.equal(pending.ready_settlement_revision,['limit','equivalent-limit-write'].includes(edit)?config.revision+1:null);
  h.advance(21*60000);
  h.resetMetrics();
  await h.store.expireReservations(new Date(h.now()).toISOString());
  await h.feature.replenishReadyLeases({maxCreates:0});
  if(edit==='terms') {
    await assert.rejects(()=>h.newFeature().request(original,options),{code:'LICENSE_PASS_GENERATION_UNCONFIRMED'});
    assert.equal((await h.db.prepare('SELECT state FROM license_pass_reservations').first()).state,'reserved');
  } else {
    assert.match((await h.newFeature().request(original,options)).data.leaseCode,/^SYNTHETIC-STOCK-/);
    assert.equal((await h.db.prepare('SELECT state FROM license_pass_reservations').first()).state,'assigned');
  }
  assert.equal(h.metrics.createAttempts,0);
  assert.equal((await h.db.prepare('SELECT COUNT(*) AS n FROM license_pass_reservations').first()).n,1);
});

fixture('D1 failed verification advances scheduling without granting freshness or starving other stock', { licenseCount: 6, readyLimit: 6, envPatch: { NODEHUB_LICENSE_PASS_EXISTING_CODES_ONLY: '1' } }, async (h, pass) => {
  await stock(h, pass, 6);
  h.advance(21*60000);
  h.faults.readback = true;
  await h.feature.replenishReadyLeases({ maxCreates: 1 });
  h.faults.readback = false;
  h.advance(60000);
  await h.feature.replenishReadyLeases({ maxCreates: 1 });
  assert.equal((await h.db.prepare('SELECT COUNT(*) AS n FROM license_pass_ready_leases WHERE verified_at=?').bind(new Date(h.now()).toISOString()).first()).n, 2);
  assert.equal((await h.db.prepare('SELECT COUNT(*) AS n FROM license_pass_ready_leases WHERE review_attempted_at IS NOT NULL').first()).n, 6);
  assert.equal(h.metrics.createAttempts, 0);
});

fixture('D1 invented CCV keys and emails cannot drain prepared stock from one address', { licenseCount: 50 }, async (h, pass) => {
  await stock(h, pass, 50);
  const results = await Promise.allSettled(Array.from({ length: 50 }, (_, i) => h.newFeature().request({ widgetId:pass.widget.widgetId,token:pass.token,requestKey:`invented-demand-key-${i}`,email:`invented-${i}@example.com` },options)));
  assert.ok(results.every(row=>row.status==='rejected' && row.reason.code==='LICENSE_PASS_ADMISSION_REQUIRED'));
  assert.equal((await h.db.prepare('SELECT COUNT(*) AS n FROM license_pass_reservations').first()).n,0);
  assert.equal(await h.store.countReadyLeases({tenantId:h.tenantId,widgetId:pass.widget.widgetId,nowAt:new Date(h.now()).toISOString()}),50);
  assert.equal(h.metrics.createAttempts,0);
});

fixture('D1 an admitted key cannot be paired with caller-chosen different emails', { licenseCount: 50 }, async (h, pass) => {
  await stock(h, pass, 50);
  const original = body(pass,'one-admitted-visitor');
  const results = await Promise.allSettled(Array.from({length:50},(_,i)=>h.newFeature().request({...original,email:`forged-${i}@example.com`},options)));
  assert.ok(results.every(row=>row.status==='rejected' && row.reason.code==='LICENSE_PASS_ADMISSION_REQUIRED'));
  assert.equal((await h.db.prepare('SELECT COUNT(*) AS n FROM license_pass_reservations').first()).n,0);
});

fixture('D1 one client cannot spend shared admission capacity with 500 invalid proofs', { licenseCount: 50 }, async (h, pass) => {
  await stock(h,pass,50);
  h.resetMetrics();
  const attackOptions={...options,clientKey:'synthetic-proof-attacker'};
  const bad = await Promise.allSettled(Array.from({length:500},(_,i)=>h.newIsolate().request({widgetId:pass.widget.widgetId,token:pass.token,requestKey:`invented-proof-burst-${i}`,email:`forged-${i}@example.com`},attackOptions)));
  assert.ok(bad.every(row=>row.status==='rejected' && ['LICENSE_PASS_ADMISSION_REQUIRED','LICENSE_PASS_RATE_LIMITED'].includes(row.reason.code)));
  assert.equal(bad.filter(row=>row.reason?.code==='LICENSE_PASS_RATE_LIMITED').length,436);
  assert.equal(h.metrics.admissionChecks,64,'only the per-client pre-attestation allowance reaches the verifier');
  const good = await Promise.all(Array.from({length:50},(_,i)=>h.newIsolate().request(body(pass,`after-attack-${i}`),options)));
  assert.equal(new Set(good.map(row=>row.data.leaseCode)).size,50);
  assert.equal(h.metrics.admissionChecks,114);
  assert.equal(h.metrics.createAttempts,0);
  assert.equal((await h.db.prepare("SELECT COUNT(*) AS n FROM license_pass_allocations WHERE state='issued'").first()).n,50);
});

fixture('D1 proof unavailability cannot grant the shared-egress allowance', { licenseCount: 50, faults:{admission:true} },async(h,pass)=>{
  await stock(h,pass,50);
  const results=await Promise.allSettled(Array.from({length:50},(_,i)=>h.newFeature().request(body(pass,i),options)));
  assert.ok(results.every(row=>row.status==='rejected' && row.reason.code==='LICENSE_PASS_ADMISSION_REQUIRED'));
  assert.equal((await h.db.prepare('SELECT COUNT(*) AS n FROM license_pass_reservations').first()).n,0);
});

fixture('D1 anonymous limits remain two per ten seconds across Worker isolates', {licenseCount:1},async(h,pass)=>{
  const results=await Promise.all(Array.from({length:50},()=>h.store.consumeReadyAdmission({tenantId:h.tenantId,widgetId:pass.widget.widgetId,clientKey:'synthetic-anonymous-ip',nowAt:h.now()})));
  assert.equal(results.filter(Boolean).length,2);
  h.advance(61000);
  assert.equal(await h.store.consumeReadyAdmission({tenantId:h.tenantId,widgetId:pass.widget.widgetId,clientKey:'synthetic-anonymous-ip',nowAt:h.now()}),true);
});

test('D1 an admitted demand cannot obtain another code by switching tenants',async t=>{
 t.mock.method(console,'log',()=>{});
 const a=d1ReadyHarness({licenseCount:1,tenantId:'acct_synthetic_proof_a'});
 const b=d1ReadyHarness({licenseCount:1,tenantId:'acct_synthetic_proof_b',ownerWallet:`0x${'b'.repeat(40)}`,dbOverride:{...a.db,exec(){},close(){}}});
 t.after(a.close);
 const [pa,pb]=await Promise.all([configure(a,1),configure(b,1)]);
 await Promise.all([stock(a,pa,1),stock(b,pb,1)]);
 const result=await Promise.allSettled([a.feature.request(body(pa,'same-proof'),options),b.feature.request(body(pb,'same-proof'),options)]);
 assert.equal(result.filter(row=>row.status==='fulfilled').length,1);
 assert.equal((await a.db.prepare('SELECT COUNT(*) AS n FROM license_pass_reservations').first()).n,1);
});

test('D1 denied admission cannot signal provider refill on an empty pool',async t=>{
 t.mock.method(console,'log',()=>{});
 const messages=[];
 const h=d1ReadyHarness({licenseCount:1,sendReadyQueue:async message=>messages.push(message)});
 t.after(h.close);
 const pass=await configure(h,1);
 await assert.rejects(()=>h.feature.request({widgetId:pass.widget.widgetId,token:pass.token,requestKey:'invented-request-key',email:'invented@example.com'},options),{code:'LICENSE_PASS_ADMISSION_REQUIRED'});
 assert.equal(messages.length,0);
 assert.equal((await h.db.prepare('SELECT COUNT(*) AS n FROM license_pass_ready_jobs').first()).n,0);
 assert.equal(h.metrics.createAttempts,0);
});

fixture('D1 fifty independent store instances fulfill fifty independently admitted requests', {licenseCount:50},async(h,pass)=>{
 await stock(h,pass,50);
 h.resetMetrics();
 const results=await Promise.all(Array.from({length:50},(_,i)=>h.newIsolate().request(body(pass,i),options)));
 assert.equal(new Set(results.map(row=>row.data.leaseCode)).size,50);
 assert.equal(h.metrics.createAttempts,0);
 assert.equal(h.metrics.sessions,0);
});

const overlapAction = (h, widget, action, feature = h.feature) => feature.ownerPassUpdate({ tenantId: h.tenantId }, {
  action, widgetId: widget.widgetId, expectedRevision: widget.revision,
});

fixture("overlap credentials claim separate stock and replay the same request against one widget", { licenseCount: 2 }, async (h, pass) => {
  await stock(h, pass, 2);
  const { data } = await overlapAction(h, pass.widget, "issue-overlap");
  const hash = await hashLicensePassToken(data.token);
  const feature = h.newFeature({
    verifyReadyAdmission: demand => verifyCCVAdmission(demand, async () => Response.json({
      version: 1, admitted: true, widgetTokenHash: hash,
    })),
  });
  const first = { ...body(pass, 1), requestKey: crypto.randomUUID() };
  const second = { ...body(pass, 2), requestKey: crypto.randomUUID(), widgetId: undefined, token: data.token };
  const primary = await feature.request(first, options);
  const secondary = await feature.request(second, options);
  assert.ok(primary.data.leaseCode !== secondary.data.leaseCode);
  const replay = await feature.recoverAssignedRequest({ ...first, token: data.token, widgetId: undefined }, options);
  assert.ok(replay.data.leaseCode === primary.data.leaseCode);
  assert.equal((await h.db.prepare("SELECT COUNT(*) AS n FROM license_pass_reservations WHERE widget_id = ?").bind(pass.widget.widgetId).first()).n, 2);
  assert.ok(!JSON.stringify(await feature.ownerList({ tenantId: h.tenantId })).includes(data.token));
});

fixture("a secondary credential and a CCV proof for a different widget cannot cross widget boundaries", { licenseCount: 2 }, async (h, pass) => {
  await stock(h, pass, 1);
  const second = await openWalletPass(h.feature, { tenantId: h.tenantId, inventoryLimit: h.rows.size });
  const { data } = await overlapAction(h, second.widget, "issue-overlap");
  const otherHash = await hashLicensePassToken(data.token);
  const feature = h.newFeature({
    verifyReadyAdmission: demand => verifyCCVAdmission(demand, async () => Response.json({
      version: 1, admitted: true, widgetTokenHash: otherHash,
    })),
  });
  const request = { ...body(pass, 1), requestKey: crypto.randomUUID() };
  await assert.rejects(() => feature.request({ ...request, token: data.token }, options), { code: "LICENSE_PASS_TOKEN_INVALID" });
  await assert.rejects(() => feature.request(request, options), { code: "LICENSE_PASS_ADMISSION_REQUIRED" });
  const config = await h.store.readConfigByWidget(pass.widget.widgetId);
  await assert.rejects(() => h.store.writeDefinition({ ...config, tokenHash: otherHash }, config.revision), /license_pass_widget_credential_conflict/);
  assert.equal((await h.db.prepare("SELECT COUNT(*) AS n FROM license_pass_reservations").first()).n, 0);
});

fixture("drop and promote retire only the intended credential and preserve publish and bind behavior", { licenseCount: 1 }, async (h, pass) => {
  const events = [];
  const feature = h.newFeature({ auditLog: { record: event => events.push(event) } });
  const find = async token => h.store.readConfigByTokenHash(await hashLicensePassToken(token));
  const action = (widget, name) => overlapAction(h, widget, name, feature);
  const attempts = await Promise.allSettled([action(pass.widget, "issue-overlap"), action(pass.widget, "issue-overlap")]);
  assert.equal(attempts.filter(result => result.status === "rejected" && ["LICENSE_PASS_EDIT_CONFLICT", "LICENSE_PASS_OVERLAP_CONFLICT"].includes(result.reason.code)).length, 1);
  const overlap = attempts.find(result => result.status === "fulfilled").value.data;
  await assert.rejects(() => action(overlap.widget, "issue-overlap"), { code: "LICENSE_PASS_OVERLAP_CONFLICT" });
  const dropped = (await action(overlap.widget, "drop-secondary")).data;
  assert.equal(dropped.token, null);
  assert.equal(dropped.widget.hasSecondaryToken, false);
  assert.equal(await find(overlap.token), null);
  assert.equal((await find(pass.token)).widgetId, pass.widget.widgetId);

  const next = (await action(dropped.widget, "issue-overlap")).data;
  await assert.rejects(() => feature.ownerPassUpdate({ tenantId: h.tenantId }, {
    action: "bind-token", widgetId: next.widget.widgetId, expectedRevision: next.widget.revision, token: next.token,
  }), { code: "LICENSE_PASS_TOKEN_INVALID" });
  const rotated = (await action(next.widget, "publish")).data;
  assert.equal(await find(pass.token), null);
  assert.equal((await find(rotated.token)).widgetId, pass.widget.widgetId);
  assert.equal((await find(next.token)).widgetId, pass.widget.widgetId);
  const stale = await h.store.readConfigByWidget(rotated.widget.widgetId);
  const promoted = (await action(rotated.widget, "promote-secondary")).data;
  assert.equal(await h.store.writeDefinition({ ...stale, name: "Stale edit" }, stale.revision, { expectedTokenHash: stale.tokenHash }), false);
  assert.equal(promoted.token, null);
  assert.equal(promoted.widget.hasSecondaryToken, false);
  assert.equal(promoted.widget.revision, rotated.widget.revision);
  assert.equal(await find(rotated.token), null);
  assert.equal((await find(next.token)).widgetId, pass.widget.widgetId);
  assert.deepEqual(events.filter(event => event.eventType === "license_pass_widget_credentials_updated").map(event => event.metadata),
    ["issue-overlap", "drop-secondary", "issue-overlap", "promote-secondary"].map(action => ({ action })));
});

fixture("a same-tenant non-owner cannot issue, promote or drop overlap credentials", { licenseCount: 1 }, async (h, pass) => {
  const { data: overlap } = await overlapAction(h, pass.widget, "issue-overlap");
  const feature = h.newFeature({
    sessions: { requireSession: async () => ({ tenantId: h.tenantId, subjectId: "non-owner", walletAddress: h.ownerWallet }) },
  });
  for (const action of ["issue-overlap", "promote-secondary", "drop-secondary"]) {
    await assert.rejects(() => overlapAction(h, overlap.widget, action, feature), { code: "LICENSE_PASS_OWNER_REQUIRED" });
  }
  assert.equal((await h.feature.ownerList({ tenantId: h.tenantId })).data.widget.hasSecondaryToken, true);
});

test('idle generation 360 hands off and cron claims once (bug: an unbounded chain pinned to an old build)', async t => {
  t.mock.method(console, 'log', () => {});
  const h = d1ReadyHarness({ licenseCount: 1 });
  t.after(h.close);
  const pass = await configure(h, 1);
  await stock(h, pass, 1);
  const at = new Date(h.now()).toISOString();
  await h.store.signalReadyLeaseJob({ tenantId: h.tenantId, widgetId: pass.widget.widgetId, jobId: 'lpf-hop-test', nowAt: at });
  await h.db.prepare("UPDATE license_pass_ready_jobs SET generation=359").run();
  assert.equal((await h.feature.processReadyLeaseJob('work-license-pass-ready-lpf-hop-test-359')).state, 'done');
  const row = await h.db.prepare('SELECT generation,lease_until FROM license_pass_ready_jobs').first();
  assert.equal(row.generation, 360);
  assert.ok(row.lease_until <= h.now());
  const first = await h.store.signalReadyLeaseJob({ tenantId: h.tenantId, widgetId: pass.widget.widgetId, jobId: 'lpf-hop-other', nowAt: at });
  const second = await h.store.signalReadyLeaseJob({ tenantId: h.tenantId, widgetId: pass.widget.widgetId, jobId: 'lpf-hop-other', nowAt: at });
  assert.equal(first.generation, 361);
  assert.equal(second, null);
});

test('the cron ready pickup restarts a handed-off chain without the inventory refresh, and leaves a live chain alone (bug: a slow cron step starved the pickup)', async t => {
  t.mock.method(console, 'log', () => {});
  const messages = [];
  const h = d1ReadyHarness({ licenseCount: 1, sendReadyQueue: async message => messages.push(message) });
  t.after(h.close);
  const pass = await configure(h, 1);
  await stock(h, pass, 1);
  const at = new Date(h.now()).toISOString();
  await h.store.signalReadyLeaseJob({ tenantId: h.tenantId, widgetId: pass.widget.widgetId, jobId: 'lpf-pickup', nowAt: at });
  await h.db.prepare('UPDATE license_pass_ready_jobs SET generation=359').run();
  assert.equal((await h.feature.processReadyLeaseJob('work-license-pass-ready-lpf-pickup-359')).state, 'done');
  messages.length = 0;
  assert.deepEqual(await h.feature.signalReadyLeaseChains(), { signalled: 1, skipped: false });
  assert.equal(messages.length, 1);
  assert.equal((await h.db.prepare('SELECT generation FROM license_pass_ready_jobs').first()).generation, 361);
  assert.deepEqual(await h.feature.signalReadyLeaseChains(), { signalled: 0, skipped: false });
  assert.equal(messages.length, 1);
});

test('handoff requires opt-in and an idle hop (bug: a chain stalls because cron never re-signals it)', async t => {
  t.mock.method(console, 'log', () => {});
  for (const filling of [false, true]) {
    const h = d1ReadyHarness({ licenseCount: 3 });
    try {
      assert.equal(typeof h.store.handoffReadyLeaseJob, 'function');
      const pass = await configure(h, filling ? 3 : 1);
      if (!filling) {
        await stock(h, pass, 1);
        await h.db.prepare('UPDATE license_pass_definitions SET explicit_opt_in=0 WHERE widget_id=?').bind(pass.widget.widgetId).run();
      }
      const at = new Date(h.now()).toISOString();
      await h.store.signalReadyLeaseJob({ tenantId: h.tenantId, widgetId: pass.widget.widgetId, jobId: 'lpf-no-handoff', nowAt: at });
      await h.db.prepare('UPDATE license_pass_ready_jobs SET generation=359').run();
      const result = await h.feature.processReadyLeaseJob('work-license-pass-ready-lpf-no-handoff-359');
      assert.equal(result.state, 'rescheduled');
      assert.equal(result.delaySeconds, filling ? 0 : LICENSE_PASS_READY_IDLE_DELAY_DEFAULT_SECONDS);
      assert.ok((await h.db.prepare('SELECT lease_until FROM license_pass_ready_jobs').first()).lease_until > h.now());
    } finally { h.close(); }
  }
});

test('a full pool with nothing to review waits longer between hops, and the env can restore one minute (bug: an idle chain woke every minute)', async t => {
  t.mock.method(console, 'log', () => {});
  for (const [envPatch, expected] of [[{}, LICENSE_PASS_READY_IDLE_DELAY_DEFAULT_SECONDS], [{ NODEHUB_LICENSE_PASS_READY_IDLE_DELAY_SECONDS: '60' }, 60], [{ NODEHUB_LICENSE_PASS_READY_IDLE_DELAY_SECONDS: '900' }, LICENSE_PASS_READY_IDLE_DELAY_DEFAULT_SECONDS]]) {
    const h = d1ReadyHarness({ licenseCount: 3, envPatch });
    try {
      const pass = await configure(h, 1);
      await stock(h, pass, 1);
      const at = new Date(h.now()).toISOString();
      const job = await h.store.signalReadyLeaseJob({ tenantId: h.tenantId, widgetId: pass.widget.widgetId, jobId: 'lpf-idle-hop', nowAt: at });
      const result = await h.feature.processReadyLeaseJob(`work-license-pass-ready-lpf-idle-hop-${job.generation}`);
      assert.equal(result.state, 'rescheduled');
      assert.equal(result.created, 0);
      assert.equal(result.delaySeconds, expected);
      assert.ok(result.delaySeconds < 300, 'the wait stays inside the job lease so a hop is never doubled');
    } finally { h.close(); }
  }
});

test('deadline permits in-flight issuance and blocks the next candidate (bug: a 300s kill mid-issuance)', async t => {
  t.mock.method(console, 'log', () => {});
  let h;
  const faults = { request: async path => { if (path.endsWith('/licenses_create_license_lease')) h.advance(150000); } };
  h = d1ReadyHarness({ licenseCount: 3, faults });
  t.after(h.close);
  const pass = await configure(h, 3);
  const deadlineAt = h.now() + 240000;
  const result = await h.feature.replenishReadyLeases({ maxCreates: 2, tenantId: h.tenantId, widgetId: pass.widget.widgetId, deadlineAt });
  assert.equal(result.created, 1);
  assert.equal(h.metrics.createAttempts, 1);
});

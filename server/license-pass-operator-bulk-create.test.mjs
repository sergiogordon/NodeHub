import test from 'node:test';
import assert from 'node:assert/strict';
import { d1ReadyHarness, openWalletPass } from './test-fixtures/license-pass-burst.mjs';
import { LICENSE_PASS_CREATE_LEASE_COMMAND } from './license-pass-provider.mjs';
import { createD1OperatorBulkWritePacer } from './storage/d1-license-pass-operator-bulk-pacing.mjs';
import { createD1BulkItemLedger } from './storage/d1-license-pass-bulk-ledger.mjs';
import { executeAuditedBulkCreates } from './license-pass-operator-bulk-audited-create.mjs';

async function setup(t, licenseCount = 1, groupData = []) {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'info', () => {});
  const h = d1ReadyHarness({ licenseCount, groupData, envPatch: { NODEHUB_LICENSE_PASS_BULK_ENABLED: '1', NODEHUB_LICENSE_PASS_CREATE_HARDENING: '1' } });
  t.after(h.close);
  const pass = await openWalletPass(h.feature, { tenantId: h.tenantId, inventoryLimit: licenseCount });
  await h.feature.setReadyLeaseLimitAutomation({ tenantId: h.tenantId, widgetName: pass.widget.name, readyLeaseLimit: licenseCount, expectedRevision: pass.widget.revision });
  const [entry] = await h.store.listPool(h.tenantId, { widgetId: pass.widget.widgetId, limit: 10 });
  const pacedWrite = createD1OperatorBulkWritePacer({ db: h.db, tenantId: h.tenantId, now: h.now, sleep: async ms => h.advance(ms) });
  const bulkExecution = { pacedWrite, readPoint: async (_session, id) => ({ ...h.rows.get(id) }) };
  return { h, pass, entry, bulkExecution, body: { widgetId: pass.widget.widgetId, licenseId: entry.licenseId } };
}

test('bulk create uses hardened issuer with paced settings and create', async t => {
  const { h, entry, bulkExecution, body } = await setup(t);
  const initial = h.now();
  h.faults.request = async (path, req) => {
    if (path !== LICENSE_PASS_CREATE_LEASE_COMMAND.path) return null;
    const start = new Date(h.now()).toISOString(), end = new Date(h.now() + 365.25 * 86400000).toISOString();
    h.leases.set(req.body.licenseId, { licenseId: req.body.licenseId, leaseCode: 'synthetic-value', startAt: start, endAt: end, sharePercentage: 45, minUptimePercentage: 50 });
    return { value: { id: 'synthetic-value', startAt: start, endAt: end } };
  };
  assert.equal((await h.feature.ownerBulkCreateCandidate({ tenantId: h.tenantId }, body, { bulkExecution })).status, 'skipped');
  assert.equal(h.metrics.settings, 0);
  const result = await h.feature.ownerBulkCreateCandidate({ tenantId: h.tenantId }, { ...body, dryRun: false }, { bulkExecution });
  assert.deepEqual(result, { status: 'created' });
  assert.ok(h.now() >= initial + 2000);
  assert.equal((await h.db.prepare("SELECT COUNT(*) AS n FROM license_pass_ready_leases WHERE entry_id=? AND state='ready'").bind(entry.entryId).first()).n, 1);
});

test('bulk RPC batch skips flagged targets and honors mid-batch Retry-After', async t => {
  const { executeBoundBulkCreates } = await import('./license-pass-operator-bulk-create.mjs');
  const { ProviderError } = await import('./provider-http.mjs');
  const { h, pass, bulkExecution } = await setup(t, 4);
  h.env.NODEHUB_LICENSE_PASS_BULK_RPC_ENABLED = '1';
  h.env.NODEHUB_LICENSE_PASS_BULK_BATCH_SIZE = '1';
  const entries = await h.store.listPool(h.tenantId, { widgetId: pass.widget.widgetId, limit: 10 });
  const ids = entries.map(row => row.licenseId);
  h.rows.get(ids[3]).flagged = true;
  const calls = [];
  h.faults.request = async (path, req) => {
    if (path !== '/rest/v1/rpc/licenses_bulk_create_license_leases') return null;
    calls.push([req.body.license_ids[0], h.now()]);
    if (req.body.license_ids[0] === ids[1]) throw Object.assign(new ProviderError('PROVIDER_HTTP_429', 429), { retryAfterMs: 7000 });
    return null;
  };
  const result = await executeBoundBulkCreates({ env: h.env, context: { tenantId: h.tenantId }, ids, widgetId: pass.widget.widgetId,
    tenantId: h.tenantId, subjectId: `owner-${h.tenantId}`, walletAddress: h.ownerWallet, store: h.store, feature: h.feature,
    now: h.now, dryRun: false, getProviderSession: async () => ({ tenantId: h.tenantId, subjectId: `owner-${h.tenantId}`, walletAddress: h.ownerWallet, accessToken: 'synthetic' }),
    readLicensePassBulkTarget: bulkExecution.readPoint, readLeaseCode: async (_session, id) => h.leases.get(id) ?? null, pacedWrite: bulkExecution.pacedWrite });
  assert.deepEqual(result.map(row => row.status), ['created', 'unknown_retry', 'created', 'skipped']);
  assert.equal(result[3].reason, 'ineligible');
  assert.deepEqual(calls.map(call => call[0]), ids.slice(0, 3));
  assert.ok(calls[2][1] - calls[1][1] >= 7000);
  assert.equal((await h.db.prepare('SELECT state FROM license_pass_pool WHERE entry_id=?').bind(entries[1].entryId).first()).state, 'quarantined_uncertain_create');
});

test('coordinated create classifies mixed results and excludes a flagged target', async t => {
  const { h, pass, bulkExecution } = await setup(t, 4);
  h.env.NODEHUB_LICENSE_PASS_BULK_RPC_ENABLED = '1';
  const entries = await h.store.listPool(h.tenantId, { widgetId: pass.widget.widgetId, limit: 10 });
  const ids = entries.map(row => row.licenseId), calls = [];
  h.rows.get(ids[3]).flagged = true;
  h.faults.beforeBulk = async req => {
    calls.push([...req.body.license_ids].sort());
    const operations = (await h.db.prepare("SELECT license_id FROM license_pass_ready_operations WHERE state='creating'").all()).results;
    assert.equal(operations.length, 3);
  };
  h.faults.bulkResponse = rows => [rows.find(row => row.license_id === ids[0]), { license_id: ids[1], success: false, lease_id: null, error: 'rejected' }];
  const result = await executeAuditedBulkCreates({ env: h.env, context: { tenantId: h.tenantId }, ids, widgetId: pass.widget.widgetId,
    tenantId: h.tenantId, subjectId: `owner-${h.tenantId}`, walletAddress: h.ownerWallet, store: h.store, feature: h.feature,
    now: h.now, dryRun: false, idempotencyKey: 'synthetic-mixed-create-key', ledger: createD1BulkItemLedger(h.db),
    getProviderSession: async () => ({ tenantId: h.tenantId, subjectId: `owner-${h.tenantId}`, walletAddress: h.ownerWallet, accessToken: 'synthetic' }),
    readLicensePassBulkTarget: bulkExecution.readPoint, readLeaseCode: async (_session, id) => h.leases.get(id) ?? null, pacedWrite: bulkExecution.pacedWrite });
  assert.deepEqual(result.map(row => row.status), ['created', 'unknown_retry', 'unknown_retry', 'skipped']);
  assert.equal(result[3].reason, 'ineligible');
  assert.deepEqual(calls, [ids.slice(0, 3).sort()]);
  const pool = await h.store.listPool(h.tenantId, { widgetId: pass.widget.widgetId, limit: 10 });
  assert.ok(pool.filter(row => [ids[1], ids[2]].includes(row.licenseId)).every(row => row.state === 'quarantined_uncertain_create'));
});

test('null multi-create response quarantines every dispatched item', async t => {
  const { executeBoundBulkCreates } = await import('./license-pass-operator-bulk-create.mjs');
  const { h, pass, bulkExecution } = await setup(t, 2);
  h.env.NODEHUB_LICENSE_PASS_BULK_RPC_ENABLED = '1';
  h.faults.bulkResponse = () => null;
  const ids = (await h.store.listPool(h.tenantId, { widgetId: pass.widget.widgetId, limit: 10 })).map(row => row.licenseId);
  const results = await executeBoundBulkCreates({ env: h.env, context: { tenantId: h.tenantId }, ids, widgetId: pass.widget.widgetId,
    tenantId: h.tenantId, subjectId: `owner-${h.tenantId}`, walletAddress: h.ownerWallet, store: h.store, feature: h.feature,
    now: h.now, dryRun: false, getProviderSession: async () => ({ tenantId: h.tenantId, subjectId: `owner-${h.tenantId}`, walletAddress: h.ownerWallet, accessToken: 'synthetic' }),
    readLicensePassBulkTarget: bulkExecution.readPoint, readLeaseCode: async (_session, id) => h.leases.get(id) ?? null, pacedWrite: bulkExecution.pacedWrite });
  assert.deepEqual(results.map(row => row.status), ['unknown_retry', 'unknown_retry']);
  assert.equal(h.metrics.bulkCalls, 1);
  assert.ok((await h.store.listPool(h.tenantId, { widgetId: pass.widget.widgetId, limit: 10 })).every(row => row.state === 'quarantined_uncertain_create'));
});

test('coordinated create separates different saved group terms', async t => {
  const { executeBoundBulkCreates } = await import('./license-pass-operator-bulk-create.mjs');
  const { h, pass, bulkExecution } = await setup(t, 2, [{ id: 'synthetic-group', name: 'Synthetic group', licenseIds: ['synthetic-0'] }]);
  h.env.NODEHUB_LICENSE_PASS_BULK_RPC_ENABLED = '1';
  const config = await h.store.readConfigByWidget(pass.widget.widgetId);
  await h.feature.ownerPassUpdate({ tenantId: h.tenantId }, { action: 'wallet-configure', widgetId: config.widgetId, expectedRevision: config.revision,
    explicitOptIn: true, inventoryLimit: 2, readyLeaseLimit: 2, groupOverrides: [{ groupId: 'synthetic-group', leaseTerms: { sharePercentage: 60 } }], name: config.name });
  const current = await h.store.readConfigByWidget(config.widgetId);
  await h.feature.ownerPassUpdate({ tenantId: h.tenantId }, { action: 'refresh-pool', widgetId: config.widgetId, expectedRevision: current.revision });
  const ids = (await h.store.listPool(h.tenantId, { widgetId: pass.widget.widgetId, limit: 10 })).map(row => row.licenseId), calls = [];
  h.faults.beforeBulk = async req => calls.push({ ids: req.body.license_ids, share: req.body.sharePercentage, at: h.now() });
  const results = await executeBoundBulkCreates({ env: h.env, context: { tenantId: h.tenantId }, ids, widgetId: pass.widget.widgetId,
    tenantId: h.tenantId, subjectId: `owner-${h.tenantId}`, walletAddress: h.ownerWallet, store: h.store, feature: h.feature,
    now: h.now, dryRun: false, getProviderSession: async () => ({ tenantId: h.tenantId, subjectId: `owner-${h.tenantId}`, walletAddress: h.ownerWallet, accessToken: 'synthetic' }),
    readLicensePassBulkTarget: bulkExecution.readPoint, readLeaseCode: async (_session, id) => h.leases.get(id) ?? null, pacedWrite: bulkExecution.pacedWrite });
  assert.deepEqual(results.map(row => row.status), ['created', 'created']);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map(call => call.share).sort(), [45, 60]);
  assert.ok(calls.every(call => call.ids.length === 1));
  assert.ok(calls[1].at - calls[0].at >= 2000);
});

test('bulk RPC flag selects a guarded singleton bulk create with readback', async t => {
  const { h, bulkExecution, body } = await setup(t);
  h.env.NODEHUB_LICENSE_PASS_BULK_RPC_ENABLED = '1';
  const result = await h.feature.ownerBulkCreateCandidate({ tenantId: h.tenantId }, { ...body, dryRun: false }, { bulkExecution });
  assert.deepEqual(result, { status: 'created' });
  assert.equal(h.metrics.bulkCalls, 1);
  assert.equal(h.metrics.createAttempts, 1);
});

for (const response of [null, [], [{ license_id: 'synthetic-0', success: false, error: 'rejected' }]]) {
  test('bulk RPC create quarantines unconfirmed response', async t => {
    const { h, entry, bulkExecution, body } = await setup(t);
    h.env.NODEHUB_LICENSE_PASS_BULK_RPC_ENABLED = '1';
    h.faults.bulkResponse = () => response;
    assert.equal((await h.feature.ownerBulkCreateCandidate({ tenantId: h.tenantId }, { ...body, dryRun: false }, { bulkExecution })).status, 'unknown_retry');
    assert.equal((await h.db.prepare('SELECT state FROM license_pass_pool WHERE entry_id=?').bind(entry.entryId).first()).state, 'quarantined_uncertain_create');
  });
}

test('bulk RPC create quarantines when response and readback codes differ', async t => {
  const { h, entry, bulkExecution, body } = await setup(t);
  h.env.NODEHUB_LICENSE_PASS_BULK_RPC_ENABLED = '1';
  h.faults.bulkResponse = rows => rows.map(row => ({ ...row, lease_id: 'different-synthetic-code' }));
  assert.equal((await h.feature.ownerBulkCreateCandidate({ tenantId: h.tenantId }, { ...body, dryRun: false }, { bulkExecution })).status, 'unknown_retry');
  assert.equal((await h.db.prepare('SELECT state FROM license_pass_pool WHERE entry_id=?').bind(entry.entryId).first()).state, 'quarantined_uncertain_create');
});

test('bulk RPC create timeout remains uncertain even if a lease appears on readback', async t => {
  const { h, entry, bulkExecution, body } = await setup(t);
  h.env.NODEHUB_LICENSE_PASS_BULK_RPC_ENABLED = '1';
  h.faults.request = async (path, req) => {
    if (path !== '/rest/v1/rpc/licenses_bulk_create_license_leases') return null;
    const id = req.body.license_ids[0], startAt = new Date(h.now()).toISOString();
    h.leases.set(id, { licenseId: id, leaseCode: 'synthetic-unconfirmed', startAt,
      endAt: new Date(h.now() + 365.25 * 86400000).toISOString(), sharePercentage: 45, minUptimePercentage: 50 });
    throw new Error('SYNTHETIC_TIMEOUT');
  };
  assert.equal((await h.feature.ownerBulkCreateCandidate({ tenantId: h.tenantId }, { ...body, dryRun: false }, { bulkExecution })).status, 'unknown_retry');
  assert.equal((await h.db.prepare('SELECT state FROM license_pass_pool WHERE entry_id=?').bind(entry.entryId).first()).state, 'quarantined_uncertain_create');
  assert.equal((await h.db.prepare("SELECT COUNT(*) AS n FROM license_pass_ready_leases WHERE entry_id=? AND state='ready'").bind(entry.entryId).first()).n, 0);
});

test('bulk create quarantines an ambiguous provider response', async t => {
  const { h, entry, bulkExecution, body } = await setup(t);
  const result = await h.feature.ownerBulkCreateCandidate({ tenantId: h.tenantId }, { ...body, dryRun: false }, { bulkExecution });
  assert.deepEqual(result, { status: 'unknown_retry' });
  const row = await h.db.prepare('SELECT state FROM license_pass_pool WHERE entry_id=?').bind(entry.entryId).first();
  assert.equal(row.state, 'quarantined_uncertain_create');
});

test('bound bulk create resolves the target before using the hardened issuer', async t => {
  const { executeBoundBulkCreates } = await import('./license-pass-operator-bulk-create.mjs');
  const { h, pass, entry, bulkExecution } = await setup(t);
  h.faults.request = async (path, req) => {
    if (path !== LICENSE_PASS_CREATE_LEASE_COMMAND.path) return null;
    const start = new Date(h.now()).toISOString(), end = new Date(h.now() + 365.25 * 86400000).toISOString();
    h.leases.set(req.body.licenseId, { licenseId: req.body.licenseId, leaseCode: 'synthetic-value', startAt: start, endAt: end, sharePercentage: 45, minUptimePercentage: 50 });
    return { value: { id: 'synthetic-value', startAt: start, endAt: end } };
  };
  const args = { env: h.env, context: { tenantId: h.tenantId }, ids: [entry.licenseId], widgetId: pass.widget.widgetId,
    tenantId: h.tenantId, subjectId: `owner-${h.tenantId}`, walletAddress: h.ownerWallet, store: h.store, feature: h.feature, now: h.now,
    getProviderSession: async () => ({ tenantId: h.tenantId, subjectId: `owner-${h.tenantId}`, walletAddress: h.ownerWallet, accessToken: 'synthetic' }),
    readLicensePassBulkTarget: bulkExecution.readPoint, readLeaseCode: async (_session, id) => h.leases.get(id) ?? null, pacedWrite: bulkExecution.pacedWrite };
  assert.deepEqual(await executeBoundBulkCreates(args), [{ id: entry.licenseId, status: 'skipped', reason: 'dry_run' }]);
  assert.equal(h.metrics.settings, 0);
  assert.deepEqual(await executeBoundBulkCreates({ ...args, dryRun: false }), [{ id: entry.licenseId, status: 'created' }]);
});

test('audited bulk create records dry runs, fences dispatch and replays without writing', async t => {
  const { h, pass, entry, bulkExecution } = await setup(t);
  h.env.NODEHUB_LICENSE_PASS_BULK_RPC_ENABLED = '1';
  const args = { env: h.env, context: { tenantId: h.tenantId }, ids: [entry.licenseId], widgetId: pass.widget.widgetId,
    tenantId: h.tenantId, subjectId: `owner-${h.tenantId}`, walletAddress: h.ownerWallet, store: h.store, feature: h.feature, now: h.now,
    idempotencyKey: 'synthetic-create-key-123', ledger: createD1BulkItemLedger(h.db),
    getProviderSession: async () => ({ tenantId: h.tenantId, subjectId: `owner-${h.tenantId}`, walletAddress: h.ownerWallet, accessToken: 'synthetic' }),
    readLicensePassBulkTarget: bulkExecution.readPoint, readLeaseCode: async (_session, id) => h.leases.get(id) ?? null, pacedWrite: bulkExecution.pacedWrite };
  assert.deepEqual(await executeAuditedBulkCreates(args), [{ id: entry.licenseId, status: 'skipped', reason: 'dry_run' }]);
  assert.deepEqual(await executeAuditedBulkCreates({ ...args, dryRun: false }), [{ id: entry.licenseId, status: 'created' }]);
  assert.deepEqual(await executeAuditedBulkCreates({ ...args, dryRun: false }), [{ id: entry.licenseId, status: 'created' }]);
  assert.equal(h.metrics.createAttempts, 1);
  const audits = (await h.db.prepare('SELECT status FROM license_pass_bulk_item_audit ORDER BY rowid').all()).results;
  assert.deepEqual(audits.map(row => row.status), ['skipped', 'created', 'created']);
});

test('audited bulk create fails closed if the audit cannot start', async t => {
  const { h, pass, entry, bulkExecution } = await setup(t);
  const result = await executeAuditedBulkCreates({ env: h.env, context: { tenantId: h.tenantId }, ids: [entry.licenseId],
    widgetId: pass.widget.widgetId, tenantId: h.tenantId, idempotencyKey: 'synthetic-create-key-456', dryRun: false,
    ledger: { beginAudit: async () => { throw new Error('unavailable'); }, reserve: async () => { throw new Error('unexpected'); },
      finish: async () => false, finishAudit: async () => false }, feature: h.feature, store: h.store, pacedWrite: bulkExecution.pacedWrite });
  assert.deepEqual(result, [{ id: entry.licenseId, status: 'unknown_retry' }]);
  assert.equal(h.metrics.createAttempts, 0);
  assert.equal(h.metrics.settings, 0);
});

test('audited bulk create replays a skipped target without dispatching after it changes', async t => {
  const { h, pass, entry, bulkExecution } = await setup(t);
  h.rows.get(entry.licenseId).flagged = true;
  const args = { env: h.env, context: { tenantId: h.tenantId }, ids: [entry.licenseId], widgetId: pass.widget.widgetId,
    tenantId: h.tenantId, subjectId: `owner-${h.tenantId}`, walletAddress: h.ownerWallet, store: h.store, feature: h.feature, now: h.now,
    idempotencyKey: 'synthetic-skipped-key-123', dryRun: false, ledger: createD1BulkItemLedger(h.db),
    getProviderSession: async () => ({ tenantId: h.tenantId, subjectId: `owner-${h.tenantId}`, walletAddress: h.ownerWallet, accessToken: 'synthetic' }),
    readLicensePassBulkTarget: bulkExecution.readPoint, readLeaseCode: async (_session, id) => h.leases.get(id) ?? null, pacedWrite: bulkExecution.pacedWrite };
  const expected = [{ id: entry.licenseId, status: 'skipped', reason: 'ineligible' }];
  assert.deepEqual(await executeAuditedBulkCreates(args), expected);
  h.rows.get(entry.licenseId).flagged = false;
  assert.deepEqual(await executeAuditedBulkCreates(args), expected);
  assert.equal(h.metrics.createAttempts, 0);
});

test('bulk create honors a create rate limit and keeps the target quarantined', async t => {
  const { ProviderError } = await import('./provider-http.mjs');
  const { h, entry, bulkExecution, body } = await setup(t);
  let attempts = 0;
  h.faults.request = async path => {
    if (path !== LICENSE_PASS_CREATE_LEASE_COMMAND.path) return null;
    attempts++;
    throw Object.assign(new ProviderError('PROVIDER_HTTP_429', 429), { retryAfterMs: 7000 });
  };
  const initial = h.now();
  assert.deepEqual(await h.feature.ownerBulkCreateCandidate({ tenantId: h.tenantId }, { ...body, dryRun: false }, { bulkExecution }), { status: 'unknown_retry' });
  assert.equal(attempts, 1);
  const pacing = await h.db.prepare('SELECT next_write_at FROM license_pass_admin_write_pacing WHERE tenant_id=?').bind(h.tenantId).first();
  assert.equal(pacing.next_write_at, initial + 9000);
  const pool = await h.db.prepare('SELECT state FROM license_pass_pool WHERE entry_id=?').bind(entry.entryId).first();
  assert.equal(pool.state, 'quarantined_uncertain_create');
});

test('bound bulk create excludes flagged targets and the feature flag defaults off', async t => {
  const { executeBoundBulkCreates } = await import('./license-pass-operator-bulk-create.mjs');
  const { h, pass, entry, bulkExecution, body } = await setup(t);
  const args = { env: h.env, context: { tenantId: h.tenantId }, ids: [entry.licenseId], widgetId: pass.widget.widgetId,
    tenantId: h.tenantId, subjectId: `owner-${h.tenantId}`, walletAddress: h.ownerWallet, store: h.store, feature: h.feature, now: h.now,
    getProviderSession: async () => ({ tenantId: h.tenantId, subjectId: `owner-${h.tenantId}`, walletAddress: h.ownerWallet, accessToken: 'synthetic' }),
    readLicensePassBulkTarget: async (_session, id) => ({ ...h.rows.get(id), flagged: true }),
    readLeaseCode: async (_session, id) => h.leases.get(id) ?? null, pacedWrite: bulkExecution.pacedWrite };
  assert.deepEqual(await executeBoundBulkCreates({ ...args, dryRun: false }), [{ id: entry.licenseId, status: 'skipped', reason: 'ineligible' }]);
  assert.equal(h.metrics.settings, 0);
  h.env.NODEHUB_LICENSE_PASS_BULK_ENABLED = '0';
  assert.equal((await h.feature.ownerBulkCreateCandidate({ tenantId: h.tenantId }, { ...body, dryRun: false }, { bulkExecution })).status, 'refused');
  assert.equal(h.metrics.settings, 0);
});

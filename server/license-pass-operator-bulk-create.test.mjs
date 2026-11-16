import test from 'node:test';
import assert from 'node:assert/strict';
import { d1ReadyHarness, openWalletPass } from './test-fixtures/license-pass-burst.mjs';
import { LICENSE_PASS_CREATE_LEASE_COMMAND } from './license-pass-provider.mjs';
import { createD1OperatorBulkWritePacer } from './storage/d1-license-pass-operator-bulk-pacing.mjs';

async function setup(t) {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'info', () => {});
  const h = d1ReadyHarness({ licenseCount: 1, envPatch: { NODEHUB_LICENSE_PASS_BULK_ENABLED: '1', NODEHUB_LICENSE_PASS_CREATE_HARDENING: '1' } });
  t.after(h.close);
  const pass = await openWalletPass(h.feature, { tenantId: h.tenantId, inventoryLimit: 1 });
  await h.feature.setReadyLeaseLimitAutomation({ tenantId: h.tenantId, widgetName: pass.widget.name, readyLeaseLimit: 1, expectedRevision: pass.widget.revision });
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

test('bulk create quarantines an ambiguous provider response', async t => {
  const { h, entry, bulkExecution, body } = await setup(t);
  const result = await h.feature.ownerBulkCreateCandidate({ tenantId: h.tenantId }, { ...body, dryRun: false }, { bulkExecution });
  assert.deepEqual(result, { status: 'unknown_retry' });
  const row = await h.db.prepare('SELECT state FROM license_pass_pool WHERE entry_id=?').bind(entry.entryId).first();
  assert.equal(row.state, 'quarantined_uncertain_create');
});

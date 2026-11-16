import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createSqliteD1 } from './d1-sqlite-shim.mjs';
import { createD1BulkItemLedger } from './d1-license-pass-bulk-ledger.mjs';

function setup(t) {
  const db = createSqliteD1();
  t.after(() => db.close());
  db.exec(readFileSync(new URL('../../migrations/0062_license_pass_bulk_item_ledger.sql', import.meta.url), 'utf8'));
  return { db, ledger: createD1BulkItemLedger(db) };
}

test('durable item key permits one dispatch and refuses conflicts or interrupted replays', async t => {
  const { db, ledger } = setup(t), args = { keyHash: 'key', targetHash: 'target', at: '2026-01-01' };
  assert.deepEqual(await ledger.reserve(args), { acquired: true });
  assert.deepEqual(await ledger.reserve(args), { acquired: false, status: 'unknown_retry' });
  assert.deepEqual(await ledger.reserve({ ...args, targetHash: 'other' }), { acquired: false, status: 'refused' });
  assert.equal(await ledger.finish({ ...args, status: 'created' }), true);
  assert.deepEqual(await ledger.reserve(args), { acquired: false, status: 'created' });
  assert.equal(await ledger.finish({ ...args, status: 'refused' }), false);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM license_pass_bulk_item_keys').first()).n, 1);
});

test('each audit is started before completion and rejects duplicate settlement', async t => {
  const { db, ledger } = setup(t), args = { auditId: 'audit', keyHash: 'key', targetHash: 'target', dryRun: true, at: '2026-01-01' };
  assert.equal(await ledger.beginAudit(args), true);
  assert.equal(await ledger.finishAudit({ ...args, status: 'skipped' }), true);
  assert.equal(await ledger.finishAudit({ ...args, status: 'created' }), false);
  assert.deepEqual({ ...await db.prepare('SELECT dry_run, status FROM license_pass_bulk_item_audit').first() }, { dry_run: 1, status: 'skipped' });
});

test('a skipped item replays its bounded reason without reopening the key', async t => {
  const { ledger } = setup(t), args = { keyHash: 'skip-key', targetHash: 'target', at: '2026-01-01' };
  assert.equal((await ledger.reserve(args)).acquired, true);
  assert.equal(await ledger.finish({ ...args, status: 'skipped', reason: 'ineligible' }), true);
  assert.deepEqual(await ledger.reserve(args), { acquired: false, status: 'skipped', reason: 'ineligible' });
});

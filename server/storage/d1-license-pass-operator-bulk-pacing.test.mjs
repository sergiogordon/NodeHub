import test from 'node:test';
import assert from 'node:assert/strict';
import { createSqliteD1 } from './d1-sqlite-shim.mjs';
import { createD1OperatorBulkWritePacer } from './d1-license-pass-operator-bulk-pacing.mjs';
import { reserveAdminAliasWrite } from './d1-license-pass-admin-terms.mjs';

test('bulk writers share the durable owner pacing schedule and defer on 429', async t => {
  const db = createSqliteD1(); t.after(() => db.close());
  db.exec('CREATE TABLE license_pass_admin_write_pacing (tenant_id TEXT PRIMARY KEY, next_write_at INTEGER NOT NULL)');
  let clock = 0;
  const args = { db, tenantId: 'tenant', now: () => clock, sleep: async ms => { clock += ms; } };
  const first = createD1OperatorBulkWritePacer(args), second = createD1OperatorBulkWritePacer(args);
  assert.equal(await reserveAdminAliasWrite(db, 'tenant', clock), true);
  await first(async () => {});
  assert.equal(clock, 2000);
  await assert.rejects(second(async () => { throw Object.assign(new Error(), { status: 429, retryAfterMs: 5000 }); }));
  assert.equal(clock, 4000);
  await first(async () => {});
  assert.equal(clock, 10000);
  assert.equal(await reserveAdminAliasWrite(db, 'tenant', clock), false);
});

test('lost durable pacing row blocks further writes after a rate limit', async t => {
  const db = createSqliteD1(); t.after(() => db.close());
  db.exec('CREATE TABLE license_pass_admin_write_pacing (tenant_id TEXT PRIMARY KEY, next_write_at INTEGER NOT NULL)');
  const paced = createD1OperatorBulkWritePacer({ db, tenantId: 'tenant', now: () => 0, sleep: async () => {} });
  await assert.rejects(paced(async () => {
    db.exec('DELETE FROM license_pass_admin_write_pacing');
    throw Object.assign(new Error(), { status: 429 });
  }), /BULK_PACER_UNAVAILABLE/);
  await assert.rejects(paced(async () => {}), /BULK_PACER_UNAVAILABLE/);
});

test('a slow preflight holds the durable fence until two seconds after the write', async t => {
  const db = createSqliteD1(); t.after(() => db.close());
  db.exec('CREATE TABLE license_pass_admin_write_pacing (tenant_id TEXT PRIMARY KEY, next_write_at INTEGER NOT NULL)');
  let clock = 0, enter, release;
  const entered = new Promise(resolve => { enter = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const options = { db, tenantId: 'tenant', now: () => clock, sleep: async ms => { clock += ms; } };
  const first = createD1OperatorBulkWritePacer(options), second = createD1OperatorBulkWritePacer({ ...options, wait: false });
  const writes = [];
  const ongoing = first(async () => { enter(); await gate; writes.push(clock); });
  await entered;
  clock = 5000;
  assert.equal(await reserveAdminAliasWrite(db, 'tenant', clock), false);
  await assert.rejects(second(async () => { writes.push(clock); }), /BULK_PACER_BUSY/);
  release(); await ongoing;
  clock = 6999;
  await assert.rejects(second(async () => { writes.push(clock); }), /BULK_PACER_BUSY/);
  clock = 7000;
  await second(async () => { writes.push(clock); });
  assert.deepEqual(writes, [5000, 7000]);
});

test('a stranded fence does not expire or permit another write', async t => {
  const db = createSqliteD1(); t.after(() => db.close());
  db.exec('CREATE TABLE license_pass_admin_write_pacing (tenant_id TEXT PRIMARY KEY, next_write_at INTEGER NOT NULL)');
  await db.prepare('INSERT INTO license_pass_admin_write_pacing VALUES (?, ?)').bind('tenant', Number.MAX_SAFE_INTEGER).run();
  let called = false;
  const paced = createD1OperatorBulkWritePacer({ db, tenantId: 'tenant', now: () => Date.now(), sleep: async () => {}, wait: false });
  await assert.rejects(paced(async () => { called = true; }), /BULK_PACER_BUSY/);
  assert.equal(called, false);
});

test('a falsy thrown value remains a failed write and still advances pacing', async t => {
  const db = createSqliteD1(); t.after(() => db.close());
  db.exec('CREATE TABLE license_pass_admin_write_pacing (tenant_id TEXT PRIMARY KEY, next_write_at INTEGER NOT NULL)');
  const paced = createD1OperatorBulkWritePacer({ db, tenantId: 'tenant', now: () => 100, sleep: async () => {} });
  let caught = false;
  try { await paced(async () => { throw null; }); } catch (error) { caught = true; assert.equal(error, null); }
  assert.equal(caught, true);
  assert.equal((await db.prepare('SELECT next_write_at FROM license_pass_admin_write_pacing WHERE tenant_id = ?').bind('tenant').first()).next_write_at, 2100);
});

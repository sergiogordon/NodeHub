import test from 'node:test';
import assert from 'node:assert/strict';
import { createSqliteD1 } from './d1-sqlite-shim.mjs';
import { readMigrations } from './migration-fixtures.mjs';

test('0053 preserves populated legacy operations and adds only nullable batch evidence',async t=>{
  const db=createSqliteD1();t.after(()=>db.close());
  const migrations=readMigrations(),bulk=migrations.find(x=>x.name==='0053_license_pass_bulk_operations.sql');
  db.exec(migrations.filter(x=>x!==bulk).map(x=>x.sql).join('\n'));
  db.exec(`INSERT INTO license_pass_ready_operations(operation_id,tenant_id,widget_id,entry_id,license_id,config_revision,terms_json,state,created_at,expires_at,updated_at)
    VALUES('lpo_legacy_fixture','acct_fixture','lpw_fixture','lpe_fixture','license-fixture',1,
    '{"sharePercentage":45,"durationMonths":12,"minUptimePercentage":55,"marketplaceOn":false}',
    'uncertain','2026-10-01T00:00:00.000Z','2026-10-01T00:05:00.000Z','2026-10-01T00:00:00.000Z');`);
  const before=await db.prepare('SELECT * FROM license_pass_ready_operations').first();
  db.exec(bulk.sql);
  const after=await db.prepare('SELECT * FROM license_pass_ready_operations').first();
  for(const [key,value]of Object.entries(before))assert.equal(after[key],value);
  for(const key of ['batch_id','batch_size','egress_at','provider_outcome','provider_error_code','response_code_hmac'])assert.equal(after[key],null);
  assert.throws(()=>db.exec("UPDATE license_pass_ready_operations SET batch_size=4"));
  assert.throws(()=>db.exec("UPDATE license_pass_ready_operations SET provider_outcome='guessed'"));
  assert.throws(()=>db.exec("UPDATE license_pass_ready_operations SET response_code_hmac='plaintext-code'"));
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='index' AND name='license_pass_ready_operations_batch'").first()).n,1);
});

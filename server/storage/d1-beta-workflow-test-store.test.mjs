import assert from 'node:assert/strict';
import { beforeEach, afterEach, test } from 'node:test';
import { createSqliteD1 } from './d1-sqlite-shim.mjs';
import { readMigrationSql } from './migration-fixtures.mjs';
import { createD1BetaWorkflowTestStore } from './d1-beta-workflow-test-store.mjs';
import { parseBetaTestCommand } from '../beta-workflow-tests.mjs';
let db, store;
const cmd = (revision = 0, id = 'synthetic-mutation-01', module = 'community') => parseBetaTestCommand({module,command:{action:'reset'},expectedRevision:revision,mutationId:id});
beforeEach(async () => {
  db = createSqliteD1(); db.exec(readMigrationSql());
  for (const id of ['acct_'+ 'a'.repeat(32),'acct_'+ 'b'.repeat(32)]) await db.prepare('INSERT INTO accounts (id, unetwork_subject, wallet_address, plan_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').bind(id,id,'0x'+(id.endsWith('a')?'a':'b').repeat(40),'pilot','2026-10-08','2026-10-08').run();
  store = createD1BetaWorkflowTestStore({db,storageKey:'8a'.repeat(32)});
});
afterEach(() => db.close());
test('empty test state has no writes or real record semantics', async () => {
  const value = await store.load('acct_'+ 'a'.repeat(32));
  assert.equal(value.revision,0); assert.equal(value.mode,'synthetic'); assert.equal(value.rewards.providerSemanticsVerified,false);
  assert.equal((await db.prepare('SELECT count(*) AS n FROM beta_workflow_tests').first()).n,0);
});
test('encrypted state persists in a fresh store without exposing tenant data', async () => {
  const saved = await store.mutate('acct_'+ 'a'.repeat(32),cmd());
  const fresh = createD1BetaWorkflowTestStore({db,storageKey:'8a'.repeat(32)});
  assert.deepEqual(await fresh.load('acct_'+ 'a'.repeat(32)),saved);
  assert.equal((await fresh.load('acct_'+ 'b'.repeat(32))).revision,0);
  const row = await db.prepare('SELECT state_enc FROM beta_workflow_tests WHERE account_id = ?').bind('acct_'+ 'a'.repeat(32)).first();
  assert.match(row.state_enc,/^v1\./); assert.ok(!row.state_enc.includes('synthetic'));
});
test('same request replay is idempotent, changed request cannot reuse its id', async () => {
  const saved = await store.mutate('acct_'+ 'a'.repeat(32),cmd());
  assert.deepEqual(await store.mutate('acct_'+ 'a'.repeat(32),cmd()),saved);
  await assert.rejects(store.mutate('acct_'+ 'a'.repeat(32),cmd(0,'synthetic-mutation-01','triage')),e=>e.code==='BETA_TEST_MUTATION_REUSED');
});
test('stale revisions conflict and simultaneous writers have one winner', async () => {
  const results = await Promise.allSettled([store.mutate('acct_'+ 'a'.repeat(32),cmd()),store.mutate('acct_'+ 'a'.repeat(32),cmd(0,'synthetic-mutation-02'))]);
  assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(results.find(x=>x.status==='rejected').reason.code,'BETA_TEST_STATE_CHANGED');
  assert.equal((await store.load('acct_'+ 'a'.repeat(32))).revision,1);
});
test('ciphertext copied to another account or revision is refused', async () => {
  await store.mutate('acct_'+ 'a'.repeat(32),cmd());
  const row = await db.prepare('SELECT state_enc FROM beta_workflow_tests WHERE account_id = ?').bind('acct_'+ 'a'.repeat(32)).first();
  await db.prepare('INSERT INTO beta_workflow_tests (account_id, revision, state_enc, updated_at) VALUES (?, ?, ?, ?)').bind('acct_'+ 'b'.repeat(32),1,row.state_enc,'2026-10-08').run();
  await assert.rejects(store.load('acct_'+ 'b'.repeat(32)),/STORAGE_DECRYPT_FAILED/);
  await db.prepare('UPDATE beta_workflow_tests SET revision = 2 WHERE account_id = ?').bind('acct_'+ 'a'.repeat(32)).run();
  await assert.rejects(store.load('acct_'+ 'a'.repeat(32)),/STORAGE_DECRYPT_FAILED/);
});
test('foreign account, invalid commands and arbitrary client state cannot persist', async () => {
  await assert.rejects(store.mutate('nonexistent',cmd()),/FOREIGN KEY/);
  for (const patch of [{tenantId:'acct_'+ 'b'.repeat(32)},{module:'__proto__'},{expectedRevision:-1},{mutationId:'bad'}, {command:[]}]) assert.throws(()=>parseBetaTestCommand({...cmd(),...patch}),e=>e.code==='BETA_TEST_COMMAND_INVALID');
  await assert.rejects(store.mutate('acct_'+ 'a'.repeat(32),parseBetaTestCommand({...cmd(),command:{action:'reset',state:{customer:'real'}}})),e=>e.code==='BETA_TEST_COMMAND_INVALID');
});
test('reset affects only one synthetic workflow and receipt history stays bounded', async () => {
  const action = parseBetaTestCommand({...cmd(0,'synthetic-mutation-r1','rewards'),command:{action:'run_review'}});
  await store.mutate('acct_'+ 'a'.repeat(32),action);
  const saved = await store.mutate('acct_'+ 'a'.repeat(32),cmd(1));
  assert.equal(saved.rewards.runCount,1);
  for (let i=2;i<21;i++) await store.mutate('acct_'+ 'a'.repeat(32),cmd(i,`synthetic-mutation-${i.toString().padStart(3,'0')}`));
  assert.equal((await store.load('acct_'+ 'a'.repeat(32))).revision,21);
  await assert.rejects(store.mutate('acct_'+ 'a'.repeat(32),action),e=>e.code==='BETA_TEST_STATE_CHANGED');
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { createMessageScanService, createMessageScanStore } from './message-scan.mjs';
import { createD1MessageScanStore } from './storage/d1-message-scan-store.mjs';
import { createSqliteD1 } from './storage/d1-sqlite-shim.mjs';
import { readMigrationSql } from './storage/migration-fixtures.mjs';
import { continueMessageScan, getMessageScanStatus } from '../src/lib/bff-client.ts';
const candidate = { conversationId: 'thread', licenseId: 'license', providerMessageId: 'message' };
const args = { tenantId: 'account', startedBy: 'operator' };
const make = (store, discover, triage = async () => ({ state: 'drafts_ready', draft: 'local suggestion' })) => createMessageScanService({store, discover, triage});

test('archived-only first page is resumable; later page checks real candidates without replay', async () => {
  const cursors = [], store = createMessageScanStore();
  let calls = 0;
  const service = make(store, async ({context}) => { cursors.push(context?.messageCursor ?? null); return context?.messageCursor ? { candidates: [candidate], nextCursor: null, coverage: {state:'complete'} } : {candidates:[],nextCursor:'cursor-04',coverage:{state:'partial',reason:'MORE_UNREAD_CONVERSATIONS'}}; }, async () => {calls++;return {state:'drafts_ready',draft:'local'};});
  const first = await service.scan(args);
  assert.equal(first.run.state,'partial');assert.equal(first.run.nextCursor,'cursor-04');
  assert.equal(service.status({...args,runId:first.run.runId}).run.nextCursor,'cursor-04');
  assert.throws(() => service.status({tenantId:'foreign',runId:first.run.runId}),{code:'MESSAGE_SCAN_RUN_NOT_FOUND'});
  await assert.rejects(service.startContinuation({...args, startedBy:'another-operator',runId:first.run.runId}),{code:'MESSAGE_SCAN_NOT_RESUMABLE'});
  const completed = await (await service.startContinuation({...args,runId:first.run.runId})).result;
  assert.equal(completed.run.state,'completed');assert.equal(completed.run.processedCount,1);assert.equal(calls,1);assert.equal(completed.items.length,1);
  assert.deepEqual(cursors,[null,'cursor-04']);
  await assert.rejects(service.startContinuation({...args,runId:first.run.runId}),{code:'MESSAGE_SCAN_NOT_RESUMABLE'});
});

test('empty complete inbox stays complete; discovery failure preserves the resumable cursor', async () => {
  const empty = await make(createMessageScanStore(),async()=>({candidates:[],coverage:{state:'complete'}})).scan(args);
  assert.equal(empty.run.state,'completed');assert.equal(empty.run.nextCursor,null);
  let attempt = 0;
  const service = make(createMessageScanStore(), async ({context}) => {
    if (!context?.messageCursor) return {candidates:[candidate],nextCursor:'cursor-04',coverage:{state:'partial'}};
    if (++attempt === 1) throw Object.assign(new Error('expired'),{code:'SIGN_IN_REQUIRED',status:401});
    return {candidates:[],coverage:{state:'complete'}};
  });
  const first = await service.scan(args);
  await assert.rejects((await service.startContinuation({...args,runId:first.run.runId})).result,{code:'SIGN_IN_REQUIRED'});
  const failed = service.status({...args,runId:first.run.runId});
  assert.equal(failed.run.nextCursor,'cursor-04');assert.equal(failed.items.length,1);
  const final = await (await service.startContinuation({...args,runId:first.run.runId})).result;
  assert.equal(final.run.processedCount,1);assert.equal(final.items.length,1);assert.equal(final.run.state,'completed');
});

test('D1 reload retains continuation; atomic claim prevents concurrent page dispatch', async () => {
  const db=createSqliteD1();db.exec(readMigrationSql());
  try {
    const writer=createD1MessageScanStore({db});await writer.hydrate();
    const first=await make(writer,async()=>({candidates:[],coverage:{state:'partial'},nextCursor:'cursor-04'})).scan(args);await writer.flush();
    const a=createD1MessageScanStore({db}),b=createD1MessageScanStore({db});await Promise.all([a.hydrate(),b.hydrate()]);
    assert.equal(a.readRun({...args,runId:first.run.runId}).nextCursor,'cursor-04');
    const claims=await Promise.allSettled([a.claimContinuation({...args,runId:first.run.runId,cursor:'cursor-04'}),b.claimContinuation({...args,runId:first.run.runId,cursor:'cursor-04'})]);
    assert.equal(claims.filter(v=>v.status==='fulfilled').length,1);
    assert.equal(claims.filter(v=>v.status==='rejected')[0].reason.code,'MESSAGE_SCAN_NOT_RESUMABLE');
  }finally{db.close();}
});

test('client continuation uses only run identity and carries authorization/cancellation failures', async () => {
  let called;
  await assert.rejects(continueMessageScan('scan-id',async(url,options)=>{called={url,options};return Response.json({error:{code:'SIGN_IN_REQUIRED'}},{status:401});}),{status:401});
  assert.equal(called.url,'/api/licenses/messaging/scan');assert.deepEqual(JSON.parse(called.options.body),{runId:'scan-id'});assert.equal(called.options.credentials,'same-origin');
  const controller=new AbortController();controller.abort();let calls=0;
  await assert.rejects(getMessageScanStatus('scan-id',async()=>{calls++;},controller.signal));assert.equal(calls,0);
});

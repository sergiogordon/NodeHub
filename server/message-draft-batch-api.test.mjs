import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMessageDraftBatchApi } from './message-draft-batch-api.mjs';
test('API closed commands cannot supply tenant, recipient, run, key or unbounded candidate lists', async()=>{
  const api=createMessageDraftBatchApi({ available: () => true,ownerBeta:{available:false},supportRuns:{},liveData:{},assertDrafting:()=>{},assertSession:()=>{}}),session={tenantId:'tenant',subjectId:'owner'};
  for(const body of [{action:'start',requestId:'key',limit:4,tenantId:'foreign'},{action:'advance',batchId:'batch',runId:'foreign'},{action:'send'},{action:'start',requestId:'key',limit:50},{action:'start',requestId:'key',limit:4,candidates:[]}])await assert.rejects(api.command(session,body),{code:'MESSAGE_BATCH_REQUEST_INVALID'});
  await assert.rejects(api.read(session,new URLSearchParams('itemId=a&itemId=b')),{code:'MESSAGE_BATCH_QUERY_INVALID'});
});
test('beta batch calls existing canonical native service and checks paused gate every dispatch',async()=>{
  let gates=0,calls=0;const session={tenantId:'tenant',subjectId:'owner'},candidate={licenseId:'license',conversationId:'thread'};
  const api=createMessageDraftBatchApi({ available: () => true,ownerBeta:{available:true,assertDrafting:()=>{gates++;},service:{create:async()=>{calls++;return{runId:'native',availability:'generated',reason:null};}}},supportRuns:{create:()=>{throw new Error('wrong executor');}},assertDrafting:()=>{},assertSession:()=>{},liveData:{readUnreadMessagingConversationPage:async()=>({candidates:[candidate],nextCursor:null}),readOwnedMessagingTarget:async(_,row)=>({...row,leaseId:'lease',eligibility:{isEligible:true}}),readMessagingConversation:async()=>({conversation:{id:'thread',licenseId:'license',leaseId:'lease',unoUserId:'owner',uloUserId:'customer'},hasMore:false,messages:[{id:'latest',senderUserId:'customer',body:'Help',sentAt:'2026-10-09T10:00:00Z'}]})}});
  const {batch}=await api.command(session,{action:'start',requestId:'click',limit:1});const result=await api.command(session,{action:'advance',batchId:batch.batchId});
  assert.equal(calls,1);assert.ok(gates>=3);assert.equal(result.batch.items[0].runId,'native');assert.equal(result.batch.items[0].requestKey,undefined);assert.equal(result.batch.queue,undefined);
});
test('default-off readiness never touches missing schema; flag, restricted beta and exact owner all required',async()=>{
  const {messageDraftBatchAvailable,MESSAGE_DRAFT_BATCH_OWNER}=await import('./message-draft-batch-api.mjs');
  const session={tenantId:MESSAGE_DRAFT_BATCH_OWNER,subjectId:'5cdd5a7f-f218-4bf0-bd45-11c7968900f3'};
  const db={prepare(){throw new Error('missing beta schema must not be queried');}};
  const api=createMessageDraftBatchApi({db,storageKey:'unused',ownerBeta:{available:false},liveData:{},supportRuns:{}});
  assert.deepEqual(await api.read(session,new URLSearchParams()),{available:false,batch:null,run:null});
  await assert.rejects(api.command(session,{action:'start',requestId:'click',limit:1}),{code:'MESSAGE_BATCH_UNAVAILABLE'});
  for(const [env,beta,current,expected] of [[{},true,session,false],[{NODEHUB_MESSAGE_DRAFT_BATCH_ENABLED:'1'},false,session,false],[{NODEHUB_MESSAGE_DRAFT_BATCH_ENABLED:'1'},true,{tenantId:'foreign',subjectId:session.subjectId},false],[{NODEHUB_MESSAGE_DRAFT_BATCH_ENABLED:'1'},true,{tenantId:'foreign',subjectId:MESSAGE_DRAFT_BATCH_OWNER},false],[{NODEHUB_MESSAGE_DRAFT_BATCH_ENABLED:'1'},true,{subjectId:MESSAGE_DRAFT_BATCH_OWNER},false],[{NODEHUB_MESSAGE_DRAFT_BATCH_ENABLED:'1'},true,session,true]])assert.equal(messageDraftBatchAvailable(env,{available:beta},current),expected);
});
test('enabled beta status remains readable while canonical manual drafting is paused',async()=>{
  const api=createMessageDraftBatchApi({available:()=>true,ownerBeta:{available:true,service:{},assertDrafting:()=>{throw Object.assign(new Error('paused'),{code:'OWNER_BETA_PAUSED',status:423});}},liveData:{},assertSession:()=>{},assertDrafting:()=>{}}),session={tenantId:'tenant',subjectId:'owner'};
  assert.deepEqual(await api.read(session,new URLSearchParams()),{available:true,batch:null,run:null});
  await assert.rejects(api.command(session,{action:'start',requestId:'click',limit:1}),{code:'OWNER_BETA_PAUSED'});
});
test('readiness admits the authenticated beta account with its distinct upstream subject, never another tenant',async()=>{
  const {messageDraftBatchAvailable,MESSAGE_DRAFT_BATCH_OWNER}=await import('./message-draft-batch-api.mjs');
  const ownerBeta={available:true,service:{}},env={NODEHUB_MESSAGE_DRAFT_BATCH_ENABLED:'1'};
  let sessionChecks=0;
  const api=createMessageDraftBatchApi({ownerBeta,liveData:{},assertSession:()=>{sessionChecks++;},assertDrafting:()=>{throw new Error('status must remain readable while paused');},available:s=>messageDraftBatchAvailable(env,ownerBeta,s)});
  const session={tenantId:MESSAGE_DRAFT_BATCH_OWNER,subjectId:'5cdd5a7f-f218-4bf0-bd45-11c7968900f3'};
  assert.deepEqual(await api.read(session,new URLSearchParams()),{available:true,batch:null,run:null});
  assert.equal(sessionChecks,1);
  assert.deepEqual(await api.read({...session,tenantId:'foreign'},new URLSearchParams()),{available:false,batch:null,run:null});
  assert.equal(sessionChecks,1);
});

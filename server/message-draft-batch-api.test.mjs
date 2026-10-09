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
  const api=createMessageDraftBatchApi({ available: () => true,ownerBeta:{available:true,assertDrafting:()=>{gates++;},service:{create:async()=>{calls++;return{runId:'native',availability:'generated',reason:null};}}},supportRuns:{create:()=>{throw new Error('wrong executor');}},assertDrafting:()=>{},assertSession:()=>{},liveData:{readUnreadMessagingConversationPage:async()=>({candidates:[candidate],nextCursor:null}),readOwnedMessagingTarget:async(_,row)=>({...row,leaseId:'lease',eligibility:{isEligible:true}}),readMessagingConversation:async()=>({conversation:{id:'thread',licenseId:'license',leaseId:'lease',unoUserId:'owner',uloUserId:'customer'},messages:[{id:'latest',senderUserId:'customer',body:'Help',sentAt:'2026-10-09T10:00:00Z'}]})}});
  const {batch}=await api.command(session,{action:'start',requestId:'click',limit:1});const result=await api.command(session,{action:'advance',batchId:batch.batchId});
  assert.equal(calls,1);assert.ok(gates>=3);assert.equal(result.batch.items[0].runId,'native');assert.equal(result.batch.items[0].requestKey,undefined);assert.equal(result.batch.queue,undefined);
});
test('default-off readiness never touches missing schema; flag, restricted beta and exact owner all required',async()=>{
  const {messageDraftBatchAvailable,MESSAGE_DRAFT_BATCH_OWNER}=await import('./message-draft-batch-api.mjs');
  const session={tenantId:'tenant',subjectId:MESSAGE_DRAFT_BATCH_OWNER};
  const db={prepare(){throw new Error('missing beta schema must not be queried');}};
  const api=createMessageDraftBatchApi({db,storageKey:'unused',ownerBeta:{available:false},liveData:{},supportRuns:{}});
  assert.deepEqual(await api.read(session,new URLSearchParams()),{available:false,batch:null,run:null});
  await assert.rejects(api.command(session,{action:'start',requestId:'click',limit:1}),{code:'MESSAGE_BATCH_UNAVAILABLE'});
  for(const [env,beta,subject,expected] of [[{},true,MESSAGE_DRAFT_BATCH_OWNER,false],[{NODEHUB_MESSAGE_DRAFT_BATCH_ENABLED:'1'},false,MESSAGE_DRAFT_BATCH_OWNER,false],[{NODEHUB_MESSAGE_DRAFT_BATCH_ENABLED:'1'},true,'foreign',false],[{NODEHUB_MESSAGE_DRAFT_BATCH_ENABLED:'1'},true,MESSAGE_DRAFT_BATCH_OWNER,true]])assert.equal(messageDraftBatchAvailable(env,{available:beta},{subjectId:subject}),expected);
});
test('enabled beta status remains readable while canonical manual drafting is paused',async()=>{
  const api=createMessageDraftBatchApi({available:()=>true,ownerBeta:{available:true,service:{},assertDrafting:()=>{throw Object.assign(new Error('paused'),{code:'OWNER_BETA_PAUSED',status:423});}},liveData:{},assertSession:()=>{},assertDrafting:()=>{}}),session={tenantId:'tenant',subjectId:'owner'};
  assert.deepEqual(await api.read(session,new URLSearchParams()),{available:true,batch:null,run:null});
  await assert.rejects(api.command(session,{action:'start',requestId:'click',limit:1}),{code:'OWNER_BETA_PAUSED'});
});

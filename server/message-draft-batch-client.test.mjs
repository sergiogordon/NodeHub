import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sendReviewedLicenseMessage } from '../src/lib/bff-client.ts';
import { requestDraftBatch } from '../src/lib/message-draft-batch.ts';
const stamp = '2026-10-09T10:00:00Z';
const input = { licenseId: 'license', page: 1, body: 'Edited reply', expectedDraftScope: 'threadref-'+'a'.repeat(40), expectedLatestMessageId: 'latest', requireApproved: true };
const run = {runId:'native_run',licenseId:'license',availability:'generated',customerDraft:'Original reply',deliveryPermission:'manual_send',approvedAt:null,finalReply:null,decision:null};
test('separate review is required before any preview or send; editing invalidates approval', async () => {
  for(const value of [run,{...run,approvedAt:stamp,finalReply:'Older edit'},{...run,approvedAt:stamp,finalReply:input.body,decision:'rejected'}]) {
    let calls=0;await assert.rejects(sendReviewedLicenseMessage({...input,supportRun:value},{fetcher:async()=>{calls++;}}),{code:'SUPPORT_RUN_REVIEW_REQUIRED'});assert.equal(calls,0);
  }
});
test('already approved exact draft previews/confirms once without implicit approval', async () => {
  const requests=[];
  const result=await sendReviewedLicenseMessage({...input,supportRun:{...run,approvedAt:stamp,finalReply:input.body,decision:'approved_edited'}},{fetcher:async(url,options)=>{
    requests.push(url);assert.ok(!url.endsWith('/feedback'));
    return Response.json({version:1,ok:true,...(url.endsWith('/preview')?{state:'preview',licenseId:'license',alias:'Synthetic owner',messageLength:input.body.length,draftScope:input.expectedDraftScope,latestMessageId:'latest',confirmationId:'a'.repeat(43),expiresAt:stamp,confirmationRequired:true,readbackRequired:true,liveAccepted:true}:{state:'verified',licenseId:'license',messageId:'sent',sentAt:stamp,checkedAt:stamp})});
  }});
  assert.equal(result.state,'verified');assert.equal(requests.length,2);
});
test('batch client rejects malformed or oversized metadata and never retries commands', async () => {
  let calls=0;
  await assert.rejects(requestDraftBatch({action:'advance',batchId:'batch'},undefined,undefined,async()=>{calls++;return Response.json({ok:true,data:{batch:{batchId:'batch',revision:1,state:'ready',limit:999,items:[]},run:null}});}),{code:'MESSAGE_BATCH_RESULT_INVALID'});assert.equal(calls,1);
});

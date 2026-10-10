import assert from 'node:assert/strict';
import test from 'node:test';
import {enterDraftReview} from '../src/lib/message-draft-entry.ts';
const item={itemId:'item',state:'generated',runId:'run'};
const batch=(state='ready',items=[])=>({batchId:'batch',state,items,revision:1,lease:null});
const enter=opts=>enterDraftReview({requestId:'stable-click',active:()=>true,onBatch:()=>{},onDraft:()=>{},...opts});
test('one click starts bounded queue, selects first result automatically and finishes incrementally',async()=>{
 const calls=[],shown=[];let step=0;
 await enter({request:async(body,id)=>{calls.push(body??id??'read');if(!body&&!id)return{batch:null,run:null};if(id)return{batch:batch('ready',[item]),run:{runId:'run'}};if(body.action==='start')return{batch:batch(),run:null};return{batch:++step===1?batch('ready',[item]):batch('completed',[item]),run:null};},onDraft:(i,r)=>shown.push([i.itemId,r.run.runId])});
 assert.deepEqual(calls,['read',{action:'start',requestId:'stable-click',limit:4},{action:'advance',batchId:'batch'},'item',{action:'advance',batchId:'batch'}]);assert.deepEqual(shown,[['item','run']]);
});
test('re-entry opens saved draft without start or advance; terminal empty queue checks newly arrived unread',async()=>{
 const calls=[];await enter({request:async(body,id)=>{assert.equal(body,undefined==id?undefined:null);calls.push(id??'read');return{batch:batch('completed',[item]),run:id?{runId:'run'}:null};}});assert.deepEqual(calls,['read','item']);
 const requests=[];await enter({request:async(body)=>{requests.push(body??'read');return{batch:batch('completed'),run:null};}});assert.deepEqual(requests,['read',{action:'start',requestId:'stable-click',limit:4}]);
});
test('consent denial stops before advance; pause/uncertain lease never auto-resumes; Back stops next request',async()=>{
 const calls=[];await assert.rejects(enter({request:async(body)=>{calls.push(body);if(body)throw new Error('BETA_CONTEXT_CONSENT_REQUIRED');return{batch:null,run:null};}}),/CONSENT/);assert.equal(calls.length,2);
 for(const value of [batch('paused',[item]),{...batch(),lease:{expiresAt:'later'}}]){let commands=0;await enter({request:async(body)=>{if(body)commands++;return{batch:value,run:null};}});assert.equal(commands,0);}
 let active=true,count=0;await enter({active:()=>active,request:async()=>{count++;active=false;return{batch:batch(),run:null};}});assert.equal(count,1);
});
test('stale saved drafts are skipped and never presented as current',async()=>{
 let opened=false;
 await enter({request:async(body,id)=>({batch:batch('completed',id?[{...item,state:'stale'}]:[item]),run:null}),onDraft:()=>{opened=true;}});assert.equal(opened,false);
});


test('authoritative revalidation changing queue to paused or leased prevents advance',async()=>{
 for(const fresh of [batch('paused',[{...item,state:'stale'}]),{...batch('ready',[{...item,state:'stale'}]),lease:{expiresAt:'later'}}]){
  const commands=[];await enter({request:async(body,id)=>{if(body)commands.push(body);return{batch:id?fresh:batch('ready',[item]),run:null};}});assert.deepEqual(commands,[]);
 }
});
test('explicit new queue preserves native idempotency and uses one stable entry request',async()=>{
 const commands=[];await enter({forceNew:true,request:async(body)=>{if(body)commands.push(body);return{batch:batch('completed',[item]),run:null};}});assert.deepEqual(commands,[{action:'start',requestId:'stable-click',limit:4}]);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {readOwnerBetaSchedule,changeOwnerBetaSchedule} from '../src/lib/owner-beta-luna-schedule.ts';
const route='/api/owner-beta/schedule',id='11111111-1111-4111-8111-111111111111';
const data={enabled:false,revision:id,executionContext:'owner-beta-native',nextMessageRun:null,scheduleTimezone:'America/Chicago',executionAvailable:true,executionGateCode:null};
const reply=d=>Response.json({version:1,route,state:'ok',data:d});
test('schedule enable sends only exact command then reads authoritative state',async()=>{
 const calls=[];const fetcher=async(url,options)=>{assert.equal(url,route);assert.equal(options.credentials,'same-origin');assert.equal(options.redirect,'error');assert.equal(options.cache,'no-store');calls.push(options);return reply({...data,enabled:options.method==='GET'});};
 const saved=await changeOwnerBetaSchedule(true,id,undefined,fetcher);assert.equal(saved.enabled,true);assert.deepEqual(calls.map(c=>c.method),['POST','GET']);const body=JSON.parse(calls[0].body);assert.deepEqual(Object.keys(body).sort(),['enabled','expectedRevision','mutationId']);assert.equal(body.enabled,true);assert.equal(body.expectedRevision,id);assert.match(body.mutationId,/^[a-f0-9-]{36}$/);
});
test('schedule status drops extra fields and allows disable for unavailable execution',async()=>{
 const read=await readOwnerBetaSchedule(undefined,async()=>reply({...data,enabled:true,executionAvailable:false,executionGateCode:'SESSION_REQUIRED',secret:'discard'}));assert.equal('secret' in read,false);
 const calls=[];await changeOwnerBetaSchedule(false,id,undefined,async(_,o)=>{calls.push(o.method);return reply({...data,executionAvailable:false});});assert.deepEqual(calls,['POST','GET']);
});
test('missing, malformed, foreign context and timezone fail closed',async()=>{
 for(const patch of [{executionAvailable:undefined},{revision:'bad'},{executionContext:'production'},{scheduleTimezone:'UTC'},{nextMessageRun:'tomorrow'},{executionGateCode:'<untrusted>'},{cutoverRevision:null}])await assert.rejects(readOwnerBetaSchedule(undefined,async()=>reply({...data,...patch})),{status:502});
 await assert.rejects(changeOwnerBetaSchedule(true,'bad',undefined,()=>{throw Error('must not fetch');}),{status:400});
});
test('unauthorized and failed readback never report successful scheduling',async()=>{
 await assert.rejects(readOwnerBetaSchedule(undefined,async()=>new Response('',{status:401})),{status:401});let n=0;await assert.rejects(changeOwnerBetaSchedule(true,id,undefined,async()=>++n===1?reply({...data,enabled:true}):new Response('',{status:503})),{status:503});assert.equal(n,2);
});

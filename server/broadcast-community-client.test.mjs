import test from 'node:test';
import assert from 'node:assert/strict';
import { requestCommunity, requestCommunityAudience, requestCommunityActivation } from '../src/lib/broadcast-community.ts';
import { COMMUNITY_DEFAULTS, COMMUNITY_TEMPLATES } from './broadcast-community-policy.mjs';
const value={revision:null,policy:COMMUNITY_DEFAULTS,jobs:[],metrics:{},unreadReviews:0,liveDispatchEnabled:false,mode:'human_review',killSwitch:false,templates:COMMUNITY_TEMPLATES};
const reply=data=>async()=>Response.json({version:1,ok:true,data});
test('community clients use same-origin no-store body, strip unknown fields, reject live permission and honor aborts',async()=>{
  let captured;
  const result=await requestCommunity({action:'settings',revision:null,policy:COMMUNITY_DEFAULTS},undefined,async(path,options)=>{captured={path,options};return reply({...value,apiKey:'unexpected',policy:{...COMMUNITY_DEFAULTS,foreignKnowledge:'secret'}})();});
  assert.equal(captured.options.credentials,'same-origin');assert.equal(captured.options.cache,'no-store');assert.equal(captured.options.method,'POST');assert.equal(captured.options.headers.authorization,undefined);
  assert.doesNotMatch(JSON.stringify(result),/unexpected|foreignKnowledge|secret/);
  for(const change of [{liveDispatchEnabled:true},{mode:'automatic'},{unreadReviews:-1},{jobs:[{}]},{policy:{...COMMUNITY_DEFAULTS,timezone:4}}]) await assert.rejects(requestCommunity(undefined,undefined,reply({...value,...change})),{code:'COMMUNITY_RESULT_INVALID'});
  const controller=new AbortController();controller.abort();await assert.rejects(requestCommunity(undefined,controller.signal,()=>assert.fail('aborted request')));
  await assert.rejects(requestCommunity(undefined,undefined,async()=>Response.json({error:{code:'COMMUNITY_OWNER_REQUIRED'}},{status:403})),{code:'COMMUNITY_OWNER_REQUIRED',status:403});
});
test('community audience enforces four-candidate completeness and drops foreign response properties',async()=>{
  const page={recipients:[{licenseId:'one',alias:null}],excluded:[],unresolved:0,nextCursor:null,checked:1,total:1};
  assert.deepEqual(await requestCommunityAudience(null,undefined,reply({...page,token:'secret'})),page);
  await assert.rejects(requestCommunityAudience(null,undefined,reply({...page,checked:2})),{code:'COMMUNITY_RESULT_INVALID'});
});

test('tone policy responses stay bounded; unsafe timing and unsupported tone are rejected', async () => {
  for (const tone of ['neutral','warm','concise']) {
    const result=await requestCommunity(undefined,undefined,reply({...value,policy:{...COMMUNITY_DEFAULTS,tone}}));
    assert.equal(result.policy.tone,tone);
  }
  for (const change of [{tone:'sales'},{tone:'__proto__'},{followupDays:6},{secondPauseDays:29}]) {
    await assert.rejects(requestCommunity(undefined,undefined,reply({...value,policy:{...COMMUNITY_DEFAULTS,...change}})),{code:'COMMUNITY_RESULT_INVALID'});
  }
  const {tone:ignored,...oldPolicy}=COMMUNITY_DEFAULTS;
  assert.equal(ignored,'neutral');
  assert.equal((await requestCommunity(undefined,undefined,reply({...value,policy:oldPolicy}))).policy.tone,'neutral');
});


test('reusable broadcast client validates bounded wording and preserves explicit approval command',async()=>{
  const broadcast={category:'welcome',template:'Welcome to {{license_name}}.'};let captured;
  const result=await requestCommunity({action:'broadcast',revision:null,broadcast},undefined,async(path,options)=>{captured=JSON.parse(options.body);return reply({...value,policy:{...COMMUNITY_DEFAULTS,broadcast:{...broadcast,foreign:'secret'}}})();});
  assert.deepEqual(captured,{action:'broadcast',revision:null,broadcast});assert.deepEqual(result.policy.broadcast,broadcast);
  for(const bad of [{category:'all',template:'Hi'},{category:'welcome',template:'{{secret}}'},{category:'welcome',template:'x'.repeat(1201)}])await assert.rejects(requestCommunity(undefined,undefined,reply({...value,policy:{...COMMUNITY_DEFAULTS,broadcast:bad}})),{code:'COMMUNITY_RESULT_INVALID'});
});

test('activation parser rejects phantom authority, malformed scopes and duplicates and strips private fields',async()=>{
  const empty={revision:null,state:'empty',executorConnected:false,liveDispatchEnabled:false,reason:'COMMUNITY_EXECUTOR_NOT_CONNECTED',scope:null};
  const prepared={...empty,revision:'12345678-1234-1234-1234-123456789abc',state:'prepared',scope:{jobIds:['a'.repeat(64)],startsAt:1,expiresAt:2,dailyLimit:1,cumulativeLimit:1}};
  assert.deepEqual(await requestCommunityActivation(undefined,undefined,reply({...prepared,subjectId:'private'})),prepared);
  for(const patch of [{state:'active'},{executorConnected:true},{liveDispatchEnabled:true},{state:'prepared',revision:null,scope:null},{state:'empty'},{scope:{...prepared.scope,jobIds:['a'.repeat(64),'a'.repeat(64)]}},{scope:{...prepared.scope,dailyLimit:26}}]) await assert.rejects(requestCommunityActivation(undefined,undefined,reply({...prepared,...patch})),{code:'COMMUNITY_RESULT_INVALID'});
});

test('activation parser supports only connected finite active/scheduled authority and truthful dispatch state',async()=>{
  const scope={jobIds:['a'.repeat(64)],startsAt:1,expiresAt:2,dailyLimit:1,cumulativeLimit:1};
  const active={revision:'12345678-1234-1234-1234-123456789abc',state:'active',executorConnected:true,liveDispatchEnabled:true,reason:'COMMUNITY_FINITE_OWNER_AUTHORITY_REQUIRED',scope};
  assert.deepEqual(await requestCommunityActivation(undefined,undefined,reply(active)),active);
  for(const state of ['prepared','scheduled','blocked','paused','expired'])assert.equal((await requestCommunityActivation(undefined,undefined,reply({...active,state,liveDispatchEnabled:false}))).state,state);
  for(const patch of [{executorConnected:false},{liveDispatchEnabled:false},{reason:'COMMUNITY_EXECUTOR_NOT_CONNECTED'},{scope:null},{revision:null}])await assert.rejects(requestCommunityActivation(undefined,undefined,reply({...active,...patch})),{code:'COMMUNITY_RESULT_INVALID'});
});

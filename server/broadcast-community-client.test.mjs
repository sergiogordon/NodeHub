import test from 'node:test';
import assert from 'node:assert/strict';
import { requestCommunity, requestCommunityAudience } from '../src/lib/broadcast-community.ts';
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

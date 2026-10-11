import test from 'node:test';
import assert from 'node:assert/strict';
import { communityProductionExecutor } from './community-production-executor.mjs';
import { assertBetaSafety,betaReadOnlyFetch } from './beta-policy.mjs';
import { readConfig } from '../scripts/release-artifact.mjs';
const tenant='acct_'+'1'.repeat(32);
const env={NODE_ENV:'production',NODEHUB_RELEASE_CHANNEL:'production',NODEHUB_DEPLOYMENT:'cloudflare-workers',BFF_MODE:'live',UNETWORK_ALLOWED_ORIGINS:'https://manage.unetworknodes.io',NODEHUB_COMMUNITY_EXECUTOR_APPROVED:'1',NODEHUB_COMMUNITY_DELIVERY:'1',NODEHUB_COMMUNITY_BACKGROUND:'1',NODEHUB_REVIEWED_MESSAGING:'1',NODEHUB_COMMUNITY_EXECUTOR_TENANT_ID:tenant,NODEHUB_COMMUNITY_REVIEW_TENANT_ID:tenant,NODEHUB_COMMUNITY_EXECUTOR_ID:'production-community-v1',DB:{prepare(){}},AUTOMATION_QUEUE:{send(){}}};
test('scoped executor requires every production intent, canonical host and exact reviewed tenant; rollout config remains off',()=>{
  assert.equal(communityProductionExecutor(env).enabled,true);
  for(const [key,value] of Object.entries({...env,NODEHUB_COMMUNITY_EXECUTOR_ID:'production-community-v1'})){
    const absent={...env};delete absent[key];assert.equal(communityProductionExecutor(absent).enabled,false,key);
    assert.equal(communityProductionExecutor({...env,[key]:value===env.DB?{}:value===env.AUTOMATION_QUEUE?{}:'wrong'}).enabled,false,key);
  }
  for(const patch of [{NODEHUB_RELEASE_CHANNEL:'beta'},{NODEHUB_RELEASE_CHANNEL:'retired-staging'},{UNETWORK_ALLOWED_ORIGINS:'https://beta.unetworknodes.io'},{UNETWORK_ALLOWED_ORIGINS:'https://manage.unetworknodes.io,https://evil.example'},{NODEHUB_COMMUNITY_EXECUTOR_TENANT_ID:tenant+',other'},{NODEHUB_COMMUNITY_REVIEW:'1',NODEHUB_COMMUNITY_REVIEW_TENANT_ID:undefined}])assert.equal(communityProductionExecutor({...env,...patch}).enabled,false);
  assert.equal(communityProductionExecutor(readConfig().env.production.vars).enabled,false);
});
test('beta rejects scoped executor activation flags and blocks direct provider send',async()=>{
  const safe=readConfig().env.beta.vars;
  for(const flag of ['NODEHUB_COMMUNITY_EXECUTOR_APPROVED','NODEHUB_COMMUNITY_DELIVERY'])assert.throws(()=>assertBetaSafety({...safe,[flag]:'1'}),/BETA_UNSAFE_CONFIGURATION/);
  let sent=0;await assert.rejects(betaReadOnlyFetch(async()=>{sent++;return Response.json({});})('https://manage.unetwork.io/functions/v1/messaging_send_message',{method:'POST'}),{code:'BETA_UPSTREAM_WRITE_FORBIDDEN'});assert.equal(sent,0);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { communityProductionExecutor } from './community-production-executor.mjs';
import { assertBetaSafety,betaReadOnlyFetch } from './beta-policy.mjs';
import { readFileSync } from 'node:fs';
const readConfig=()=>JSON.parse(readFileSync(new URL('../wrangler.jsonc',import.meta.url),'utf8').replace(/^\s*\/\/.*$/gm,''));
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
test('beta cannot enable scoped executor and blocks direct provider send',async()=>{
  const safe={NODEHUB_RELEASE_CHANNEL:'beta',NODE_ENV:'production',BFF_MODE:'live',NODEHUB_DEPLOYMENT:'cloudflare-workers',UNETWORK_ALLOWED_ORIGINS:'https://beta.unetworknodes.io',UNETWORK_LIVE_MUTATIONS:'0',UNETWORK_LIVE_MESSAGING:'0',NODEHUB_REVIEWED_MESSAGING:'0',NODEHUB_ACCOUNT_SETTINGS_ENABLED:'0',NODEHUB_PUBLIC_DEMO:'0',SUPPORT_ASSIST_SELF_SERVICE:'0',SUPPORT_KNOWLEDGE_TEXT_ONLY:'1',NODEHUB_COMMUNITY_BACKGROUND:'0',NODEHUB_LICENSE_PASS_ISSUING:'0'};
  assertBetaSafety(safe);
  for(const flag of ['NODEHUB_COMMUNITY_EXECUTOR_APPROVED','NODEHUB_COMMUNITY_DELIVERY'])assert.equal(communityProductionExecutor({...safe,[flag]:'1'}).enabled,false);
  let sent=0;await assert.rejects(betaReadOnlyFetch(async()=>{sent++;return Response.json({});})('https://manage.unetwork.io/functions/v1/messaging_send_message',{method:'POST'}),{code:'BETA_UPSTREAM_WRITE_FORBIDDEN'});assert.equal(sent,0);
});

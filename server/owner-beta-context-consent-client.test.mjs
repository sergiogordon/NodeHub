import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createCommunityBffClient } from './broadcast-community-bff-client.mjs';
import { createOwnerBetaBffClient } from './owner-beta-bff-client.mjs';
import { BETA_CONTEXT_DISCLOSURE, BETA_CONTEXT_DISCLOSURE_HASH } from './owner-beta-context-consent.mjs';
const body=()=>({decision:'accept',expectedRevision:null,mutationId:randomUUID(),disclosureVersion:BETA_CONTEXT_DISCLOSURE.version,disclosureHash:BETA_CONTEXT_DISCLOSURE_HASH});
const session={tenantId:'synthetic-beta',origin:'https://beta.unetworknodes.io',accessToken:'synthetic-private-transient'};
function fixture(flag='1'){
 const calls=[],env={NODEHUB_RELEASE_CHANNEL:'beta',UNETWORK_ALLOWED_ORIGINS:session.origin,OWNER_BETA_CONTEXT_72H_ENABLED:flag,OWNER_BETA_API:{status(){},async setTesting(credentials,command){calls.push({credentials,command});return {ok:true,data:{accepted:true}};}}};
 const client=createOwnerBetaBffClient({env,walletSessions:{tenantSessionProof(tenant,actual){assert.equal(actual,session);assert.equal(tenant,session.tenantId);return {id:'s'.repeat(43)};}},flushStorage:async()=>{}});
 return {client,calls};
}
test('closed consent client uses only existing tagged RPC with transient session proof',async()=>{
 const h=fixture(),command=body();assert.deepEqual(await h.client.setContextConsent(session,command),{accepted:true});
 assert.deepEqual(h.calls,[{credentials:{sessionId:'s'.repeat(43),accessToken:session.accessToken},command:{action:'context_consent',...command}}]);
});
test('default-off and wrong origin fail before any receipt/RPC mutation',async()=>{
 const h=fixture('0');assert.equal(h.client.contextConsentAvailable,false);assert.throws(()=>h.client.setContextConsent(session,body()),{code:'OWNER_BETA_CONTEXT_NOT_ACTIVATED'});assert.equal(h.calls.length,0);
 const active=fixture();await assert.rejects(active.client.setContextConsent({...session,origin:'https://manage.unetworknodes.io'},body()),{code:'AUTH_ORIGIN_INVALID'});assert.equal(active.calls.length,0);
});
test('browser cannot inject finalization, actor, account, Send or arbitrary forwarded action',()=>{
 for(const extra of [{action:'context_finalize'},{tenantId:'foreign'},{subjectId:'foreign'},{decision:'send'},{runId:randomUUID()}]){const h=fixture();assert.throws(()=>h.client.setContextConsent(session,{...body(),...extra}),{code:'OWNER_BETA_CONTEXT_CONSENT_INVALID'});assert.equal(h.calls.length,0);}
});

test('flag0 beta UI cannot initiate new legacy full-history Community generation',async()=>{
 let calls=0;const client=createCommunityBffClient({env:{NODEHUB_RELEASE_CHANNEL:'beta',OWNER_COMMUNITY_GENERATION:'1',OWNER_BETA_CONTEXT_72H_ENABLED:'0',OWNER_COMMUNITY_API:{generate(){calls++;}}},accepted:true});
 assert.equal(client.available,false);await assert.rejects(client.generate(session,{}),{code:'COMMUNITY_GENERATION_NOT_ACTIVATED'});assert.equal(calls,0);
});

test('existing public testing client rejects internal consent/finalization tags before RPC',async()=>{
 const h=fixture();for(const command of [{action:'context_finalize',runId:randomUUID(),expectedRevision:randomUUID(),contextHash:'a'.repeat(64),knowledgeHash:'b'.repeat(64)},{...body(),action:'context_consent'},{paused:true,expectedRevision:null,mutationId:randomUUID(),action:'context_finalize'}])assert.throws(()=>h.client.setTesting(session,command),{code:'OWNER_BETA_TESTING_INVALID'});
 assert.equal(h.calls.length,0);const original={paused:true,expectedRevision:null,mutationId:randomUUID()};await h.client.setTesting(session,original);assert.deepEqual(h.calls[0].command,original);
});

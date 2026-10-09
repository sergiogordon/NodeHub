import test from 'node:test';
import assert from 'node:assert/strict';
import { changeOwnerBetaTesting, testingState } from '../src/lib/owner-beta-luna-status.ts';
import { createOwnerBetaBffClient } from './owner-beta-bff-client.mjs';
import { createSqliteD1 } from './storage/d1-sqlite-shim.mjs';
import { readMigrationSql } from './storage/migration-fixtures.mjs';
const id='11111111-1111-4111-8111-111111111111',route='/api/owner-beta/testing';
test('testing mutation is same-origin, bounded and retains only explicit public control fields',async()=>{
 const result=await changeOwnerBetaTesting(true,id,id,async(url,options)=>{
  assert.equal(url,route);assert.equal(options.method,'POST');assert.equal(options.credentials,'same-origin');assert.equal(options.cache,'no-store');assert.equal(options.redirect,'error');
  assert.deepEqual(JSON.parse(options.body),{paused:true,expectedRevision:id,mutationId:id});
  return Response.json({version:1,route,state:'ok',data:{paused:true,revision:id,expiresAt:null,secret:'discard'}});
 });
 assert.deepEqual(result,{paused:true,revision:id,expiresAt:null});
});
test('malformed/unauthorized/unknown outcome never reports a successful testing change',async()=>{
 for(const data of [null,{},[],{paused:false,revision:null,expiresAt:null},{paused:false,revision:id,expiresAt:'tomorrow'}]) await assert.rejects(changeOwnerBetaTesting(false,null,id,async()=>Response.json({version:1,route,state:'ok',data})),{status:502});
 await assert.rejects(changeOwnerBetaTesting(false,null,id,async()=>new Response('',{status:401})),{status:401});
 await assert.rejects(changeOwnerBetaTesting(false,null,'bad',()=>{throw Error('must not fetch');}),{status:400});
 assert.equal(testingState({paused:true,revision:null,expiresAt:null}),true);
});
test('beta-local paused admission rejects before private RPC; no canonical status or model calls',async t=>{
 const db=createSqliteD1();db.exec(readMigrationSql());t.after(()=>db.close());let calls=0;
 const client=createOwnerBetaBffClient({env:{DB:db,NODEHUB_RELEASE_CHANNEL:'beta',UNETWORK_ALLOWED_ORIGINS:'https://beta.unetworknodes.io',OWNER_BETA_API:{status(){calls++;},create(){calls++;}}},walletSessions:{tenantSessionProof(){throw Error('Must not cross binding');}},flushStorage:async()=>{calls++;}});
 const session={tenantId:'acct_'+'b'.repeat(32),origin:'https://beta.unetworknodes.io'};
 await assert.rejects(client.assertDrafting(session),{code:'OWNER_BETA_PAUSED'});
 await assert.rejects(client.service.create({session,idempotencyKey:'synthetic'}),{code:'OWNER_BETA_PAUSED'});
 assert.equal(calls,0);
});

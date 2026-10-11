import test from 'node:test';
import assert from 'node:assert/strict';
import { createBroadcastCommunityPlanner, COMMUNITY_BACKGROUND_ACCEPTED } from './broadcast-community-planner.mjs';
import { createD1BroadcastCommunityStore } from './storage/d1-broadcast-community-store.mjs';
import { createSqliteD1 } from './storage/d1-sqlite-shim.mjs';
import { readMigrationSql } from './storage/migration-fixtures.mjs';
import { COMMUNITY_DEFAULTS } from './broadcast-community-policy.mjs';
function harness(t,{scopedTenant=null}={}) {
  const db=createSqliteD1();db.exec(readMigrationSql());t.after(()=>db.close());
  const state={now:Date.parse('2026-10-07T12:00:00Z'),queue:[],previews:[],revision:null,paused:false,calls:0};
  const store=()=>createD1BroadcastCommunityStore({db,storageKey:'ab'.repeat(32),now:()=>state.now});
  const community={controls:async()=>({revision:state.revision,policy:{...COMMUNITY_DEFAULTS,enabled:true,paused:state.paused,weekdays:[0,1,2,3,4,5,6],...state.policyPatch},killSwitch:false}),command:async(s,b)=>{state.previews.push(b.licenseId);return {state:'review'};}};
  const planner=(accepted=true)=>createBroadcastCommunityPlanner({store:store(),community,accepted,scopedTenant,defaultTenant:'tenant-one',now:()=>state.now,
    requireTenantSession:async tenantId=>{state.calls++;if(tenantId===state.unavailableTenant)throw Object.assign(new Error(),{code:'PROVIDER_SESSION_UNAVAILABLE'});return {tenantId};},sendQueue:async message=>state.queue.push(message),
    audienceForSession:async()=>({recipients:[{licenseId:'license-one'},{licenseId:'license-two'}],nextCursor:null,unresolved:0,checked:2})});
  return {db,state,store,planner};
}
test('release gate disabled: scheduler and Queue handling perform no tenant read, inference, message or Queue call', async t=>{
  const h=harness(t);assert.equal(COMMUNITY_BACKGROUND_ACCEPTED,false);
  assert.deepEqual(await h.planner(false).scheduled(),{state:'disabled',queued:0});
  assert.deepEqual(await h.planner(false).process('work-community-forged'),{state:'disabled'});
  assert.equal(h.state.calls,0);assert.equal(h.state.queue.length,0);assert.equal(h.state.previews.length,0);
});
test('same-slot planner is durable, bounded, restartable and duplicate Queue messages cannot repeat completed work',async t=>{
  const h=harness(t);await h.planner().scheduled();const id=h.state.queue[0].workId;
  assert.match(id,/^work-[A-Za-z0-9-]{8,96}$/);
  await h.planner().scheduled();await h.planner().scheduled();assert.equal(h.state.queue[1].workId,id);
  assert.equal((await h.planner().process(id)).state,'rescheduled');assert.equal(h.state.previews.length,0);
  for(const expected of [1,2]) {assert.equal((await h.planner().process(id)).state,'rescheduled');assert.equal(h.state.previews.length,expected);}
  assert.equal((await h.planner().process(id)).state,'completed');
  assert.equal((await h.planner().process(id)).state,'completed');assert.equal(h.state.previews.length,2);
  await h.planner().scheduled();assert.equal(h.state.queue.length,2);
});
test('planner atomic CAS lease and policy/quiet-hours rechecks stop stale or concurrent work',async t=>{
  const h=harness(t);await h.planner().scheduled();const id=h.state.queue[0].workId;
  const plan=await h.store().findPlan(id);
  await h.store().saveRecord(plan.tenantId,'plan',id,plan.revision,{...plan.value,leaseUntil:h.state.now+60000});
  assert.equal((await h.planner().process(id)).state,'busy');
  h.state.now+=60001;h.state.paused=true;assert.equal((await h.planner().process(id)).state,'completed');assert.equal(h.state.previews.length,0);
});
test('completed checkpoints scrub recipient identifiers; stale checkpoints have bounded retention',async t=>{
  const h=harness(t);await h.planner().scheduled();const id=h.state.queue[0].workId;
  for(let i=0;i<4;i++)await h.planner().process(id);
  const completed=await h.store().findPlan(id);assert.equal(completed.value.recipients,null);assert.equal(completed.value.cursor,null);
  assert.doesNotMatch(JSON.stringify(completed.value),/license-one|license-two/);
  h.state.now+=31*86400000;await h.store().planTenants('tenant-one');assert.equal(await h.store().findPlan(id),null);
});

test('one disconnected tenant cannot starve the next owner',async t=>{
  const h=harness(t);h.state.unavailableTenant='tenant-one';
  await h.store().saveRecord('tenant-two','policy','owner',null,COMMUNITY_DEFAULTS);
  const first=await h.planner().scheduled();assert.equal(first.unavailable,1);assert.equal(first.queued,0);
  const second=await h.planner().scheduled();assert.equal(second.queued,1);
  assert.equal((await h.store().findPlan(h.state.queue[0].workId)).tenantId,'tenant-two');
});
test('repeated DST local hour uses one durable schedule slot',async t=>{
  const h=harness(t);h.state.policyPatch={timezone:'America/New_York',quietStart:'12:00',quietEnd:'13:00'};
  h.state.now=Date.parse('2026-11-01T05:30:00Z');await h.planner().scheduled();const first=h.state.queue[0].workId;
  h.state.now=Date.parse('2026-11-01T06:30:00Z');await h.planner().scheduled();await h.planner().scheduled();
  assert.equal(h.state.queue[1].workId,first);
});

test('scoped production planner never enumerates, queues or executes another tenant',async t=>{
  const other=harness(t);await other.store().saveRecord('tenant-two','policy','owner',null,COMMUNITY_DEFAULTS);
  await other.planner().scheduled();await other.planner().scheduled();
  const h=harness(t,{scopedTenant:'tenant-one'});await h.store().saveRecord('tenant-two','policy','owner',null,COMMUNITY_DEFAULTS);
  for(let i=0;i<3;i++)await h.planner().scheduled();
  for(const message of h.state.queue)assert.equal((await h.store().findPlan(message.workId)).tenantId,'tenant-one');
  const foreignPlan=await other.store().findPlan(other.state.queue[1].workId);assert.equal(foreignPlan.tenantId,'tenant-two');
  await h.store().saveRecord('tenant-two','plan',foreignPlan.workId??other.state.queue[1].workId,null,foreignPlan.value);
  assert.equal((await h.planner().process(other.state.queue[1].workId)).state,'completed');assert.equal(h.state.previews.length,0);
});

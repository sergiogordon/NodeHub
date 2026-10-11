import test from 'node:test';
import assert from 'node:assert/strict';
import { COMMUNITY_DEFAULTS, communityEligibility, communitySchedule, communityLocalTime, communityStopRequested, validateCommunityPolicy, effectiveCommunityPolicy, COMMUNITY_TONES } from './broadcast-community-policy.mjs';
import { createBroadcastCommunity } from './broadcast-community.mjs';
import { createD1BroadcastCommunityStore } from './storage/d1-broadcast-community-store.mjs';
import { createSqliteD1 } from './storage/d1-sqlite-shim.mjs';
import { readMigrationSql } from './storage/migration-fixtures.mjs';
const NOW = Date.parse('2026-10-07T12:00:00Z'), DAY = 86400000;
const policy = { ...COMMUNITY_DEFAULTS, enabled:true, weekdays:[0,1,2,3,4,5,6] };
const decision = (patch = {}) => communityEligibility({ policy, contact:{}, messages:[], supportOpen:false, providerAllowed:true, now:NOW, observedAt:NOW, enrolledAt:NOW - DAY, ...patch });
const outbound = (days,id='out') => ({ id, at:NOW - days * DAY, isMine:true, body:'Useful help' });
const inbound = (days,body='Thanks') => ({ id:'in', at:NOW - days * DAY, isMine:false, body });

test('configurable initial 7/30 defaults: one follow-up, then a pause and no repeating unanswered encouragement', () => {
  assert.equal(decision({messages:[outbound(6)]}).reason,'FIRST_NONRESPONSE_COOLDOWN');
  assert.equal(decision({messages:[outbound(7)]}).category,'useful_followup');
  assert.equal(decision({messages:[outbound(14,'one'),outbound(7,'two')]}).reason,'SECOND_NONRESPONSE_PAUSE');
  assert.equal(decision({messages:[outbound(60,'one'),outbound(31,'two')]}).reason,'WAITING_FOR_REPLY');
  assert.equal(decision({policy:{...policy,followupDays:10},messages:[outbound(9)]}).reason,'FIRST_NONRESPONSE_COOLDOWN');
  assert.equal(decision({messages:[outbound(20),inbound(10)]}).category,'check_in');
});
test('schedule respects local dates, DST skipped/repeated hours, midnight and daytime quiet windows', () => {
  const p = {...policy,timezone:'America/New_York'};
  for (const stamp of ['2026-03-08T06:59:00Z','2026-03-08T07:00:00Z','2026-11-01T05:30:00Z','2026-11-01T06:30:00Z']) assert.equal(communitySchedule(p,Date.parse(stamp)).reason,'QUIET_HOURS');
  assert.equal(communitySchedule(p,Date.parse('2026-11-01T13:00:00Z')).reason,null);
  assert.equal(communitySchedule({...p,weekdays:[1]},Date.parse('2026-11-01T13:00:00Z')).reason,'OUTSIDE_SCHEDULE');
  assert.equal(communityLocalTime(Date.parse('2026-10-07T23:30:00Z'),'Pacific/Auckland').dayKey,'2026-10-08');
  assert.equal(communitySchedule({...policy,quietStart:'12:00',quietEnd:'13:00'},NOW).reason,'QUIET_HOURS');
  for (const change of [{timezone:'Bad/Zone'},{weekdays:[]},{weekdays:[1,1]},{followupDays:0},{perRecipientWeek:4},{quietEnd:'22:00'},{enabled:'yes'},{dailyLimit:26},{knowledgeVersion:'ccv'},{inferenceDailyMicroUsd:-1},{extra:true}]) assert.throws(() => validateCommunityPolicy({...policy,...change}));
});
test('privacy and support protections dominate encouragement and stale activity', () => {
  for (const [patch,reason] of [[{contact:{muted:true}},'RECIPIENT_MUTED'],[{messages:[inbound(1,'Please stop messaging me')]},'RECIPIENT_MUTED'],[{supportOpen:true},'OPEN_SUPPORT_ISSUE'],[{supportOpen:null},'SUPPORT_STATE_UNKNOWN'],[{providerAllowed:false},'PROVIDER_RESTRICTED'],[{observedAt:NOW - 600001},'EVIDENCE_STALE'],[{observedAt:NOW + 1},'EVIDENCE_STALE'],[{historyComplete:false},'HISTORY_INCOMPLETE'],[{contact:{lastContactAt:NOW - DAY}},'SHARED_CONTACT_COOLDOWN'],[{messages:[inbound(10,'My node is not working')]},'INBOUND_NEEDS_SUPPORT'],[{contact:{pending:true}},'REVIEW_ALREADY_PENDING'],[{contact:{weekCount:1}},'RECIPIENT_WEEK_LIMIT'],[{enrolledAt:NOW - 30*DAY},'NO_FRESH_WELCOME_REASON'],[{messages:[outbound(10)],contact:{lastIncomingAt:NOW}},'INBOUND_ON_ANOTHER_LICENSE']]) assert.equal(decision(patch).reason,reason);
});

test('stop commands are sticky while operational support uses of stop remain support questions', () => {
  for (const body of [' STOP! ', 'Please stop.', 'unsubscribe', 'Please stop messaging', 'Please stop messaging me, thanks', 'Stop sending me messages', 'Do not contact me', "Don't message me again", 'Leave me alone', 'No more messages']) {
    assert.equal(communityStopRequested([inbound(1,body)]),true,body);
    assert.equal(decision({messages:[inbound(1,body)]}).reason,'RECIPIENT_MUTED',body);
  }
  for (const body of ["My node won't stop restarting; can you help?", 'How do I stop my node?', 'The transactions stop unexpectedly', 'The unsubscribe button in settings is broken']) {
    assert.equal(communityStopRequested([inbound(1,body)]),false,body);
    assert.equal(decision({messages:[inbound(1,body)]}).reason,'INBOUND_NEEDS_SUPPORT',body);
  }
  assert.equal(communityStopRequested([outbound(1),{...inbound(1,'STOP'),isMine:true}]),false);
});

function harness(t, options = {}) {
  const db = createSqliteD1();db.exec(readMigrationSql());t.after(() => db.close());
  const state = {now:NOW,participant:'ulo-one',lease:'lease-one',conversation:'thread-one',messages:[],support:false,optedIn:true,hasMore:false};
  const session = {tenantId:'tenant-one',subjectId:'uno-one'};
  const target = licenseId => ({licenseId,leaseId:state.lease,conversationId:state.conversation,alias:'Synthetic node',leaseStartAt:new Date(NOW - DAY).toISOString(),
    eligibility:{uloUserId:state.participant,isEligible:true,unoOptedIn:true,uloOptedIn:state.optedIn},status:{flagged:false}});
  const store = () => createD1BroadcastCommunityStore({db,storageKey:'ab'.repeat(32),now:()=>state.now});
  const service = () => createBroadcastCommunity({store:options.decorateStore ? options.decorateStore(store()) : store(),now:()=>state.now,defaultEnabledTenantId:'tenant-one',assertOwner:s=>{if(s.subjectId !== 'uno-one') throw Object.assign(new Error(),{code:'COMMUNITY_OWNER_REQUIRED',status:403});},
    loadTarget:async(s,{licenseId})=>target(licenseId),loadConversation:async(s,t)=>({conversation:{id:state.conversation,licenseId:t.licenseId,leaseId:state.lease,unoUserId:s.subjectId,uloUserId:state.participant},messages:state.messages,
      isArchived:false,myOptIn:true,theirOptIn:state.optedIn,hasMore:state.hasMore}),loadSupportState:async()=>state.support,audience:async()=>({recipients:[]})});
  const preview = (licenseId='license-one') => service().command(session,{action:'preview',licenseId});
  const review = j => service().command(session,{action:'review',jobId:j.jobId,revision:j.revision,decision:'approve'});
  return {db,state,session,target,store,service,preview,review};
}
test('designated owner defaults ON for all ULOs; other tenant policies stay private and disabled', async t => {
  const h=harness(t);
  assert.equal((await h.service().status(h.session)).policy.enabled,true);
  assert.equal((await h.service().status({...h.session,tenantId:'tenant-two'})).policy.enabled,false);
  await assert.rejects(h.service().status({...h.session,subjectId:'admin'}),{code:'COMMUNITY_OWNER_REQUIRED'});
  const p=await h.service().status(h.session);
  await h.service().command(h.session,{action:'settings',revision:p.revision,policy:{...p.policy,paused:true}});
  assert.equal((await h.preview()).reason,'OWNER_PAUSED');
  assert.equal((await h.service().status({...h.session,tenantId:'tenant-two'})).policy.paused,false);
});
test('durable retry after restart is idempotent, duplicate licenses share one recipient barrier, and QA approval never dispatches', async t => {
  const h=harness(t),j=await h.preview();
  assert.equal(j.state,'review');assert.equal(j.category,'welcome');
  assert.equal((await h.preview()).jobId,j.jobId);
  assert.equal((await h.preview('license-two')).reason,'REVIEW_ALREADY_PENDING');
  const approved=await h.review(j);assert.equal(approved.state,'approved');assert.equal(approved.liveDispatchEnabled,false);
  await assert.rejects(h.review(j),{code:'COMMUNITY_STATE_CHANGED'});
  assert.equal((await h.service().status(h.session)).unreadReviews,0);
  assert.equal((await h.service().status({...h.session,tenantId:'tenant-two'})).jobs.length,0);
  const raw=await h.db.prepare('SELECT * FROM community_jobs').all();
  assert.doesNotMatch(JSON.stringify(raw),/Synthetic node|license-one|lease-one|thread-one|Welcome!/);
});
test('status decrypts the bounded snapshot once and refreshes after an expiry CAS race', async t => {
  let reads = 0, race = false;
  const h = harness(t, { decorateStore: store => ({ ...store,
    list: async tenant => { reads++; return store.list(tenant); },
    transition: async (record, state, options) => {
      if (race) {
        race = false;
        const fresh = await store.loadJob(record.row.tenant_id, record.row.job_id);
        fresh.value = { ...fresh.value, reason: 'CONCURRENT_REJECTION', body: null };
        await store.transition(fresh, 'rejected');
      }
      return store.transition(record, state, options);
    },
  }) });
  const job = await h.preview();
  reads = 0;
  assert.equal((await h.service().status(h.session)).jobs[0].jobId, job.jobId);
  assert.equal(reads, 1);
  h.state.now += DAY + 1;
  race = true; reads = 0;
  const current = await h.service().status(h.session);
  assert.equal(reads, 2);
  assert.equal(current.jobs[0].state, 'rejected');
  assert.equal(current.jobs[0].reason, 'CONCURRENT_REJECTION');
  assert.equal(current.jobs[0].body, null);
  assert.equal(current.unreadReviews, 0);
});
test('concurrent status expiry keeps the body suppressed after one isolate loses the CAS', async t => {
  const h = harness(t);
  await h.preview();
  h.state.now += DAY + 1;
  const results = await Promise.all([h.service().status(h.session), h.service().status(h.session)]);
  for (const result of results) {
    assert.equal(result.jobs[0].state, 'suppressed');
    assert.equal(result.jobs[0].body, null);
    assert.equal(result.unreadReviews, 0);
  }
});
test('fresh inbound, mute, support, lease and policy changes invalidate queued approval across Worker instances', async t => {
  for (const change of ['inbound','mute','support','lease','policy']) {
    const h=harness(t),j=await h.preview();
    if(change==='inbound') h.state.messages=[{id:'new-inbound',senderUserId:'ulo-one',sentAt:new Date(NOW - 1000).toISOString(),body:'Thanks'}];
    if(change==='mute') await h.service().command(h.session,{action:'contact',contactId:j.contactId,muted:true,supportHold:false});
    if(change==='support') h.state.support=true;
    if(change==='lease') h.state.lease='new-lease';
    if(change==='policy') {const s=await h.service().status(h.session);await h.service().command(h.session,{action:'settings',revision:s.revision,policy:{...s.policy,paused:true}});}
    await assert.rejects(h.review(j));
    assert.notEqual((await h.store().loadJob(h.session.tenantId,j.jobId)).row.state,'approved');
  }
});
test('atomic review lease rejects simultaneous owners and expiry releases a crashed review claim', async t => {
  const h=harness(t),j=await h.preview(),record=await h.store().loadJob(h.session.tenantId,j.jobId);
  const attempts=await Promise.allSettled([h.store().claimReview(record),h.store().claimReview(record)]);
  assert.equal(attempts.filter(r=>r.status==='fulfilled').length,1);
  let current=await h.store().loadJob(h.session.tenantId,j.jobId);
  await assert.rejects(h.store().claimReview(current),{code:'COMMUNITY_REVIEW_BUSY'});
  h.state.now += 60001;current=await h.store().loadJob(h.session.tenantId,j.jobId);
  assert.equal((await h.store().claimReview(current)).row.state,'review');
});
test('atomic daily/cumulative reservations cannot reset through days, failures, retention or restarts', async t => {
  const h=harness(t);const p=await h.service().status(h.session);
  await h.service().command(h.session,{action:'settings',revision:null,policy:{...p.policy,weekdays:[0,1,2,3,4,5,6],dailyLimit:1,cumulativeLimit:2}});
  const j=await h.preview();await h.service().command(h.session,{action:'review',jobId:j.jobId,revision:j.revision,decision:'reject'});
  h.state.participant='ulo-two';await assert.rejects(h.preview('license-two'),{code:'COMMUNITY_LIMIT_OR_STATE_CHANGED'});
  h.state.now += DAY;const j2=await h.preview('license-two');await h.service().command(h.session,{action:'review',jobId:j2.jobId,revision:j2.revision,decision:'reject'});
  h.state.now += DAY;h.state.participant='ulo-three';await assert.rejects(h.preview('license-three'),{code:'COMMUNITY_LIMIT_OR_STATE_CHANGED'});
  const b={inferenceDailyMicroUsd:100,inferenceCumulativeMicroUsd:150};
  const results=await Promise.allSettled([h.store().reserveModel('t','a','2026-10-07',60,b),h.store().reserveModel('t','b','2026-10-07',60,b)]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  await h.store().reserveModel('t','c','2026-10-08',60,b);
  await assert.rejects(h.store().reserveModel('t','d','2026-10-09',60,b));
  await assert.rejects(h.store().reserveModel('zero','d','2026-10-07',1,COMMUNITY_DEFAULTS));
});
test('record identity authenticated by ciphertext; payload retention preserves budget/idempotency and unknown-send barriers', async t => {
  const h=harness(t),j=await h.preview(),row=await h.store().loadJob(h.session.tenantId,j.jobId);
  await h.db.prepare('UPDATE community_jobs SET reason = ? WHERE tenant_id = ?').bind('FORGED',h.session.tenantId).run();
  await assert.rejects(h.store().loadJob(h.session.tenantId,j.jobId));
  await h.db.prepare('UPDATE community_jobs SET reason = ? WHERE tenant_id = ?').bind(row.row.reason,h.session.tenantId).run();
  await h.store().transition(row,'unconfirmed');h.state.now+=31*DAY;
  assert.ok((await h.store().list(h.session.tenantId))[0].value.body);
  assert.equal((await h.store().recipientStatus(h.session.tenantId,j.contactId)).pending,true);
  const uncertain=await h.store().loadJob(h.session.tenantId,j.jobId);await h.store().transition(uncertain,'verified');h.state.now+=31*DAY;
  assert.equal((await h.store().list(h.session.tenantId))[0].value,null);
  assert.equal((await h.db.prepare('SELECT SUM(reserved) AS reserved FROM community_jobs').first()).reserved,1);
});
test('operator/support contact is shared across licenses, stop is sticky, and malformed history cannot generate help', async t => {
  const h=harness(t);await h.service().recordContact(h.session,h.target('other-license'));
  assert.equal((await h.preview()).reason,'SHARED_CONTACT_COOLDOWN');
  h.state.now+=4*DAY;h.state.messages=[{id:'stop',senderUserId:'ulo-one',sentAt:new Date(NOW).toISOString(),body:'unsubscribe'}];
  const j=await h.preview();assert.equal(j.reason,'RECIPIENT_MUTED');
  await assert.rejects(h.service().command(h.session,{action:'contact',contactId:j.contactId,muted:false,supportHold:false}),{code:'COMMUNITY_UNSUBSCRIBE_ACTIVE'});
  h.state.messages=[];assert.equal((await h.preview()).reason,'RECIPIENT_MUTED');
  h.state.messages=[{id:'foreign',senderUserId:'foreign-user',sentAt:new Date(NOW).toISOString(),body:'hello'}];await assert.rejects(h.preview(),{code:'COMMUNITY_HISTORY_INVALID'});
});
test('history partial, opt-out, unknown support, killed deployment and expired review fail closed', async t => {
  const h=harness(t);h.state.hasMore=true;assert.equal((await h.preview()).reason,'HISTORY_INCOMPLETE');
  h.state.hasMore=false;h.state.participant='ulo-two';h.state.optedIn=false;assert.equal((await h.preview()).reason,'PROVIDER_RESTRICTED');
  h.state.participant='ulo-three';h.state.optedIn=true;h.state.support=null;assert.equal((await h.preview()).reason,'SUPPORT_STATE_UNKNOWN');
  h.state.participant='ulo-four';h.state.support=false;const j=await h.preview();h.state.now+=DAY+1;await assert.rejects(h.review(j),{code:'COMMUNITY_REVIEW_EXPIRED'});
});
test('suppressed preview can become eligible after quiet hours or configurable first-message cooldown', async t => {
  const h=harness(t);h.state.now=Date.parse('2026-10-07T06:00:00Z');
  assert.equal((await h.preview()).reason,'QUIET_HOURS');
  h.state.now=NOW;assert.equal((await h.preview()).state,'review');
  const h2=harness(t);const s=await h2.service().status(h2.session);
  await h2.service().command(h2.session,{action:'settings',revision:s.revision,policy:{...s.policy,weekdays:[0,1,2,3,4,5,6]}});
  h2.state.messages=[{id:'first-message',senderUserId:'uno-one',sentAt:new Date(NOW-6*DAY).toISOString(),body:'Welcome'}];
  const before=await h2.preview();assert.equal(before.reason,'FIRST_NONRESPONSE_COOLDOWN');
  h2.state.now+=DAY;const after=await h2.preview();assert.equal(after.category,'useful_followup');assert.notEqual(after.jobId,before.jobId);
});
test('expired reviews release their barrier; actionable reviews remain visible behind more than 50 suppressed checks', async t => {
  const h=harness(t),j=await h.preview();
  for(let i=0;i<55;i++) await h.preview('synthetic-suppressed-'+i);
  assert.equal((await h.service().status(h.session)).jobs[0].jobId,j.jobId);
  h.state.now+=2*DAY;const after=await h.preview();assert.equal(after.state,'review');assert.notEqual(after.jobId,j.jobId);
  assert.equal((await h.store().loadJob(h.session.tenantId,j.jobId)).row.state,'suppressed');
});
test('expiry race cannot release a dispatching or uncertain-delivery barrier',async t=>{
  let raced=false;
  const h=harness(t,{decorateStore:store=>({...store,loadJob:async(tenant,id)=>{
    let record=await store.loadJob(tenant,id);
    if(!raced && record?.row.created_at < h.state.now - 86400000 && record.row.state === 'review') {raced=true;record=await store.transition(record,'unconfirmed');}
    return record;
  }})});
  const first=await h.preview();h.state.now+=2*DAY;
  assert.equal((await h.preview()).reason,'REVIEW_ALREADY_PENDING');
  assert.equal((await h.store().loadJob(h.session.tenantId,first.jobId)).row.state,'unconfirmed');
});


test('seven/thirty timing floors protect saved policies, direct eligibility and old clients', () => {
  for (const followupDays of [1, 6]) assert.throws(() => validateCommunityPolicy({...policy, followupDays}), {code:'COMMUNITY_POLICY_INVALID'});
  for (const secondPauseDays of [7, 29]) assert.throws(() => validateCommunityPolicy({...policy, secondPauseDays}), {code:'COMMUNITY_POLICY_INVALID'});
  const {tone:ignored, ...legacy} = policy;
  assert.equal(ignored, 'neutral');
  const effective = effectiveCommunityPolicy({...legacy, followupDays:1, secondPauseDays:7});
  assert.equal(effective.tone, 'neutral');
  assert.equal(effective.followupDays, 7);
  assert.equal(effective.secondPauseDays, 30);
  assert.equal(validateCommunityPolicy(legacy).tone, 'neutral');
  for (const followupDays of [1, 6, NaN, undefined]) {
    assert.equal(decision({policy:{...policy,followupDays}, messages:[outbound(6)]}).reason, 'FIRST_NONRESPONSE_COOLDOWN');
    assert.equal(decision({policy:{...policy,followupDays}, messages:[outbound(7)]}).category, 'useful_followup');
  }
  for (const secondPauseDays of [7, 29, NaN, undefined]) {
    assert.equal(decision({policy:{...policy,secondPauseDays}, messages:[outbound(60,'first'),outbound(29,'followup')]}).reason, 'SECOND_NONRESPONSE_PAUSE');
    assert.equal(decision({policy:{...policy,secondPauseDays}, messages:[outbound(60,'first'),outbound(30,'followup')]}).reason, 'WAITING_FOR_REPLY');
  }
});

test('old persisted owner settings are read safely without writes or early reviews', async t => {
  const h = harness(t);
  const {tone:ignored, ...legacy} = policy;
  assert.equal(ignored,'neutral');
  const saved = await h.store().saveRecord(h.session.tenantId,'policy','owner',null,{...legacy,followupDays:1,secondPauseDays:7});
  const status = await h.service().status(h.session);
  assert.equal(status.revision,saved.revision);
  assert.equal(status.policy.followupDays,7);
  assert.equal(status.policy.secondPauseDays,30);
  assert.equal(status.policy.tone,'neutral');
  assert.equal((await h.store().loadRecord(h.session.tenantId,'policy','owner')).value.followupDays,1);
  h.state.messages=[{id:'welcome',senderUserId:'uno-one',body:'Synthetic welcome',sentAt:new Date(NOW-6*DAY).toISOString()}];
  assert.equal((await h.preview()).reason,'FIRST_NONRESPONSE_COOLDOWN');
});

test('owner tone creates exact reviewed wording; a changed tone invalidates approval and never spends', async t => {
  const h=harness(t);
  const initial=await h.service().status(h.session);
  await h.service().command(h.session,{action:'settings',revision:initial.revision,policy:{...initial.policy,tone:'warm'}});
  const preview=await h.preview();
  assert.equal(preview.body,COMMUNITY_TONES.warm.welcome);
  assert.equal((await h.service().status(h.session)).templates.welcome,COMMUNITY_TONES.warm.welcome);
  const controls=await h.service().status(h.session);
  await h.service().command(h.session,{action:'settings',revision:controls.revision,policy:{...controls.policy,tone:'concise'}});
  await assert.rejects(h.review(preview),{code:'COMMUNITY_STATE_CHANGED'});
  assert.equal((await h.db.prepare('SELECT count(*) AS n FROM community_model_reservations').first()).n,0);
  for (const tone of ['sales','__proto__',{},null]) assert.throws(()=>validateCommunityPolicy({...policy,tone}),{code:'COMMUNITY_POLICY_INVALID'});
});

test('mute and resume preserve support holds and cannot undo STOP or mutate another tenant', async t => {
  const h=harness(t), j=await h.preview();
  await h.service().recordContact(h.session,h.target('other-license'),{supportHold:true});
  for (const muted of [true,false]) {
    await h.service().command(h.session,{action:'mute',contactId:j.contactId,muted});
    const contact=await h.store().loadRecord(h.session.tenantId,'contact',j.contactId);
    assert.equal(contact.value.supportHold,true);
    assert.equal(contact.value.muted,muted);
  }
  await assert.rejects(h.service().command({...h.session,tenantId:'tenant-two'},{action:'mute',contactId:j.contactId,muted:false}),{code:'COMMUNITY_CONTACT_NOT_FOUND'});
  h.state.messages=[{id:'stop',senderUserId:'ulo-one',sentAt:new Date(NOW-1000).toISOString(),body:'STOP'}];
  await h.preview();
  await assert.rejects(h.service().command(h.session,{action:'mute',contactId:j.contactId,muted:false}),{code:'COMMUNITY_UNSUBSCRIBE_ACTIVE'});
});

test('encrypted but replaced draft text is rejected during owner approval', async t => {
  const h=harness(t), j=await h.preview();
  const stored=await h.store().loadJob(h.session.tenantId,j.jobId);
  stored.value={...stored.value,body:'Unreviewed reward promise'};
  const changed=await h.store().transition(stored,'review');
  await assert.rejects(h.review({...j,revision:changed.row.revision}),{code:'COMMUNITY_RECHECK_REQUIRED'});
  assert.equal((await h.store().loadJob(h.session.tenantId,j.jobId)).row.state,'suppressed');
});


test('reusable broadcast approval is tenant-private, revision-bound and cannot race settings or another approval',async t=>{
  const h=harness(t),command={action:'broadcast',revision:null,broadcast:{category:'welcome',template:'Welcome to {{license_name}}.'}};
  const results=await Promise.allSettled([h.service().command(h.session,command),h.service().command(h.session,{...command,broadcast:{...command.broadcast,template:'Another welcome.'}})]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.find(r=>r.status==='rejected').reason.code,'COMMUNITY_STATE_CHANGED');
  const saved=await h.service().status(h.session);
  assert.equal((await h.service().status({...h.session,tenantId:'tenant-two'})).policy.broadcast,null);
  await assert.rejects(h.service().command({...h.session,subjectId:'not-owner'},{...command,revision:saved.revision}),{code:'COMMUNITY_OWNER_REQUIRED'});
  await assert.rejects(h.service().command({...h.session,tenantId:'tenant-two'},{...command,revision:saved.revision}),{code:'COMMUNITY_STATE_CHANGED'});
  const preview=await h.preview();assert.equal(preview.reusableBroadcast,true);
  await h.service().command(h.session,{action:'broadcast',revision:saved.revision,broadcast:null});
  await assert.rejects(h.review(preview),{code:'COMMUNITY_STATE_CHANGED'});
  const current=await h.service().status(h.session);assert.equal(current.policy.broadcast,null);
  assert.equal(current.liveDispatchEnabled,false);
});

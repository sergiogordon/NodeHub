import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createSqliteD1 } from './storage/d1-sqlite-shim.mjs';
import { createD1BroadcastAudienceStore } from './storage/d1-broadcast-audience-store.mjs';
import { createMessagingBroadcast } from './license-broadcast.mjs';
import { ProviderError } from './provider-http.mjs';
import { getLicenseBroadcastAudience, previewLicenseBroadcast } from '../src/lib/bff-client.ts';

const audience = 'all_eligible_ulos', proof = 's'.repeat(43);
function harness(t, count = 61, options = {}) {
  const db = createSqliteD1(); t.after(() => db.close());
  db.exec(readFileSync(new URL('../migrations/0036_broadcast_audience_walk.sql', import.meta.url), 'utf8'));
  const state = { now: 1000000, session: { tenantId: 'tenant', subjectId: 'uno' }, proof, optIn: true, calls: [], reads: 0,
    identities: Array.from({ length: count }, (_, i) => ({ id: `license-${String(i).padStart(5,'0')}`, alias: `Alias ${String(i).padStart(5,'0')}`, isBound: true, isLeased: true })) };
  const make = () => createMessagingBroadcast({ sessions: { requireSession: async () => { if (!state.session) throw new ProviderError('SIGN_IN_REQUIRED',401); return state.session; } },
    audienceStore: createD1BroadcastAudienceStore({ db, storageKey: 'ab'.repeat(32), now: () => state.now }), sessionProof: () => ({ id: state.proof }), now: () => state.now,
    readMessagingOptIn: async () => state.optIn, readLicenseIdentities: async () => state.identities,
    readMessagingEligibility: async (_, id) => {
      state.calls.push(id); await options.wait?.(id);
      if (options.unresolved === id) throw new ProviderError('UPSTREAM_TIMEOUT',504);
      return [{ unoUserId: 'uno', uloUserId: `private-operator-${Number(id.slice(-5)) % 29}`, isEligible: true, unoOptedIn: true, uloOptedIn: true, activeLeaseId: 'private-lease' }];
    },
  });
  const fetcher = async (path, init) => {
    state.reads++; const url = new URL(path,'http://localhost');
    const service = make(); // Every request lands in a new Worker instance.
    try {
      const result = init.method === 'POST' ? await service.preview({}, JSON.parse(init.body)) : await service.audience({},url.searchParams);
      return Response.json(result);
    } catch (error) { return Response.json({error:{code:error.code}},{status:error.status??503}); }
  };
  return { db, state, make, fetcher };
}

test('3345 real SQLite checkpoints resolve every candidate across independent Workers and dedupe all pages', async t => {
  const h = harness(t,3345);
  const result = await getLicenseBroadcastAudience(audience,h.fetcher);
  assert.equal(h.state.reads,134); assert.equal(h.state.calls.length,3345); assert.equal(new Set(h.state.calls).size,3345);
  assert.equal(result.state,'ok'); assert.equal(result.data.audience.checkedLicenses,3345);
  assert.equal(result.data.counts.eligible,29); assert.equal(result.data.audience.eligibleUlos,29);
  assert.equal(result.data.audience.excludedLicenses,3316); assert.equal(result.data.nextCursor,null);
  assert.equal(result.data.exclusions.find(x=>x.reason==='DUPLICATE_ULO').count,3316);
  assert.doesNotMatch(JSON.stringify(result),/private-operator|private-lease|session_hash|payload/);
  const before = h.state.calls.length;
  const preview = await previewLicenseBroadcast(audience,'Exact reviewed text',undefined,h.fetcher,result.data.resolutionId);
  assert.equal(preview.recipientCount,29); assert.equal(preview.liveAccepted,false); assert.equal(h.state.calls.length,before);
  assert.deepEqual(preview.recipients,result.data.recipients);
});

test('concurrent continuation has one claim, replay never repeats provider work, and session identity gates saved data',async t=>{
  let release, waitId;
  const h=harness(t,61,{wait:id=>id===waitId?new Promise(r=>{release=r;}):undefined});
  const first=await h.make().audience({},new URLSearchParams({audience}));
  waitId='license-00025'; const params=new URLSearchParams({audience,cursor:first.data.nextCursor});
  const pending=h.make().audience({},params);
  while(!release) await new Promise(r=>setImmediate(r));
  await assert.rejects(h.make().audience({},params),{code:'MESSAGING_BROADCAST_RESOLUTION_BUSY'});
  release(); const second=await pending, calls=h.state.calls.length;
  const replay=await h.make().audience({},params); assert.equal(replay.data.audience.checkedLicenses,50); assert.equal(h.state.calls.length,calls);
  h.state.proof='x'.repeat(43); await assert.rejects(h.make().audience({},new URLSearchParams({audience,cursor:second.data.nextCursor})),{code:'MESSAGING_BROADCAST_RESOLUTION_EXPIRED'});
  h.state.proof=proof; h.state.session={tenantId:'foreign',subjectId:'uno'};
  await assert.rejects(h.make().audience({},params),{code:'MESSAGING_BROADCAST_RESOLUTION_EXPIRED'});
});

test('inventory changes, opt-out, stale reviews and unresolved targets fail closed',async t=>{
  const h=harness(t);
  const first=await h.make().audience({},new URLSearchParams({audience}));
  h.state.identities[60].alias='changed';
  await assert.rejects(h.make().audience({},new URLSearchParams({audience,cursor:first.data.nextCursor})),{code:'MESSAGING_BROADCAST_AUDIENCE_CHANGED'});
  h.state.identities[60].alias='Alias 00060'; h.state.optIn=false;
  await assert.rejects(h.make().audience({},new URLSearchParams({audience,cursor:first.data.nextCursor})),{code:'MY_OPT_IN_REQUIRED'});
  h.state.optIn=true; const complete=await getLicenseBroadcastAudience(audience,h.fetcher);
  h.state.now+=300001;
  await assert.rejects(h.make().preview({},{audience,body:'Review',resolutionId:complete.data.resolutionId}),{code:'MESSAGING_BROADCAST_RESOLUTION_EXPIRED'});
  const unresolved=harness(t,31,{unresolved:'license-00030'}), result=await getLicenseBroadcastAudience(audience,unresolved.fetcher);
  assert.equal(result.state,'partial'); assert.equal(result.data.audience.checkedLicenses,31); assert.equal(result.data.nextCursor,null);
  await assert.rejects(unresolved.make().preview({},{audience,body:'Review',resolutionId:result.data.resolutionId}),{code:'MESSAGING_BROADCAST_PARTIAL_AUDIENCE'});
});

test('client stops on cancellation, non-progress and foreign snapshot rather than presenting a narrowed audience',async t=>{
  const h=harness(t), first=await h.make().audience({},new URLSearchParams({audience}));
  await assert.rejects(getLicenseBroadcastAudience(audience,async()=>Response.json(first)),{code:'MESSAGING_BROADCAST_AUDIENCE_INVALID'});
  let calls=0; const cancelled=new AbortController();
  await assert.rejects(getLicenseBroadcastAudience(audience,async()=>{calls++;cancelled.abort();return Response.json(first);},cancelled.signal));
  assert.equal(calls,1);
  const full=await getLicenseBroadcastAudience(audience,h.fetcher); let phase=0;
  await assert.rejects(getLicenseBroadcastAudience(audience,async()=>Response.json(phase++?full:first)),{code:'MESSAGING_BROADCAST_AUDIENCE_INVALID'});
});

test('durable result pages are encrypted and authenticated',async t=>{
  const h=harness(t,26), first=await h.make().audience({},new URLSearchParams({audience}));
  const row=await h.db.prepare('SELECT payload FROM broadcast_audience_pages').first(); assert.match(row.payload,/^v1\./);assert.doesNotMatch(row.payload,/private-operator|license/);
  await h.db.prepare('UPDATE broadcast_audience_pages SET page_offset = 1').run();
  await assert.rejects(h.make().audience({},new URLSearchParams({audience,cursor:first.data.nextCursor})),/STORAGE_DECRYPT_FAILED/);
});

test('expired claim cannot commit or leave a page; successor revision fences late completion',async t=>{
  const h=harness(t,26), owner={tenantId:'tenant',subjectId:'uno',sessionHash:createHash('sha256').update(proof).digest('hex')};
  const a=createD1BroadcastAudienceStore({db:h.db,storageKey:'ab'.repeat(32),now:()=>h.state.now});
  const b=createD1BroadcastAudienceStore({db:h.db,storageKey:'ab'.repeat(32),now:()=>h.state.now});
  const value={id:'a'.repeat(43),expiresAt:h.state.now+1800000,offset:0};
  const created=await a.create(owner,value), old=await a.claim(created);
  h.state.now+=120001;
  await assert.rejects(a.save(owner,old,0,[{state:'eligible'}],{...value,offset:1}),{code:'MESSAGING_BROADCAST_RESOLUTION_BUSY'});
  assert.equal((await a.pages(owner,value.id)).length,0);
  const fresh=await b.claim(await b.read(owner,value.id));
  await assert.rejects(a.save(owner,old,0,[{state:'eligible'}],{...value,offset:1}),{code:'MESSAGING_BROADCAST_RESOLUTION_BUSY'});
  await b.save(owner,fresh,0,[{state:'excluded'}],{...value,offset:1});
  assert.equal((await a.pages(owner,value.id)).length,1);
  assert.equal((await a.pages(owner,value.id,0)).length,0,'older metadata excludes concurrently committed pages');
  assert.equal((await a.read(owner,value.id)).value.offset,1);
});

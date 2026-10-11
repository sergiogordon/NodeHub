import test from "node:test";
import assert from "node:assert/strict";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { createBffRequestHandler } from "./bff.mjs";
import { createCloudflareRuntime } from './runtime/cloudflare-runtime.mjs';
import { runNodeHandler } from "./runtime/http-bridge.mjs";
import { createSqliteD1 } from "./storage/d1-sqlite-shim.mjs";
import { readMigrationSql } from "./storage/migration-fixtures.mjs";

const defaultOrigin='http://localhost:5173';
const fixtureClocks=new WeakSet();
const route='/api/licenses/messaging/broadcast/community';
async function harness(t, gates = {}) {
  const origin=gates.productionExecutor?'https://manage.unetworknodes.io':defaultOrigin;
  // A fixed local clock verifies binding and schedule without date drift.
  if (!fixtureClocks.has(t)) {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-07T12:00:00Z") });
    fixtureClocks.add(t);
  }
  const account = privateKeyToAccount(generatePrivateKey());
  const db = createSqliteD1(); db.exec(readMigrationSql()); t.after(() => db.close());
  const state = { owner: account.address, cookie: "", optedIn: true, archived: false, eligible: true, sends:0, modelRequests:0,queue:[],messages:[] };
  const record = () => ({conversation:{id:'conversation-one',licenseId:'license-one',leaseId:'lease-one',unoUserId:'uno-one',uloUserId:'ulo-one',unoBlockedAt:null,uloBlockedAt:null,createdAt:'2026-10-06T00:00:00Z',updatedAt:'2026-10-06T00:00:00Z'},userRole:'uno',myOptIn:true,theirOptIn:state.optedIn,isArchived:false,hasMore:false,messages:state.messages});
  const upstreamFetch = async (url, options = {}) => {
    const parsed = new URL(url);
    if (parsed.hostname === "api.openai.com") { state.modelRequests++;assert.fail("Community review must not use paid inference"); }
    assert.notEqual(parsed.hostname, "judge.example.test", "Luna must not transmit to a separately configured judge");
    if (parsed.pathname === "/auth/v1/logout") return new Response(null,{status:204});
    if (parsed.pathname === "/auth/v1/token") return Response.json({ access_token: "synthetic-access", refresh_token: "synthetic-refresh", expires_in: 3600, token_type: "bearer", user: { id: "uno-one" } });
    if (parsed.pathname === "/auth/v1/user") { const sub = `web3:ethereum:${account.address.toLowerCase()}`; return Response.json({ id: "uno-one", identities: [{ id: sub, user_id: "uno-one", provider: "web3", identity_data: { sub } }] }); }
    assert.equal(options.headers.authorization, "Bearer synthetic-access");
    if (parsed.pathname.endsWith("messaging_opt_in_get")) return Response.json(true);
    if (parsed.pathname.endsWith("licenses_get_all_ids")) return Response.json([{ id: "license-one", alias: "Synthetic node", isBound: true, isLeased: true, attested: null }]);
    if (parsed.pathname.endsWith("licenses_get_licenses")) return Response.json([{ id: "license-one", alias: "Synthetic node", ownerWalletAddress: state.owner, isLeased: true, leaseUserId: "ulo-one", flagged: false, isOnline: true, uptime: 0.985 }]);
    if (parsed.pathname.endsWith("get_lease_id_by_license")) return Response.json({ leaseCode: "lease-one", startAt: "2026-10-06T00:00:00Z", endAt: "2027-09-01T00:00:00Z", sharePercentage: 45, minUptimePercentage: 60 });
    if (parsed.pathname.endsWith("statistics_license_daily")) return Response.json([{ date: "2026-10-01", uptime: 0.9, sumMicros: 1200000, allocationCount: 2, buckets: ["license_owner"] }]);
    if (parsed.pathname.endsWith("kyc_get_status")) return Response.json({ status: "verified", isVerified: true, verifiedName: "PRIVATE OWNER NAME", verifiedAddress: "PRIVATE ADDRESS", userId: "uno-one" });
    if (parsed.pathname.endsWith("rewards_get_withdrawals")) return Response.json([{ id: "private-withdrawal", userId: "uno-one", amountMicros: 7000000, bypassedMinimum: false, createdAt: "2026-10-01T12:00:00Z", completedAt: null, request: { walletAddress: "private-wallet" } }]);
    if (parsed.pathname.endsWith("messaging_conversation_get_for_lease")) return Response.json(record().conversation);
    if (parsed.pathname.endsWith("messaging_conversations_list")) return Response.json([{ id: "conversation-one", licenseId: gates.summaryLicenseId ?? "license-one", unoUserId: "uno-one" }]);
    if (parsed.pathname.endsWith("messaging_contact_eligibility_get")) return Response.json([{ activeLeaseId: "lease-one", conversationId: "conversation-one", isEligible: state.eligible, reason: state.eligible ? "OK" : "LEASE_RESTRICTED", unoUserId: "uno-one", uloUserId: "ulo-one", unoOptedIn: true, uloOptedIn: state.optedIn }]);
    if (parsed.pathname.endsWith("messaging_conversation_get")) return Response.json(record());
    if (parsed.pathname.endsWith("messaging_send_message")) { state.sends++;if(!gates.productionExecutor)assert.fail("Community QA must not send messages");
      const body=JSON.parse(options.body),message={id:'synthetic-sent-'+state.sends,conversationId:'conversation-one',senderUserId:'uno-one',body:body.body,sentAt:new Date(Date.now()).toISOString(),readAt:null};state.messages.push(message);return Response.json({message}); }
    throw new Error(`Unexpected network destination: ${parsed.hostname}${parsed.pathname}`);
  };
  const env = { NODE_ENV: gates.productionExecutor?"production":"development", ...(gates.productionExecutor?{NODEHUB_DEPLOYMENT:"cloudflare-workers",NODEHUB_RELEASE_CHANNEL:"production",AUTOMATION_QUEUE:{send:async body=>state.queue.push(body)}}:{}), BFF_MODE: "live", UNETWORK_ALLOWED_ORIGINS: origin, NODEHUB_STORAGE_KEY: "ab".repeat(32), DB: db };
  let handler = createBffRequestHandler({ env, upstreamFetch });
  const call = async (path, body, requestOrigin = origin) => {
    const response = await runNodeHandler(handler, new Request(origin + path, { method: body === undefined ? "GET" : "POST", headers: { origin: requestOrigin, cookie: state.cookie, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) }));
    if (response.headers.getSetCookie().length) state.cookie = response.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
    return { status: response.status, body: await response.json() };
  };
  const challenge = await call("/api/auth/challenge", { address: account.address, chainId: 1 }); assert.equal(challenge.status, 200);
  const verified = await call("/api/auth/verify", { message: challenge.body.message, signature: await account.signMessage({ message: challenge.body.message }) }); assert.equal(verified.status, 200);
  const row = await db.prepare("SELECT id FROM accounts WHERE unetwork_subject = ?").bind("uno-one").first();
  const restart = () => { handler = createBffRequestHandler({ env: { ...env, SUPPORT_ASSIST_ENABLED: "0", NODEHUB_COMMUNITY_REVIEW:"1", NODEHUB_COMMUNITY_DEFAULT_TENANT_ID:row.id, TYPESAFE_JEV_URL: "https://judge.example.test", TYPESAFE_JEV_API_KEY: "synthetic-judge-key", ...(gates.productionExecutor?{NODEHUB_COMMUNITY_EXECUTOR_TENANT_ID:row.id,NODEHUB_COMMUNITY_REVIEW_TENANT_ID:row.id,NODEHUB_COMMUNITY_EXECUTOR_ID:'production-community-v1',NODEHUB_COMMUNITY_EXECUTOR_APPROVED:'1',NODEHUB_COMMUNITY_DELIVERY:'1',NODEHUB_COMMUNITY_BACKGROUND:'1',NODEHUB_REVIEWED_MESSAGING:'1'}:{}),...gates.env }, upstreamFetch }); };
  restart();
  state.logout = () => call("/api/auth/logout", {});
  return { call, state, db, restart, automation:()=>handler.automation,cloudflare:()=>createCloudflareRuntime({env,requestHandler:handler,assets:{fetch:async()=>new Response('synthetic')}}) };
}

test('authenticated BFF binds designated-owner defaults, durable Broadcasts audience and QA review without any dispatch/model',async t=>{
  const h=await harness(t);
  const session=await h.call('/api/session');assert.equal(session.body.data.communityAvailable,true);
  const status=await h.call(route);assert.equal(status.status,200);assert.equal(status.body.data.policy.enabled,true);
  const audience=await h.call(route+'/audience');assert.equal(audience.status,200);assert.equal(audience.body.data.recipients.length,1);
  const preview=await h.call(route,{action:'preview',licenseId:'license-one'});assert.equal(preview.status,200,JSON.stringify(preview.body));assert.equal(preview.body.data.state,'review');
  h.restart();
  const result=await h.call(route,{action:'review',jobId:preview.body.data.jobId,revision:preview.body.data.revision,decision:'approve'});
  assert.equal(result.status,200,JSON.stringify(result.body));assert.equal(result.body.data.state,'approved');assert.equal(result.body.data.liveDispatchEnabled,false);
  assert.equal(h.state.sends??0,0);assert.equal(h.state.modelRequests??0,0);
});
test('exact configured tenant completes owner preview/approval with global review off and mixed flags cannot broaden it', async t => {
  const env = { NODEHUB_COMMUNITY_REVIEW: '0' };
  const h = await harness(t, { env });
  const owner = await h.db.prepare("SELECT id FROM accounts WHERE unetwork_subject = 'uno-one'").first();
  env.NODEHUB_COMMUNITY_REVIEW_TENANT_ID = owner.id;
  h.restart();
  assert.equal((await h.call('/api/session')).body.data.communityAvailable, true);
  const preview = await h.call(route, { action: 'preview', licenseId: 'license-one' });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.equal(preview.body.data.state, 'review');
  const reviewed = await h.call(route, { action: 'review', jobId: preview.body.data.jobId, revision: preview.body.data.revision, decision: 'approve' });
  assert.equal(reviewed.status, 200, JSON.stringify(reviewed.body));
  assert.equal(reviewed.body.data.state, 'approved');
  assert.equal(reviewed.body.data.liveDispatchEnabled, false);
  env.NODEHUB_COMMUNITY_REVIEW = '1';
  env.NODEHUB_COMMUNITY_REVIEW_TENANT_ID = 'acct_' + 'f'.repeat(32);
  h.restart();
  assert.equal((await h.call('/api/session')).body.data.communityAvailable, false);
  assert.equal((await h.call(route)).status, 403);
  assert.equal(h.state.sends, 0);
  assert.equal(h.state.modelRequests, 0);
});
test('community HTTP boundary rejects CSRF, forged tenant, malformed commands/cursors and missing migration',async t=>{
  const h=await harness(t);
  assert.equal((await h.call(route,{action:'preview',licenseId:'license-one'},'https://foreign.example')).status,403);
  assert.equal((await h.call(route,{action:'preview',licenseId:'license-one',tenantId:'foreign'})).status,400);
  assert.equal((await h.call(route,{action:'send',licenseId:'license-one'})).status,400);
  assert.equal((await h.call(route+'?tenantId=foreign')).status,400);
  assert.equal((await h.call(route+'/audience?cursor=a&cursor=b')).status,400);
  h.db.exec('DROP TABLE community_jobs');
  assert.equal((await h.call(route)).status,503);
  assert.equal(h.state.sends??0,0);assert.equal(h.state.modelRequests??0,0);
});
test('logout removes community review access, owner gate is independent of live flags, and default Node remains inert',async t=>{
  const h=await harness(t);await h.state.logout();assert.equal((await h.call(route)).status,401);
  const inert=createBffRequestHandler({env:{NODE_ENV:'development',BFF_MODE:'live',UNETWORK_ALLOWED_ORIGINS:defaultOrigin},upstreamFetch:()=>assert.fail('no session must not read provider')});
  const response=await runNodeHandler(inert,new Request(defaultOrigin+route));assert.equal(response.status,401);
});

test('owner review and environment flags cannot activate community delivery or its queue processor',async t=>{
  const h=await harness(t,{env:{NODEHUB_COMMUNITY_BACKGROUND:'1',NODEHUB_COMMUNITY_DELIVERY:'1'}});
  const preview=await h.call(route,{action:'preview',licenseId:'license-one'});
  assert.equal(preview.body.data.provenance.tenantRevisionId,null);
  await h.call(route,{action:'review',jobId:preview.body.data.jobId,revision:preview.body.data.revision,decision:'approve'});
  assert.deepEqual(await h.automation().process('work-community-delivery-'+preview.body.data.jobId),{state:'disabled'});
  assert.equal((await h.call(route,{action:'activate',jobId:preview.body.data.jobId})).status,400);
  assert.equal((await h.call(route,{action:'dispatch',jobId:preview.body.data.jobId})).status,400);
  assert.equal(h.state.sends,0);assert.equal(h.state.modelRequests,0);
});

test('real BFF pins tenant publications with support disabled and rejects archived community evidence',async t=>{
  const h=await harness(t),knowledge='/api/settings/luna/knowledge';
  const saved=await h.call(knowledge,{action:'save',revision:null,text:'Approved private troubleshooting instructions.'});
  assert.equal(saved.status,200,JSON.stringify(saved.body));
  const published=await h.call(knowledge,{action:'publish',revision:saved.body.data.revision,draftId:saved.body.data.draft.id,reviewed:true,reviewedIssues:[],idempotencyKey:'community-bff-publish'});
  assert.equal(published.status,200,JSON.stringify(published.body));
  const preview=await h.call(route,{action:'preview',licenseId:'license-one'});
  assert.equal(preview.status,200,JSON.stringify(preview.body));
  assert.equal(preview.body.data.provenance.tenantRevisionId,published.body.data.active.id);
  assert.equal(JSON.stringify(preview.body).includes('Approved private troubleshooting instructions.'),false);
  await h.call(knowledge,{action:'archive',revision:published.body.data.revision,idempotencyKey:'community-bff-archive'});
  h.restart();
  const reviewed=await h.call(route,{action:'review',jobId:preview.body.data.jobId,revision:preview.body.data.revision,decision:'approve'});
  assert.ok(reviewed.status===409 || reviewed.body.data?.state==='suppressed',JSON.stringify(reviewed.body));
  assert.equal(h.state.sends,0);assert.equal(h.state.modelRequests,0);
});


test('owner approves reusable wording once; restart preserves it and settings cannot inject different wording',async t=>{
  const h=await harness(t),broadcast={category:'welcome',template:'Welcome to {{license_name}}. Reply here for help.'};
  const initial=await h.call(route),saved=await h.call(route,{action:'broadcast',revision:initial.body.data.revision,broadcast});
  assert.equal(saved.status,200,JSON.stringify(saved.body));assert.deepEqual(saved.body.data.policy.broadcast,broadcast);
  h.restart();const current=await h.call(route);assert.deepEqual(current.body.data.policy.broadcast,broadcast);
  const preview=await h.call(route,{action:'preview',licenseId:'license-one'});
  assert.equal(preview.body.data.reusableBroadcast,true);assert.equal(preview.body.data.body,'Welcome to Synthetic node. Reply here for help.');
  assert.equal((await h.call(route,{action:'review',jobId:preview.body.data.jobId,revision:preview.body.data.revision,decision:'approve'})).status,200);
  assert.equal((await h.call(route,{action:'settings',revision:current.body.data.revision,policy:{...current.body.data.policy,broadcast:{...broadcast,template:'Unapproved replacement'}}})).status,409);
  const legacyPolicy={...current.body.data.policy};delete legacyPolicy.broadcast;
  const legacySave=await h.call(route,{action:'settings',revision:current.body.data.revision,policy:legacyPolicy});assert.equal(legacySave.status,200);assert.deepEqual(legacySave.body.data.policy.broadcast,broadcast);
  assert.equal((await h.call(route,{action:'broadcast',revision:legacySave.body.data.revision,broadcast},'https://foreign.example')).status,403);
  assert.equal((await h.call(route,{action:'broadcast',revision:legacySave.body.data.revision,broadcast,tenantId:'foreign'})).status,400);
  assert.equal(h.state.sends,0);assert.equal(h.state.modelRequests,0);
});

test('owner finite preparation persists disabled across restart, expires and pauses with CAS; never queues or sends',async t=>{
  const h=await harness(t),path=route+'/activation';
  const empty=await h.call(path);assert.equal(empty.status,200);assert.equal(empty.body.data.state,'empty');
  const preview=await h.call(route,{action:'preview',licenseId:'license-one'});
  const reviewed=await h.call(route,{action:'review',jobId:preview.body.data.jobId,revision:preview.body.data.revision,decision:'approve'});assert.equal(reviewed.status,200);
  const now=Date.now(),body={action:'prepare',revision:null,jobIds:[reviewed.body.data.jobId],startsAt:now,expiresAt:now+3600000,dailyLimit:1,cumulativeLimit:1};
  const prepared=await h.call(path,body);assert.equal(prepared.status,200,JSON.stringify(prepared.body));assert.equal(prepared.body.data.state,'prepared');assert.equal(prepared.body.data.executorConnected,false);assert.equal(prepared.body.data.liveDispatchEnabled,false);
  h.restart();assert.deepEqual((await h.call(path)).body.data,prepared.body.data);
  assert.equal((await h.call(path,body)).status,409);
  const paused=await h.call(path,{action:'pause',revision:prepared.body.data.revision});assert.equal(paused.body.data.state,'paused');
  t.mock.timers.tick(3600001);assert.equal((await h.call(path)).body.data.state,'expired');
  assert.equal(h.state.sends,0);assert.equal(h.state.modelRequests,0);
  await h.automation().scheduled();
  assert.equal(h.state.sends,0);
});
test('activation HTTP denies CSRF, query injection, broadened authority, unapproved or foreign jobs, malformed finite limits and logout',async t=>{
  const h=await harness(t),path=route+'/activation',body={action:'prepare',revision:null,jobIds:['a'.repeat(64)],startsAt:Date.now(),expiresAt:Date.now()+3600000,dailyLimit:1,cumulativeLimit:1};
  assert.equal((await h.call(path,body,'https://foreign.example')).status,403);
  assert.equal((await h.call(path+'?tenantId=foreign')).status,400);
  for(const patch of [{enabled:true},{tenantId:'foreign'},{action:'activate'},{jobIds:[]},{jobIds:['a'.repeat(64),'a'.repeat(64)]},{dailyLimit:26},{expiresAt:Date.now()+86400001}])assert.equal((await h.call(path,{...body,...patch})).status,400);
  const p=await h.call(route,{action:'preview',licenseId:'license-one'});assert.equal((await h.call(path,{...body,jobIds:[p.body.data.jobId]})).status,400);
  await h.state.logout();assert.equal((await h.call(path)).status,401);
  assert.equal(h.state.sends,0);
});

test('activation controls remain owner-review gated and runtime/source-off cannot report live dispatch',async t=>{
  const h=await harness(t,{env:{NODEHUB_COMMUNITY_BACKGROUND:'1',UNETWORK_LIVE_MESSAGING:'1'}});
  const result=await h.call(route+'/activation');assert.equal(result.status,200);assert.equal(result.body.data.executorConnected,false);assert.equal(result.body.data.liveDispatchEnabled,false);
  const off=await harness(t,{env:{NODEHUB_COMMUNITY_REVIEW:'0'}});assert.equal((await off.call(route+'/activation')).status,503);
  assert.equal(h.state.sends,0);assert.equal(off.state.sends,0);
});

test('actual production BFF HTTP finite authority -> cron -> queue processor -> encrypted outbox receipt, no duplicate POST',async t=>{
  const h=await harness(t,{productionExecutor:true}),path=route+'/activation';
  assert.equal((await h.call(route)).body.data.executorAvailable,true);
  const p=await h.call(route,{action:'preview',licenseId:'license-one'});assert.equal(p.status,200);
  const reviewed=await h.call(route,{action:'review',jobId:p.body.data.jobId,revision:p.body.data.revision,decision:'approve'});assert.equal(reviewed.status,200);
  const prepared=await h.call(path,{action:'prepare',revision:null,jobIds:[reviewed.body.data.jobId],startsAt:Date.now(),expiresAt:Date.now()+3600000,dailyLimit:1,cumulativeLimit:1});assert.equal(prepared.status,200,JSON.stringify(prepared.body));assert.equal(prepared.body.data.executorConnected,true);assert.equal(prepared.body.data.liveDispatchEnabled,false);
  const body={action:'activate',revision:prepared.body.data.revision,acknowledgement:'exact-reviewed-scope-v1'};
  assert.equal((await h.call(path,body,'https://foreign.example')).status,403);
  const active=await h.call(path,body);assert.equal(active.status,200,JSON.stringify(active.body));assert.equal(active.body.data.state,'active');assert.equal(active.body.data.liveDispatchEnabled,true);
  assert.equal((await h.call(path,body)).status,409);
  h.restart();await h.cloudflare().scheduled();const queued=h.state.queue.find(m=>m.workId==='work-community-delivery-'+reviewed.body.data.jobId);assert.ok(queued);
  let acked=0,retried=0;await h.cloudflare().queue({messages:[{body:queued,ack:()=>acked++,retry:()=>retried++}]});assert.equal(acked,1);assert.equal(retried,0);assert.equal(h.state.sends,1);
  h.restart();await h.automation().process(queued.workId);assert.equal(h.state.sends,1);
  const status=await h.call(route);assert.equal(status.body.data.jobs[0].state,'verified');
  const outbox=await h.db.prepare("SELECT state FROM messaging_outbox").all();assert.ok(outbox.results.some(r=>r.state==='verified'));
  assert.equal(h.state.modelRequests,0);
});
test('beta-style BFF authority request fails closed even after preparation and flags cannot broaden tenant',async t=>{
  const h=await harness(t),path=route+'/activation';
  assert.equal((await h.call(path,{action:'activate',revision:null,acknowledgement:'exact-reviewed-scope-v1'})).status,503);
  assert.equal(h.state.sends,0);
});

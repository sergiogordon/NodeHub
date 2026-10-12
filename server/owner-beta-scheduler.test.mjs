import test from "node:test";
import assert from "node:assert/strict";
import { createOwnerBetaScheduler, assertOwnerBetaCanonicalCutover, OWNER_BETA_CANONICAL_ACCOUNT as OWNER } from "./owner-beta-scheduler.mjs";
import { createSqliteD1 } from "./storage/d1-sqlite-shim.mjs";
import { readMigrations } from "./storage/migration-fixtures.mjs";
import { createD1SupportBrainStore } from "./storage/d1-support-brain-store.mjs";
import { createD1RewardReviewStore } from "./storage/d1-reward-review-store.mjs";
import { createRewardReviewService } from "./reward-review-service.mjs";
import { createSupportRuns } from "./support-runs.mjs";
import { ACCOUNT_DISCLOSURE as TERMS } from "../src/lib/account-disclosure.mjs";

const BETA = "acct_" + "b".repeat(32), OTHER = "acct_" + "c".repeat(32), ORG = "org_" + "b".repeat(32);
const SUBJECT = "owner-subject", WALLET = "0x" + "1".repeat(40), ORIGIN = "https://beta.unetworknodes.io";
const START = Date.parse("2026-10-09T13:00:00.000Z"); // 08:00 Chicago
async function seedAccount(db, account, subject = SUBJECT, wallet = WALLET) {
  await db.prepare("INSERT INTO accounts(id,unetwork_subject,wallet_address,status,plan_id,created_at,updated_at) VALUES (?,?,?,'active','free',?,?)").bind(account,subject,wallet,new Date(START).toISOString(),new Date(START).toISOString()).run();
}
async function harness(t, options = {}) {
  const db = createSqliteD1(), canonical = createSqliteD1(); t.after(() => { db.close(); canonical.close(); });
  for (const migration of readMigrations()) {
    const number = Number(migration.name.slice(0,4));
    if (number <= 27 || number === 29) db.exec(migration.sql);
    if (number <= 24 || number === 28) canonical.exec(migration.sql);
  }
  await seedAccount(db,BETA); await seedAccount(canonical,OWNER); await seedAccount(canonical,OTHER,"other-subject","0x" + "2".repeat(40));
  const stamp = new Date(START).toISOString();
  await db.prepare("INSERT INTO organizations(id,account_id,name,created_at) VALUES (?,?,'Owner',?)").bind(ORG,BETA,stamp).run();
  await db.prepare("INSERT INTO organization_members(organization_id,account_id,subject_id,wallet_address,role,created_at) VALUES (?,?,?,?,'owner',?)").bind(ORG,BETA,SUBJECT,WALLET,stamp).run();
  await canonical.prepare("INSERT INTO organizations(id,account_id,name,created_at) VALUES (?, ?, 'Canonical owner', ?)").bind(ORG,OWNER,stamp).run();
  await canonical.prepare("INSERT INTO organization_members(organization_id,account_id,subject_id,wallet_address,role,created_at) VALUES (?,?,?,?,'owner',?)").bind(ORG,OWNER,SUBJECT,WALLET,stamp).run();
  const receipt = crypto.randomUUID();
  await db.prepare("INSERT INTO account_acceptance(account_id,subject_id,revision,mutation_id,terms_version,privacy_version,google_version,google_decision,accepted_at,updated_at,action) VALUES (?,?,?,?,?,?,?,'declined',?,?,'accept_terms')").bind(BETA,SUBJECT,receipt,crypto.randomUUID(),TERMS.termsVersion,TERMS.privacyVersion,TERMS.googleVersion,stamp,stamp).run();
  await db.prepare("INSERT INTO account_acceptance_events(id,account_id,subject_id,revision,terms_version,privacy_version,google_version,google_decision,accepted_at,recorded_at,action) VALUES (?,?,?,?,?,?,?,'declined',?,?,'accept_terms')").bind(crypto.randomUUID(),BETA,SUBJECT,receipt,TERMS.termsVersion,TERMS.privacyVersion,TERMS.googleVersion,stamp,stamp).run();
  const proof = { id: "s".repeat(43), betaAccountId: BETA, subjectId: SUBJECT, walletAddress: WALLET, origin: ORIGIN };
  await db.prepare("INSERT INTO sessions(id,account_id,organization_id,unetwork_subject,wallet_address,chain_id,origin,encrypted_access_token,encrypted_refresh_token,access_expires_at,expires_at,created_at,updated_at) VALUES (?,?,?,?,?,1,?,'encrypted-fixture','encrypted-fixture',?,?,?,?)").bind(proof.id,BETA,ORG,SUBJECT,WALLET,ORIGIN,START+86400000,START+86400000,stamp,stamp).run();
  await canonical.prepare("INSERT INTO automation_preferences(tenant_id,reward_review_enabled,message_triage_enabled,uptime_threshold_basis_pts,reward_threshold_micros,updated_at) VALUES (?,0,0,9000,'10000',?)").bind(OWNER,stamp).run();
  const state = { now: START, proof, models: 0, discoveries: 0, nativeCalls: 0, pages: [{ coverage: "complete", nextCursor: null, candidates: [{ licenseId: "license-one", conversationId: "conversation-one", latestMessageId: "message-one" }] }], cutover: crypto.randomUUID(), settings: crypto.randomUUID(), onNative: async () => {} };
  const approvedAt = new Date(START - 1000).toISOString();
  const activate = async () => canonical.prepare("INSERT INTO owner_beta_executor_cutovers(account_id,revision,state,source_sha,manifest_sha256,approval_reference,approved_at,updated_at) VALUES (?,?,'active',?,?,'local test approval fixture',?,?)").bind(OWNER,state.cutover,"a".repeat(40),"b".repeat(64),approvedAt,stamp).run();
  if (options.active !== false) await activate();
  const store = createD1SupportBrainStore({ db:canonical,storageKey:"ab".repeat(32) });
  const native = createSupportRuns({ store, now: () => state.now,
    brain: { prepare: async () => { state.models++; await state.onNative(); return { draft: "Reviewed test draft", summary: "Owner review required", provenance: { provider: "local-test" } }; } },
    loadTarget: async (_session, selection) => ({ licenseId: selection.licenseId, conversationId: selection.conversationId, leaseId: "lease-one", eligibility: { isEligible: true, uloUserId: "recipient-one" } }),
    loadConversation: async (_session, target) => ({ conversation: { id: target.conversationId, licenseId: target.licenseId, leaseId: "lease-one", unoUserId: SUBJECT, uloUserId: "recipient-one" }, hasMore: false, messages: [{ id: state.pages.flatMap(page => page.candidates).find(candidate => candidate.conversationId === target.conversationId)?.latestMessageId ?? "message-one", senderUserId: "recipient-one", sentAt: new Date(state.now-3600000).toISOString(), body: "How do I install the APK?" }] }),
  });
  const broker = {
    async assertSchedulerAuthority() {
      return {...await assertOwnerBetaCanonicalCutover({canonicalDb:canonical,expectedSourceSha:"a".repeat(40),expectedManifestDigest:"b".repeat(64),now:()=>state.now}),lunaSettingsRevision:state.settings};
    },
    async createScheduledNativeRun(_proof, command) {
      state.nativeCalls++;
      assert.equal(command.cutoverRevision,(await broker.assertSchedulerAuthority()).cutoverRevision);
      assert.equal(command.releaseSha,"a".repeat(40)); assert.equal(command.manifestSha256,"b".repeat(64));
      const { cutoverRevision: _revision, releaseSha: _releaseSha, manifestSha256: _manifestSha256, ...input } = command;
      return native.create({ session: { tenantId:OWNER,subjectId:SUBJECT }, ...input });
    },
  };
  const scheduler = (executionEnabled = true) => createOwnerBetaScheduler({ betaDb:db,broker,betaAccountId:BETA,releaseSha:"a".repeat(40),manifestSha256:"b".repeat(64),requireBetaSession: async () => state.proof,discoverUnreadPage: async (_proof,cursor) => { state.discoveries++; return state.pages[cursor ? 1 : 0]; },executionEnabled,now:()=>state.now });
  const enable = async () => scheduler().setSchedule({ enabled:true,expectedRevision:null,mutationId:crypto.randomUUID() });
  return {db,canonical,state,scheduler,enable,activate,broker,store};
}

test("unapproved cutover is unavailable; no opt-in, discovery, run or budget row is fabricated",async t=>{
  const h=await harness(t,{active:false});
  assert.equal((await h.scheduler().status()).executionAvailable,false);
  await assert.rejects(h.enable(),{code:"OWNER_BETA_CUTOVER_REQUIRED"});
  assert.deepEqual(await h.scheduler().tick(),{state:"disabled",processed:0});
  assert.equal(h.state.discoveries,0);assert.equal(h.state.models,0);
  assert.equal((await h.canonical.prepare("SELECT count(*) n FROM support_runs").first()).n,0);
});
test("disabled scheduler reports the stored opt-in without claiming execution and permits no re-enable",async t=>{
  const h=await harness(t);const enabled=await h.enable();const disabled=h.scheduler(false);
  const status=await disabled.status();assert.equal(status.enabled,true);assert.equal(status.revision,enabled.revision);
  assert.equal(status.executionAvailable,false);assert.equal(status.executionGateCode,"OWNER_BETA_SCHEDULER_DISABLED");assert.equal(status.nextMessageRun,null);
  await assert.rejects(disabled.setSchedule({enabled:true,expectedRevision:enabled.revision,mutationId:crypto.randomUUID()}),{code:"OWNER_BETA_SCHEDULER_DISABLED"});
  assert.deepEqual(await disabled.tick(),{state:"disabled",processed:0});assert.equal(h.state.discoveries,0);assert.equal(h.state.models,0);
});
test("stale opt-in with a null cutover revision stays blocked until fresh owner reauthorization",async t=>{
  const h=await harness(t);const enabled=await h.enable(), nextCutover=crypto.randomUUID();
  await h.canonical.prepare("UPDATE owner_beta_executor_cutovers SET revision=? WHERE account_id=?").bind(nextCutover,OWNER).run();
  await h.db.prepare("UPDATE owner_beta_schedules SET cutover_revision=NULL WHERE beta_account_id=?").bind(BETA).run();
  const unavailable=await h.scheduler().status();
  assert.equal(unavailable.enabled,true);assert.equal(unavailable.executionAvailable,false);
  assert.equal(unavailable.executionGateCode,"OWNER_BETA_CUTOVER_REQUIRED");assert.equal(unavailable.nextMessageRun,null);
  await assert.rejects(h.scheduler().tick(),{code:"OWNER_BETA_CUTOVER_REQUIRED"});
  assert.equal(h.state.discoveries,0);assert.equal(h.state.models,0);
  const reauthorized=await h.scheduler().setSchedule({enabled:true,expectedRevision:enabled.revision,mutationId:crypto.randomUUID()});
  assert.notEqual(reauthorized.revision,enabled.revision);
  assert.equal((await h.db.prepare("SELECT cutover_revision FROM owner_beta_schedules WHERE beta_account_id=?").bind(BETA).first()).cutover_revision,nextCutover);
  assert.equal((await h.scheduler().tick()).state,"completed");assert.equal(h.state.models,1);
});
test("persisted schedule execution fails closed when canonical source or manifest pins differ",async t=>{
  const h=await harness(t);await h.enable();const original=h.broker.assertSchedulerAuthority;
  h.broker.assertSchedulerAuthority=async(...args)=>({...await original(...args),manifestSha256:"c".repeat(64)});
  const unavailable=await h.scheduler().status();
  assert.equal(unavailable.executionAvailable,false);assert.equal(unavailable.executionGateCode,"OWNER_BETA_CUTOVER_REQUIRED");
  await assert.rejects(h.scheduler().tick(),{code:"OWNER_BETA_CUTOVER_REQUIRED"});
  assert.equal(h.state.discoveries,0);assert.equal(h.state.models,0);
});
test("same-revision schedule predating cutover approval cannot execute until owner reauthorizes",async t=>{
  const h=await harness(t);const enabled=await h.enable(), approvedAt=new Date(START+1000).toISOString();
  await h.canonical.prepare("UPDATE owner_beta_executor_cutovers SET approved_at=? WHERE account_id=?").bind(approvedAt,OWNER).run();
  h.state.now=START+2000;
  const unavailable=await h.scheduler().status();
  assert.equal(unavailable.enabled,true);assert.equal(unavailable.executionAvailable,false);
  assert.equal(unavailable.executionGateCode,"OWNER_BETA_CUTOVER_REAUTH_REQUIRED");assert.equal(unavailable.nextMessageRun,null);
  await assert.rejects(h.scheduler().tick(),{code:"OWNER_BETA_CUTOVER_REAUTH_REQUIRED"});
  assert.equal(h.state.discoveries,0);assert.equal(h.state.models,0);
  const reauthorized=await h.scheduler().setSchedule({enabled:true,expectedRevision:enabled.revision,mutationId:crypto.randomUUID()});
  assert.notEqual(reauthorized.revision,enabled.revision);
  assert.equal((await h.scheduler().tick()).state,"completed");assert.equal(h.state.models,1);
});
test("native generation uses canonical encrypted reservation, not a second beta allowance",async t=>{
  const h=await harness(t); await h.enable();
  const result=await h.scheduler().tick();assert.equal(result.state,"completed");assert.equal(h.state.models,1);
  const canonical=await h.canonical.prepare("SELECT * FROM support_runs").first();assert.equal(canonical.tenant_id,OWNER);assert.doesNotMatch(canonical.payload,/Reviewed test draft/);
  const beta=await h.db.prepare("SELECT * FROM owner_beta_schedule_slots").first();assert.doesNotMatch(JSON.stringify(beta),/Reviewed test draft|customerDraft|pilotBudget|apiKey/);
  assert.equal((await h.db.prepare("SELECT count(*) n FROM support_runs").first()).n,0);
});
test("concurrent ticks and next-slot replay share one native reservation and model invocation",async t=>{
  const h=await harness(t);await h.enable();
  const results=await Promise.all([h.scheduler().tick(),h.scheduler().tick()]);assert.ok(results.some(result=>result.state==="completed"));assert.equal(h.state.models,1);
  h.state.now+=12*3600000;await h.scheduler().tick();assert.equal(h.state.models,1);
  assert.equal((await h.canonical.prepare("SELECT count(*) n FROM support_runs").first()).n,1);
});
test("candidate pagination is bounded, durable and continues outside a due hour",async t=>{
  const h=await harness(t);h.state.pages=[{coverage:"partial",nextCursor:"cursor-one",candidates:[{licenseId:"license-one",conversationId:"conversation-one",latestMessageId:"message-one"},{licenseId:"license-two",conversationId:"conversation-two",latestMessageId:"message-two"}]},{coverage:"complete",nextCursor:null,candidates:[]}];
  await h.enable();assert.equal((await h.scheduler().tick()).state,"pending");h.state.now+=3600000;
  assert.equal((await h.scheduler().tick()).state,"pending");assert.equal((await h.scheduler().tick()).state,"completed");assert.equal(h.state.models,2);assert.equal(h.state.discoveries,2);
});
test("revoked/expired/cross-origin/non-owner session and stale terms stop dispatch",async t=>{
  for(const kind of ["revoke","expired","origin","owner","terms"]){
    const h=await harness(t);await h.enable();
    if(kind==="revoke")await h.db.prepare("DELETE FROM sessions WHERE id=?").bind(h.state.proof.id).run();
    if(kind==="expired")h.state.now+=86400000;
    if(kind==="origin")h.state.proof={...h.state.proof,origin:"https://manage.unetworknodes.io"};
    if(kind==="owner")await h.db.prepare("UPDATE organization_members SET role='admin'").run();
    if(kind==="terms")await h.db.prepare("UPDATE account_acceptance SET privacy_version='old'").run();
    await assert.rejects(h.scheduler().tick());assert.equal(h.state.models,0);assert.equal(h.state.discoveries,0);
  }
});
test("opting out does not require a current cutover",async t=>{
  const h=await harness(t);const enabled=await h.enable();await h.canonical.prepare("UPDATE owner_beta_executor_cutovers SET state='stopped'").run();
  await assert.rejects(h.scheduler().tick(),{code:"OWNER_BETA_CUTOVER_REQUIRED"});
  const stopped=await h.scheduler().setSchedule({enabled:false,expectedRevision:enabled.revision,mutationId:crypto.randomUUID()});assert.equal(stopped.enabled,false);assert.equal(h.state.models,0);
});
test("uncertain native response replays same existing reservation without second paid attempt",async t=>{
  const h=await harness(t);await h.enable();const original=h.broker.createScheduledNativeRun;
  h.broker.createScheduledNativeRun=async(...args)=>{await original(...args);throw Object.assign(new Error("uncertain"),{code:"OWNER_BETA_TRANSPORT_UNCERTAIN"});};
  assert.equal((await h.scheduler().tick()).state,"paused");assert.equal(h.state.models,1);
  h.broker.createScheduledNativeRun=original;assert.equal((await h.scheduler().tick()).state,"completed");assert.equal(h.state.models,1);
});
test("logout during native generation suppresses slot publication and new calls",async t=>{
  const h=await harness(t);await h.enable();h.state.onNative=()=>h.db.prepare("DELETE FROM sessions WHERE id=?").bind(h.state.proof.id).run();
  const result=await h.scheduler().tick();assert.equal(result.state,"paused");assert.equal(result.errorCode,"OWNER_BETA_SESSION_REQUIRED");
  assert.equal((await h.db.prepare("SELECT results FROM owner_beta_schedule_slots").first()).results,"[]");
  await assert.rejects(h.scheduler().tick());assert.equal(h.state.models,1);
});
test("bad coverage, injected candidates and caller-selected schedule/clock fail closed",async t=>{
  const h=await harness(t);await h.enable();h.state.pages=[{coverage:"unavailable",nextCursor:null,candidates:[]}];
  assert.equal((await h.scheduler().tick()).errorCode,"OWNER_BETA_DISCOVERY_INCOMPLETE");assert.equal(h.state.models,0);
  await assert.rejects(h.scheduler().tick({scheduledTime:START-86400000}),{code:"OWNER_BETA_TICK_INVALID"});
  await assert.rejects(h.scheduler().setSchedule({enabled:true,expectedRevision:null,mutationId:crypto.randomUUID(),tenantId:OTHER}),{code:"OWNER_BETA_SCHEDULE_INVALID"});
});
test("canonical cutover cannot activate over paused/running/queued legacy work, and failed batch rolls back",async t=>{
  const h=await harness(t,{active:false});const stamp=new Date(START).toISOString();
  await h.canonical.prepare("INSERT INTO automation_runs(tenant_id,run_id,kind,schedule_key,state,started_by,started_at,updated_at) VALUES (?,'legacy-run','message_triage','legacy-slot','paused','owner',?,?)").bind(OWNER,stamp,stamp).run();
  await h.canonical.prepare("INSERT INTO automation_work_items(work_id,tenant_id,run_id,kind,state,available_at,created_at,updated_at) VALUES ('work-legacy',?,'legacy-run','message_triage','paused',?,?,?)").bind(OWNER,stamp,stamp,stamp).run();
  await assert.rejects(h.activate(),/OWNER_BETA_LEGACY_NOT_DRAINED/);
  assert.equal((await h.canonical.prepare("SELECT count(*) n FROM owner_beta_executor_cutovers").first()).n,0);
  await assert.rejects(h.canonical.batch([h.canonical.prepare("UPDATE automation_preferences SET reward_review_enabled=1 WHERE tenant_id=?").bind(OWNER),h.canonical.prepare("INSERT INTO owner_beta_executor_cutovers(account_id,revision,state,source_sha,manifest_sha256,approval_reference,approved_at,updated_at) VALUES (?,?,'active',?,?,'test',?,?)").bind(OWNER,crypto.randomUUID(),"a".repeat(40),"b".repeat(64),stamp,stamp)]),/OWNER_BETA_LEGACY_NOT_DRAINED/);
  assert.equal((await h.canonical.prepare("SELECT reward_review_enabled FROM automation_preferences WHERE tenant_id=?").bind(OWNER).first()).reward_review_enabled,0);
  assert.equal((await h.canonical.prepare("SELECT state FROM automation_work_items").first()).state,"paused");
});
test("active owner trigger blocks stale legacy inserts/re-enable; other owners and reward kind remain unaffected",async t=>{
  const h=await harness(t);const stamp=new Date(START).toISOString();
  await assert.rejects(h.canonical.prepare("UPDATE automation_preferences SET message_triage_enabled=1 WHERE tenant_id=?").bind(OWNER).run(),/OWNER_BETA_EXECUTOR_ACTIVE/);
  const insert=(tenant,kind,key)=>h.canonical.prepare("INSERT INTO automation_runs(tenant_id,run_id,kind,schedule_key,state,started_by,started_at,updated_at) VALUES (?,?,?,?,'queued','owner',?,?)").bind(tenant,key,kind,key,stamp,stamp).run();
  await insert(OWNER,"message_triage","stale-slot");
  const denied=await h.canonical.prepare("SELECT state,error_code FROM automation_runs WHERE tenant_id=?").bind(OWNER).first();
  assert.deepEqual({...denied},{state:"failed",error_code:"OWNER_BETA_EXECUTOR_ACTIVE"});
  await insert(OTHER,"message_triage","other-slot");await insert(OWNER,"reward_review","reward-slot");
  assert.equal((await h.canonical.prepare("SELECT count(*) n FROM automation_runs").first()).n,3);
});
test("stopping cutover keeps legacy opt-in disabled, preserves audit and does not resume work",async t=>{
  const h=await harness(t);await h.canonical.prepare("UPDATE owner_beta_executor_cutovers SET state='stopped',updated_at=?").bind(new Date(START+1000).toISOString()).run();
  assert.equal((await h.canonical.prepare("SELECT message_triage_enabled FROM automation_preferences WHERE tenant_id=?").bind(OWNER).first()).message_triage_enabled,0);
  assert.equal((await h.canonical.prepare("SELECT count(*) n FROM owner_beta_executor_cutover_events").first()).n,2);
  assert.equal((await h.canonical.prepare("SELECT count(*) n FROM automation_work_items").first()).n,0);
});


test("fresh canonical authority binds source, manifest, revision and owner identity", async t => {
  const h=await harness(t);
  const args={canonicalDb:h.canonical,expectedSourceSha:"a".repeat(40),expectedManifestDigest:"b".repeat(64),expectedRevision:h.state.cutover,now:()=>h.state.now};
  const result=await assertOwnerBetaCanonicalCutover(args);
  assert.equal(result.canonicalAccountId,OWNER);assert.equal(result.cutoverRevision,h.state.cutover);
  assert.deepEqual(Object.keys(result).sort(),["approvedAt","canonicalAccountId","cutoverRevision","manifestSha256","sourceSha"]);
  for(const overrides of [{expectedSourceSha:"c".repeat(40)},{expectedManifestDigest:"c".repeat(64)},{expectedRevision:crypto.randomUUID()}]) await assert.rejects(assertOwnerBetaCanonicalCutover({...args,...overrides}),{code:"OWNER_BETA_CUTOVER_CHANGED"});
  await h.canonical.prepare("UPDATE organization_members SET role='admin'").run();
  await assert.rejects(assertOwnerBetaCanonicalCutover(args),{code:"OWNER_BETA_CANONICAL_OWNER_REQUIRED"});
  const blank=createSqliteD1();t.after(()=>blank.close());
  await assert.rejects(assertOwnerBetaCanonicalCutover({...args,canonicalDb:blank}),{code:"OWNER_BETA_CUTOVER_UNAVAILABLE"});
});
test("activation refuses inactive or non-owner canonical identity",async t=>{
  const h=await harness(t,{active:false});
  await h.canonical.prepare("UPDATE accounts SET status='suspended' WHERE id=?").bind(OWNER).run();
  await assert.rejects(h.activate(),/OWNER_BETA_CANONICAL_OWNER_REQUIRED/);
  await h.canonical.prepare("UPDATE accounts SET status='active' WHERE id=?").bind(OWNER).run();
  await h.canonical.prepare("UPDATE organization_members SET wallet_address=?").bind("0x"+"9".repeat(40)).run();
  await assert.rejects(h.activate(),/OWNER_BETA_CANONICAL_OWNER_REQUIRED/);
});
test("reacceptance changes receipt revision and requires explicit new schedule opt-in",async t=>{
  const h=await harness(t);const enabled=await h.enable();
  await h.db.prepare("UPDATE account_acceptance SET revision=?").bind(crypto.randomUUID()).run();
  assert.equal((await h.scheduler().status()).executionGateCode,"OWNER_BETA_TERMS_CHANGED");
  await assert.rejects(h.scheduler().tick(),{code:"OWNER_BETA_TERMS_CHANGED"});assert.equal(h.state.models,0);
  const again=await h.scheduler().setSchedule({enabled:true,expectedRevision:enabled.revision,mutationId:crypto.randomUUID()});
  assert.notEqual(again.revision,enabled.revision);assert.equal((await h.scheduler().tick()).state,"completed");
});
test("atomic beta opt-in fails when owner permission is revoked after precheck",async t=>{
  const h=await harness(t);const original=h.broker.assertSchedulerAuthority;
  h.broker.assertSchedulerAuthority=async(...args)=>{const result=await original(...args);await h.db.prepare("UPDATE organization_members SET role='admin'").run();return result;};
  await assert.rejects(h.enable(),{code:"OWNER_BETA_SCHEDULE_CHANGED"});
  assert.equal((await h.db.prepare("SELECT count(*) n FROM owner_beta_schedules").first()).n,0);assert.equal(h.state.models,0);
});
test("exhausted canonical daily and lifetime reservations block beta without a second allowance",async t=>{
  for(const count of [10,50]){
    const h=await harness(t);const stamp=new Date(START).toISOString();
    for(let i=0;i<count;i++){
      const at=count===10?stamp:new Date(START-i*86400000).toISOString();
      await h.store.claimRun({tenantId:OWNER,runId:crypto.randomUUID(),scopeId:"old-scope",idempotencyKey:"old-"+i,conversationId:"old-conversation",licenseId:"old-license",reason:"MODEL_TIMEOUT",createdAt:at,updatedAt:at});
    }
    await h.enable();const result=await h.scheduler().tick();
    assert.equal(result.state,"paused");assert.equal(result.errorCode,count===10?"SUPPORT_RUN_DAILY_LIMIT":"SUPPORT_RUN_PILOT_LIMIT");assert.equal(h.state.models,0);
    assert.equal((await h.canonical.prepare("SELECT count(*) n FROM support_runs WHERE tenant_id=?").bind(OWNER).first()).n,count);
    assert.equal((await h.db.prepare("SELECT count(*) n FROM support_runs").first()).n,0);
  }
});
test("malformed stored cursor work is preserved for review with no replacement execution",async t=>{
  const h=await harness(t);await h.enable();h.state.pages=[{coverage:"partial",nextCursor:"cursor-one",candidates:[]}];await h.scheduler().tick();
  await h.db.prepare("UPDATE owner_beta_schedule_slots SET pending_candidates='invalid-json'").run();
  assert.equal((await h.scheduler().tick()).errorCode,"OWNER_BETA_SLOT_METADATA_INVALID");
  assert.equal((await h.db.prepare("SELECT pending_candidates FROM owner_beta_schedule_slots").first()).pending_candidates,"invalid-json");assert.equal(h.state.models,0);
});

test("unchanged production stale tenant snapshot denies fixed owner and continues to the next owner",async t=>{
  const h=await harness(t,{active:false});const stamp=new Date(START).toISOString();
  await h.canonical.prepare("UPDATE automation_preferences SET message_triage_enabled=1 WHERE tenant_id=?").bind(OWNER).run();
  await h.canonical.prepare("INSERT INTO automation_preferences(tenant_id,reward_review_enabled,message_triage_enabled,uptime_threshold_basis_pts,reward_threshold_micros,updated_at) VALUES (?,0,1,9000,'10000',?)").bind(OTHER,stamp).run();
  const durable=createD1RewardReviewStore({db:h.canonical,now:()=>h.state.now});let snapshots=0,models=0;const queued=[];
  const store={...durable,async listEnabledTenants(input){
    const snapshot=await durable.listEnabledTenants(input);
    if(input.kind==='message_triage'&&++snapshots===1){assert.deepEqual(snapshot,[OWNER,OTHER]);await h.canonical.prepare("UPDATE automation_preferences SET message_triage_enabled=0 WHERE tenant_id=?").bind(OWNER).run();await h.activate();}
    return snapshot;
  }};
  const service=createRewardReviewService({store,now:()=>h.state.now,semanticsVerified:false,sendQueue:async message=>queued.push(message),messageScan:{start(){models++;throw new Error('Unexpected old paid execution');}},requireTenantSession:async()=>{throw new Error('Unexpected provider session read');},authorizeAccount:()=>{},readLicenseIdentities:async()=>[],readLicenseDailyHistory:async()=>[]});
  const result=await service.dispatchDueWorkFromCron({scheduledTime:START});assert.equal(result.created,1);assert.equal(queued.length,1);assert.equal(models,0);
  const denied=await h.canonical.prepare("SELECT * FROM automation_runs WHERE tenant_id=?").bind(OWNER).first();assert.equal(denied.state,'failed');assert.equal(denied.error_code,'OWNER_BETA_EXECUTOR_ACTIVE');assert.equal(denied.source_run_id,null);
  assert.equal((await h.canonical.prepare("SELECT count(*) n FROM automation_work_items WHERE tenant_id=?").bind(OWNER).first()).n,0);
  const other=await durable.getWork({workId:queued[0].workId});assert.equal(other.tenantId,OTHER);assert.equal(other.state,'queued');
  assert.equal((await h.canonical.prepare('SELECT count(*) n FROM support_runs').first()).n,0);
});
test('already executing unchanged legacy message work prevents cutover until its real completion',async t=>{
  const h=await harness(t,{active:false});const store=createD1RewardReviewStore({db:h.canonical,now:()=>h.state.now});let finish,started;
  const inModel=new Promise(resolve=>{started=resolve;}),completion=new Promise(resolve=>{finish=resolve;});let models=0;
  const service=createRewardReviewService({store,now:()=>h.state.now,semanticsVerified:false,sendQueue:async()=>{},messageScan:{start(){models++;started();return {result:completion};}},requireTenantSession:async tenantId=>({tenantId,subjectId:SUBJECT}),authorizeAccount:()=>{},readLicenseIdentities:async()=>[],readLicenseDailyHistory:async()=>[]});
  const run=await service.manualRun({tenantId:OWNER,kind:'message_triage',subjectId:SUBJECT});const work=(await store.listWorkForTenant({tenantId:OWNER}))[0];
  const execution=service.processWork(work.workId);await inModel;
  assert.equal((await store.getWork({workId:work.workId})).state,'running');assert.equal(models,1);
  await assert.rejects(h.activate(),/OWNER_BETA_LEGACY_NOT_DRAINED/);assert.equal((await h.canonical.prepare('SELECT count(*) n FROM owner_beta_executor_cutovers').first()).n,0);
  finish({run:{runId:'real-test-source',state:'completed',failureCount:0,errorCode:null},nextCursor:null});await execution;
  assert.equal((await store.getRun({tenantId:OWNER,runId:run.runId})).state,'completed');await h.activate();
  assert.equal((await h.canonical.prepare('SELECT state FROM owner_beta_executor_cutovers').first()).state,'active');assert.equal(models,1);
});

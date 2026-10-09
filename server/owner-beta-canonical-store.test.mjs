import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createOwnerBetaCanonicalStores, OWNER_BETA_ACCOUNT_ID as TENANT } from "./owner-beta-canonical-store.mjs";
import { createSqliteD1 } from "./storage/d1-sqlite-shim.mjs";
import { readMigrationSql } from "./storage/migration-fixtures.mjs";
import { createD1SupportAISettingsStore } from "./storage/d1-support-ai-settings.mjs";
import { createD1KnowledgeStore } from "./storage/d1-luna-knowledge.mjs";
import { createD1SupportBrainStore } from "./storage/d1-support-brain-store.mjs";
import { createD1GuideStore } from "./storage/d1-luna-guides.mjs";
import { createGuideService } from "./luna-guides.mjs";

const KEY = "ab".repeat(32), SUBJECT = "canonical-ccv-owner", WALLET = "0x" + "a".repeat(40);
const TIME = Date.parse("2026-10-09T12:00:00.000Z");
const session = { tenantId: TENANT, subjectId: SUBJECT, walletAddress: WALLET };
const run = (suffix, now = TIME, extra = {}) => ({ tenantId: TENANT, subjectId: SUBJECT, runId: `run-${suffix}`, scopeId: `scope-${suffix}`, idempotencyKey: `key-${suffix}`, conversationId: `conversation-${suffix}`, licenseId: `license-${suffix}`,
  createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(), leaseExpiresAt: new Date(now+300000).toISOString(), reason: "RUN_IN_PROGRESS", availability: "unavailable", deliveryPermission: "prohibited", customerDraft: null, finalReply: null, approvedAt: null, copiedAt: null, verifiedSentAt: null, decision: null, ...extra });
async function harness(t, extra = {}) {
  const db = createSqliteD1(); db.exec(readMigrationSql()); t.after(() => db.close());
  await db.prepare("INSERT INTO accounts(id,unetwork_subject,wallet_address,plan_id,created_at,updated_at) VALUES(?,?,?,'pilot',?,?)").bind(TENANT,SUBJECT,WALLET,new Date(TIME).toISOString(),new Date(TIME).toISOString()).run();
  const org = "org_"+"b".repeat(32);
  await db.prepare("INSERT INTO organizations(id,account_id,name,created_at) VALUES(?,?,?,?)").bind(org,TENANT,"Owner local test",new Date(TIME).toISOString()).run();
  await db.prepare("INSERT INTO organization_members(organization_id,account_id,subject_id,wallet_address,role,created_at) VALUES(?,?,?,?,?,?)").bind(org,TENANT,SUBJECT,WALLET,"owner",new Date(TIME).toISOString()).run();
  const store = createOwnerBetaCanonicalStores({ db, storageKey: KEY, now: () => TIME, ...extra });
  return { db, store, production: createD1SupportBrainStore({ db,storageKey:KEY }) };
}

const SCHEDULE = Object.freeze({cutoverRevision:"11111111-1111-4111-8111-111111111111",sourceSha:"a".repeat(40),manifestSha256:"b".repeat(64)});
async function cutover(db, value = SCHEDULE, state = "active") {
  // Adapter-only fixture before the separately owned migration lands. Once it
  // lands readMigrationSql uses its real table/triggers; this remains a no-op.
  db.exec(`CREATE TABLE IF NOT EXISTS owner_beta_executor_cutovers (
    account_id TEXT PRIMARY KEY REFERENCES accounts(id),revision TEXT NOT NULL CHECK(length(revision)=36),
    state TEXT NOT NULL CHECK(state IN ('active','stopped')),
    source_sha TEXT NOT NULL CHECK(length(source_sha)=40 AND source_sha NOT GLOB '*[^0-9a-f]*'),
    manifest_sha256 TEXT NOT NULL CHECK(length(manifest_sha256)=64 AND manifest_sha256 NOT GLOB '*[^0-9a-f]*'),
    approval_reference TEXT NOT NULL CHECK(length(approval_reference) BETWEEN 1 AND 200),approved_at TEXT NOT NULL,updated_at TEXT NOT NULL,
    CHECK(account_id='${TENANT}')) STRICT`);
  await db.prepare("INSERT INTO automation_preferences(tenant_id,updated_at) VALUES(?,?) ON CONFLICT(tenant_id) DO NOTHING").bind(TENANT,new Date(TIME).toISOString()).run();
  if (value) await db.prepare("INSERT INTO owner_beta_executor_cutovers(account_id,revision,state,source_sha,manifest_sha256,approval_reference,approved_at,updated_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(account_id) DO UPDATE SET revision=excluded.revision,state=excluded.state,source_sha=excluded.source_sha,manifest_sha256=excluded.manifest_sha256,updated_at=excluded.updated_at")
    .bind(TENANT,value.cutoverRevision,state,value.sourceSha,value.manifestSha256,"local-test-approval",new Date(TIME).toISOString(),new Date(TIME).toISOString()).run();
}
const scheduled = (db,extra={}) => createOwnerBetaCanonicalStores({db,storageKey:KEY,now:()=>TIME,schedulerAuthority:SCHEDULE,...extra});
const draft = candidate => ({...candidate,reason:null,availability:"generated",deliveryPermission:"copy_only",customerDraft:"Local private scheduled reply.",dataView:{reviewed:true},provenance:{source:"local-test"}});

test("scheduled claim requires exact active cutover and validates authority without affecting manual drafting", async t => {
  const {db,store}=await harness(t);await cutover(db,null);
  for (const invalid of [null,{}, {...SCHEDULE,extra:true},{...SCHEDULE,sourceSha:"A".repeat(40)},{...SCHEDULE,cutoverRevision:"bad"},{...SCHEDULE,manifestSha256:"bad"}])
    assert.throws(()=>scheduled(db,{schedulerAuthority:invalid}),e=>e.code==="OWNER_BETA_CUTOVER_INVALID");
  const scheduler=scheduled(db);
  await assert.rejects(scheduler.runStore.claimRun(run("absent")),e=>e.code==="OWNER_BETA_CUTOVER_REVOKED");
  for (const mismatch of [{...SCHEDULE,cutoverRevision:randomUUID()},{...SCHEDULE,sourceSha:"c".repeat(40)},{...SCHEDULE,manifestSha256:"d".repeat(64)}]) {
    await cutover(db,mismatch);await assert.rejects(scheduler.runStore.claimRun(run("mismatch")),e=>e.code==="OWNER_BETA_CUTOVER_REVOKED");
  }
  await cutover(db,SCHEDULE,"stopped");await assert.rejects(scheduler.runStore.claimRun(run("stopped")),e=>e.code==="OWNER_BETA_CUTOVER_REVOKED");
  assert.equal((await store.counts()).total,0);
  const manual=await store.runStore.claimRun(run("manual",TIME,{ownerBetaSchedulerAuthority:SCHEDULE}));
  assert.equal(manual.ownerBetaSchedulerAuthority,undefined);
  assert.equal((await store.runStore.completeRun(draft(manual))).deliveryPermission,"copy_only");
});

test("stop or release revision change during proof guard atomically fences scheduled INSERT", async t => {
  const {db,store}=await harness(t);await cutover(db);
  for (const [suffix,change] of [["stop",()=>cutover(db,SCHEDULE,"stopped")],["revision",()=>cutover(db,{...SCHEDULE,cutoverRevision:randomUUID()})]]) {
    await cutover(db);
    const scheduler=scheduled(db,{guard:async ({operation})=>{assert.equal(operation,"claim");await change();}});
    await assert.rejects(scheduler.runStore.claimRun(run(`race-${suffix}`)),e=>e.code==="OWNER_BETA_CUTOVER_REVOKED");
    assert.equal((await store.counts()).total,0);
  }
});

test("scheduled idempotency shares native ledger and manual factories cannot mutate scheduled runs", async t => {
  const {db,store,production}=await harness(t);await cutover(db);
  const scheduler=scheduled(db),candidate=run("scheduled-replay"),claimed=await scheduler.runStore.claimRun(candidate);
  assert.deepEqual(claimed.ownerBetaSchedulerAuthority,SCHEDULE);
  assert.equal((await scheduled(db).runStore.claimRun({...candidate,runId:"fresh-scheduled-id"})).runId,candidate.runId);
  await assert.rejects(store.runStore.claimRun({...candidate,runId:"manual-replay"}),e=>e.code==="OWNER_BETA_CUTOVER_BINDING_INVALID");
  await assert.rejects(store.runStore.completeRun(draft(claimed)),e=>e.code==="OWNER_BETA_CUTOVER_BINDING_INVALID");
  assert.equal((await production.getRun(TENANT,candidate.runId)).pilotBudget.settlement,"reserved_no_refund");
  for(let i=0;i<9;i++)await production.claimRun(run(`scheduled-daily-${i}`));
  await assert.rejects(scheduler.runStore.claimRun(run("scheduled-daily-over")),e=>e.code==="SUPPORT_RUN_DAILY_LIMIT");
  assert.deepEqual(await store.counts(),{total:10,daily:10});
});

test("stop during completion discards scheduled result durably and never refunds or resurrects reservation", async t => {
  const {db,store}=await harness(t);await cutover(db);
  const candidate=run("completion-stop");await scheduled(db).runStore.claimRun(candidate);
  const scheduler=scheduled(db,{guard:async ({operation})=>{assert.equal(operation,"complete");await cutover(db,SCHEDULE,"stopped");}});
  const stopped=await scheduler.runStore.completeRun(draft(candidate));
  assert.equal(stopped.reason,"OWNER_BETA_CUTOVER_REVOKED");assert.equal(stopped.availability,"unavailable");assert.equal(stopped.deliveryPermission,"prohibited");
  for(const key of ["customerDraft","dataView","provenance","finalReply","approvedAt","copiedAt","verifiedSentAt"])assert.equal(stopped[key],null);
  assert.equal((await store.runStore.getRun(TENANT,candidate.runId)).reason,"OWNER_BETA_CUTOVER_REVOKED");
  await assert.rejects(scheduled(db).runStore.claimRun({...candidate,runId:"stopped-replay"}),e=>e.code==="OWNER_BETA_CUTOVER_REVOKED");
  await cutover(db);
  assert.equal((await scheduled(db).runStore.completeRun(draft(candidate))).reason,"OWNER_BETA_CUTOVER_REVOKED");
  await assert.rejects(scheduled(db).runStore.saveRun({...await scheduled(db).runStore.getRun(TENANT,candidate.runId),decision:"approved_unchanged",finalReply:"Must not revive."}),e=>e.code==="OWNER_BETA_CUTOVER_REVOKED");
  assert.deepEqual(await store.counts(),{total:1,daily:1});
});

test("revoking an already approved scheduled draft clears approval on read, including manual readers", async t => {
  const {db,store,production}=await harness(t);await cutover(db);
  const unrelated=run("unrelated-production",TIME,{ownerBetaSchedulerAuthority:SCHEDULE});await production.claimRun(unrelated);
  const scheduler=scheduled(db),candidate=run("approved-stop");await scheduler.runStore.claimRun(candidate);
  const completed=await scheduler.runStore.completeRun(draft(candidate));
  await scheduler.runStore.saveRun({...completed,decision:"approved_unchanged",finalReply:completed.customerDraft,approvedAt:new Date(TIME).toISOString(),copiedAt:new Date(TIME).toISOString()});
  await cutover(db,{...SCHEDULE,sourceSha:"c".repeat(40)});
  const stopped=await store.runStore.getRun(TENANT,candidate.runId);
  assert.equal(stopped.reason,"OWNER_BETA_CUTOVER_REVOKED");assert.equal(stopped.deliveryPermission,"prohibited");
  for(const key of ["customerDraft","decision","finalReply","approvedAt","copiedAt","dataView","provenance"])assert.equal(stopped[key],null);
  assert.equal((await scheduler.runStore.findRunByIdempotency(TENANT,candidate.scopeId,candidate.idempotencyKey)).reason,"OWNER_BETA_CUTOVER_REVOKED");
  assert.equal((await store.runStore.getRun(TENANT,unrelated.runId)).reason,"RUN_IN_PROGRESS");
  assert.equal((await store.counts()).total,2);
});

test("feedback cutover race fails before SQL and after SQL acknowledgement without returning stale approval", async t => {
  const {db,store}=await harness(t);await cutover(db);
  for(const phase of ["guard","ack"]) {
    await cutover(db);const candidate=run(`feedback-${phase}`),scheduler=scheduled(db);
    await scheduler.runStore.claimRun(candidate);const ready=await scheduler.runStore.completeRun(draft(candidate));
    let changed=false;
    const observed={prepare:sql=>{
      const statement=db.prepare(sql);
      return {first:()=>statement.first(),bind:(...values)=>{
        const bound=statement.bind(...values);return {...bound,run:async()=>{const result=await bound.run();if(!changed&&sql.startsWith("UPDATE support_runs")){changed=true;await cutover(db,SCHEDULE,"stopped");}return result;}};
      }};
    }};
    const writer=phase==="guard"?scheduled(db,{guard:async()=>cutover(db,SCHEDULE,"stopped")}):scheduled(observed);
    await assert.rejects(writer.runStore.saveRun({...ready,decision:"approved_unchanged",finalReply:ready.customerDraft,approvedAt:new Date(TIME).toISOString()}),e=>e.code==="OWNER_BETA_CUTOVER_REVOKED");
    const stopped=await store.runStore.getRun(TENANT,candidate.runId);
    assert.equal(stopped.deliveryPermission,"prohibited");assert.equal(stopped.finalReply,null);assert.equal(stopped.approvedAt,null);
  }
  assert.equal((await store.counts()).total,2);
});

test("existing encrypted credential and private knowledge decode with their original AAD and revision fences", async t => {
  const { db,store } = await harness(t);
  const originalSettings = createD1SupportAISettingsStore({db,storageKey:KEY});
  const settings = { revision: randomUUID(), updatedAt: new Date(TIME).toISOString(), enabled: true, apiKey: "sk-local-fake-never-dispatched", termsVersion: "existing-approved-version" };
  await originalSettings.save(TENANT,SUBJECT,null,settings);
  assert.deepEqual(await store.settingsStore.load(TENANT,SUBJECT,settings.revision),settings);
  assert.equal(await store.settingsStore.reservedRuns(TENANT),0);
  await assert.rejects(store.settingsStore.load(TENANT,SUBJECT,randomUUID()),e=>e.code==="LUNA_SETTINGS_CHANGED");
  const knowledge = { revision:randomUUID(),draft:null,active:{ id:randomUUID(),text:"Owner-only existing reviewed private guidance." }, history:[],jobs:[],operations:[],usedImports:0 };
  await createD1KnowledgeStore({db,storageKey:KEY}).save(TENANT,null,knowledge);
  assert.deepEqual(await store.knowledgeStore.load(TENANT,knowledge.revision),knowledge);
  await assert.rejects(store.knowledgeStore.load(TENANT,randomUUID()),e=>e.code==="KNOWLEDGE_CHANGED");
  assert.equal(store.settingsStore.save,undefined); assert.equal(store.knowledgeStore.save,undefined); assert.equal(store.runStore.hydrate,undefined);
  const wrong = createOwnerBetaCanonicalStores({db,storageKey:"cd".repeat(32),now:()=>TIME});
  await assert.rejects(wrong.settingsStore.load(TENANT,SUBJECT),/STORAGE_DECRYPT_FAILED/);
  await assert.rejects(wrong.knowledgeStore.load(TENANT),/STORAGE_DECRYPT_FAILED/);
});

test("foreign account/subject/wallet and revoked canonical ownership fail before credential or run access", async t => {
  const { db,store } = await harness(t);
  assert.deepEqual(await store.assertOwner(session),session);
  for (const candidate of [{...session,tenantId:"acct_"+"f".repeat(32)},{...session,subjectId:"foreign"},{...session,walletAddress:"0x"+"b".repeat(40)}]) await assert.rejects(store.assertOwner(candidate),e=>e.status===403);
  await assert.rejects(store.settingsStore.load(TENANT,"foreign"),e=>e.status===403);
  await assert.rejects(store.knowledgeStore.load("foreign"),e=>e.status===403);
  await assert.rejects(store.runStore.getRun("foreign","run-one"),e=>e.status===403);
  await db.prepare("UPDATE organization_members SET role='admin' WHERE account_id=?").bind(TENANT).run();
  for (const operation of [()=>store.resolveOwner(),()=>store.settingsStore.load(TENANT,SUBJECT),()=>store.knowledgeStore.load(TENANT),()=>store.runStore.claimRun(run("denied"))]) await assert.rejects(operation,e=>e.status===403);
  assert.equal((await db.prepare("SELECT count(*) AS n FROM support_runs").first()).n,0);
});

test("native beta reservation is production-readable, idempotent across isolates and permanently copy-only", async t => {
  const {db,store,production}=await harness(t);
  const candidate=run("one");
  const claimed=await store.runStore.claimRun(candidate);
  assert.equal(claimed.pilotBudget.maxRuns,50); assert.equal(claimed.pilotBudget.reservationMicroUsd,100000); assert.equal(claimed.pilotBudget.settlement,"reserved_no_refund");
  const second=createOwnerBetaCanonicalStores({db,storageKey:KEY,now:()=>TIME});
  assert.equal((await second.runStore.claimRun({...candidate,runId:"duplicate-run"})).runId,claimed.runId);
  const complete=await second.runStore.completeRun({...candidate,reason:null,availability:"generated",deliveryPermission:"manual_send",customerDraft:"Private native reply.",pilotBudget:{maxRuns:500}});
  assert.equal(complete.deliveryPermission,"copy_only"); assert.equal(complete.verifiedSentAt,null);
  assert.equal(complete.pilotBudget.maxRuns,50);assert.equal(complete.pilotBudget.reservationMicroUsd,100000);
  const productionRead=await production.getRun(TENANT,candidate.runId);
  assert.equal(productionRead.customerDraft,"Private native reply."); assert.equal(productionRead.deliveryPermission,"copy_only");
  await production.hydrate(); // New envelope must not poison old production hydration.
  assert.equal((await store.counts()).total,1);
  assert.doesNotMatch(JSON.stringify(await db.prepare("SELECT payload FROM support_runs").all()),/Private native reply|sk-local/);
});

test("production and beta contend atomically for the same last lifetime reservation", async t => {
  const {db,store,production}=await harness(t);
  for(let i=0;i<49;i++)await production.claimRun(run(`history-${i}`,TIME-(Math.floor(i/10)+1)*86400000));
  const result=await Promise.allSettled([production.claimRun(run("production-last")),store.runStore.claimRun(run("beta-last"))]);
  assert.equal(result.filter(item=>item.status==="fulfilled").length,1);
  assert.equal((await store.counts()).total,50);
  assert.equal(await store.settingsStore.reservedRuns(TENANT),50);
  await assert.rejects(store.runStore.claimRun(run("no-refill")),e=>e.code==="SUPPORT_RUN_PILOT_LIMIT"&&e.status===429);
  assert.equal((await db.prepare("SELECT count(*) AS n FROM support_runs").first()).n,50);
});

test("single UTC daily cap counts production attempts, never refunds failure, and day change does not reset lifetime", async t => {
  const {db,store,production}=await harness(t);
  for(let i=0;i<10;i++)await production.claimRun(run(`daily-${i}`));
  await assert.rejects(store.runStore.claimRun(run("daily-over")),e=>e.code==="SUPPORT_RUN_DAILY_LIMIT");
  const next=createOwnerBetaCanonicalStores({db,storageKey:KEY,now:()=>TIME+86400000});
  const future=run("next-day",TIME+86400000);
  await next.runStore.claimRun(future);
  await next.runStore.completeRun({...future,reason:"SUPPORT_RUN_INTERRUPTED",deliveryPermission:"prohibited"});
  assert.deepEqual(await next.counts(),{total:11,daily:1});
  await assert.rejects(next.runStore.claimRun(run("old-date-bypass")),e=>e.code==="SUPPORT_RUN_BINDING_INVALID");
  await assert.rejects(next.runStore.claimRun(run("oversized",TIME+86400000),{maxDailyRuns:11}),e=>e.status===400);
});

test("concurrent terminal results have one winner and cannot resurrect a failed reservation", async t => {
  const {db,store}=await harness(t),candidate=run("terminal"); await store.runStore.claimRun(candidate);
  const other=createOwnerBetaCanonicalStores({db,storageKey:KEY,now:()=>TIME});
  const outcomes=await Promise.all([store.runStore.completeRun({...candidate,reason:"SUPPORT_RUN_INTERRUPTED"}),other.runStore.completeRun({...candidate,reason:null,availability:"generated",customerDraft:"Late native draft.",deliveryPermission:"copy_only"})]);
  assert.equal(outcomes[0].reason,outcomes[1].reason); assert.equal(outcomes[0].customerDraft,outcomes[1].customerDraft);
  assert.equal((await store.counts()).total,1);
});

test("feedback uses ciphertext CAS, rejects arbitrary changes, and never permits send promotion", async t => {
  const {db,store}=await harness(t),candidate=run("feedback"); await store.runStore.claimRun(candidate);
  await store.runStore.completeRun({...candidate,reason:null,availability:"generated",customerDraft:"Review me.",deliveryPermission:"copy_only"});
  const other=createOwnerBetaCanonicalStores({db,storageKey:KEY,now:()=>TIME});
  const [left,right]=await Promise.all([store.runStore.getRun(TENANT,candidate.runId),other.runStore.getRun(TENANT,candidate.runId)]);
  const saved=await store.runStore.saveRun({...left,decision:"approved_unchanged",finalReply:"Review me.",approvedAt:new Date(TIME).toISOString()});
  assert.equal(saved.deliveryPermission,"copy_only");
  await assert.rejects(other.runStore.saveRun({...right,decision:"rejected"}),e=>e.code==="SUPPORT_RUN_CHANGED");
  for(const patch of [{deliveryPermission:"manual_send"},{verifiedSentAt:new Date(TIME).toISOString()},{licenseId:"foreign"},{pilotBudget:{maxRuns:500}}]) await assert.rejects(store.runStore.saveRun({...saved,...patch}),e=>e.status===409);
});

test("beta adapter cannot rewrite production-origin existing runs", async t => {
  const {store,production}=await harness(t),original=run("original-prod"); await production.claimRun(original);
  await assert.rejects(store.runStore.completeRun({...original,reason:null}),e=>e.code==="OWNER_BETA_RUN_REQUIRED");
  const pending=await store.runStore.getRun(TENANT,original.runId);
  await assert.rejects(store.runStore.saveRun({...pending,decision:"rejected"}),e=>e.code==="OWNER_BETA_RUN_REQUIRED");
  assert.equal((await production.getRun(TENANT,original.runId)).reason,"RUN_IN_PROGRESS");
});

test("fresh proof guard blocks claim/completion after revocation without deleting reservations", async t => {
  let revoked=true; const events=[];
  const {db,store}=await harness(t,{guard:async event=>{events.push(event.operation);if(revoked)throw Object.assign(new Error("BETA_PROOF_REVOKED"),{code:"BETA_PROOF_REVOKED",status:401});}});
  const candidate=run("guard"); await assert.rejects(store.runStore.claimRun(candidate),e=>e.code==="BETA_PROOF_REVOKED");
  assert.equal((await db.prepare("SELECT count(*) AS n FROM support_runs").first()).n,0);
  revoked=false;await store.runStore.claimRun(candidate);revoked=true;
  await assert.rejects(store.runStore.completeRun({...candidate,reason:null}),e=>e.code==="BETA_PROOF_REVOKED");
  assert.equal((await store.counts()).total,1); assert.deepEqual(events,["claim","claim","complete"]);
});

test("every canonical SQL query contains a literal fixed-owner predicate; no hydration or credential write/egress", async t => {
  const {db}=await harness(t),queries=[];
  const observed={prepare:sql=>{queries.push(sql);return db.prepare(sql);}};
  const store=createOwnerBetaCanonicalStores({db:observed,storageKey:KEY,now:()=>TIME});
  await store.resolveOwner();await store.settingsStore.load(TENANT,SUBJECT);await store.knowledgeStore.load(TENANT);await store.counts();
  const candidate=run("sql");await store.runStore.claimRun(candidate);await store.runStore.completeRun({...candidate,reason:null});
  assert.ok(queries.every(sql=>sql.includes(TENANT)&&sql.includes("m.role='owner'")&&sql.includes("a.status='active'")));
  const source=readFileSync(new URL("./owner-beta-canonical-store.mjs",import.meta.url),"utf8");
  assert.doesNotMatch(source,/\bfetch\s*\(|console\.|INSERT INTO support_ai_settings|UPDATE support_ai_settings|INSERT INTO luna_knowledge|UPDATE luna_knowledge|DELETE FROM|hydrate\(/);
});

test("lost claim/completion acknowledgements retain canonical reservations and replay without a second write", async t => {
  const {db,store}=await harness(t);
  let lose="INSERT INTO support_runs";
  const uncertainDB={prepare:sql=>{
    const statement=db.prepare(sql);
    return {bind:(...values)=>{
      const bound=statement.bind(...values);
      return {...bound,run:async()=>{const result=await bound.run();if(lose&&sql.startsWith(lose)){lose=null;throw Object.assign(new Error("Storage acknowledgement unavailable"),{code:"STORAGE_ACK_UNCERTAIN"});}return result;}};
    },first:()=>statement.first()};
  }};
  const uncertain=createOwnerBetaCanonicalStores({db:uncertainDB,storageKey:KEY,now:()=>TIME});
  const candidate=run("unknown-ack");
  await assert.rejects(uncertain.runStore.claimRun(candidate),e=>e.code==="STORAGE_ACK_UNCERTAIN");
  assert.equal((await store.counts()).total,1);
  assert.equal((await store.runStore.claimRun({...candidate,runId:"fresh-replay-nonce"})).runId,candidate.runId);
  lose="UPDATE support_runs";
  await assert.rejects(uncertain.runStore.completeRun({...candidate,reason:"SUPPORT_RUN_INTERRUPTED"}),e=>e.code==="STORAGE_ACK_UNCERTAIN");
  assert.equal((await store.runStore.completeRun({...candidate,reason:null,customerDraft:"Must not resurrect."})).reason,"SUPPORT_RUN_INTERRUPTED");
  assert.equal((await store.counts()).total,1);
});

test("read-only canonical guides preserve original encrypted reviewed page/section policies without generic store capability", async t => {
  const {db,store}=await harness(t);
  const original=createD1GuideStore({db,storageKey:KEY});
  const assertOwner=value=>assert.deepEqual(value,session);
  const guides=createGuideService({store:original,assertOwner,knowledgeSnapshot:async()=>({snapshotId:"reviewed-base"}),textOnly:true,now:()=>TIME});
  let job=await guides.upload(session,{name:"canonical-owner-guide.txt",mime:"text/plain",file:Buffer.from("Owner reviewed connection guide: restart the application and check the connection.").toString("base64"),idempotencyKey:"canonical-guide-upload"});
  job=await guides.step(session,job.id);
  for(let page=1;page<=job.pageCount;page++)job=await guides.action(session,{action:"review",jobId:job.id,revision:job.revision,page,idempotencyKey:`canonical-review-page-${page}`});
  const ref=await guides.manifest(session,{jobId:job.id,jobRevision:job.revision,reviewed:true,reviewedIssues:[...new Set(job.pageRefs.flatMap(page=>page.issues))]});
  const readOnly=createGuideService({store:store.guideStore,assertOwner,knowledgeSnapshot:async()=>({snapshotId:"reviewed-base"}),textOnly:true,now:()=>TIME});
  assert.deepEqual(await readOnly.policies(session,[ref]),await guides.policies(session,[ref]));
  assert.deepEqual(await store.guideStore.load(TENANT,job.id),job);
  assert.deepEqual(await store.guideStore.page(TENANT,job.pageRefs[0].revision),await original.page(TENANT,job.pageRefs[0].revision));
  for(const name of ["list","save","create","file","putFile","claim","dispatch","budget","purgeExpired"])assert.equal(store.guideStore[name],undefined);
  await assert.rejects(store.guideStore.sections("foreign",job.pageRefs),e=>e.status===403);
  await assert.rejects(store.guideStore.sections(TENANT,[{revision:job.pageRefs[0].revision,sectionCount:9999}]),e=>e.status===400);
  const missing=[{...job.pageRefs[0],sectionCount:job.pageRefs[0].sectionCount+1}];
  await assert.rejects(store.guideStore.sections(TENANT,missing),e=>e.code==="GUIDE_SECTION_MISSING");
  await db.prepare("UPDATE accounts SET status='suspended' WHERE id=?").bind(TENANT).run();
  await assert.rejects(store.guideStore.load(TENANT,job.id),e=>e.status===403);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { betaOCRHarness } from './owner-beta-ocr-fixture.mjs';
import { createOwnerBetaOCRApi } from './owner-beta-ocr-api.mjs';
import { createBetaOCRReceiptStore, createCanonicalBetaOCRLedger, betaOCRFence, OWNER_BETA_OCR_ACCOUNT as BETA, OWNER_CANONICAL_OCR_ACCOUNT as CANON } from './owner-beta-ocr-store.mjs';
import { createD1KnowledgeStore } from './storage/d1-luna-knowledge.mjs';
import { createOwnerBetaSessionProof } from './owner-beta-session-proof.mjs';
const denied = fn => assert.rejects(fn,e=>typeof e.code==='string');
test('in-place Google image/PDF uses one canonical ledger, beta-only audit and replay denied after restart',async t=>{
  const h=await betaOCRHarness(t),p=await h.prepare();
  const result=await h.api().extract(h.credentials,p.body);
  assert.equal(result.text,'Synthetic image text');assert.equal(result.uncertain,true);assert.equal(result.betaOCRProof,p.r.id);
  assert.equal((await h.canonical.prepare('SELECT sum(units) AS n FROM luna_ocr_reservations').first()).n,1);
  assert.equal((await h.beta.prepare('SELECT count(*) AS n FROM luna_ocr_reservations').first()).n,0);
  assert.equal((await h.beta.prepare('SELECT phase FROM owner_beta_ocr_receipts').first()).phase,'dispatched');
  await denied(h.api().extract(h.credentials,p.body));assert.equal(h.calls.length,1);
  const pdf=await h.prepare({mime:'application/pdf',units:2,kind:'guide'});
  assert.equal((await h.api().extract(h.credentials,pdf.body)).pages.length,2);
  assert.equal((await h.canonical.prepare('SELECT sum(units) AS n FROM luna_ocr_reservations').first()).n,3);
  const canonicalRows=JSON.stringify((await h.canonical.prepare('SELECT * FROM luna_ocr_reservations').all()).results);
  assert.doesNotMatch(canonicalRows,/Synthetic image text|Synthetic visual|synthetic-transient|synthetic-oauth|PRIVATE KEY/);
});
test('exact input/config/receipt scope and bounded units are required before any paid request',async t=>{
  const h=await betaOCRHarness(t),p=await h.prepare();
  for(const patch of [{image:'Zm9yZWlnbg=='},{mime:'image/jpeg'},{pageCount:2},{pageCount:6},{receiptId:randomUUID()},
    {consent:{...p.body.consent,ocrConfigurationId:'foreign'}},{tenantId:CANON},{project:'foreign'}]) await denied(h.api().extract(h.credentials,{...p.body,...patch}));
  for(const patch of [{OWNER_BETA_OCR_ENABLED:'0'},{GOOGLE_VISION_PROJECT_ID:'other-project'},{GOOGLE_VISION_GLOBAL_MAX_UNITS:'101'},{BETA_PROOF_DB:h.canonical}])
    assert.throws(()=>createOwnerBetaOCRApi({env:{...h.env,...patch}}));
  assert.equal(h.calls.length,0);assert.equal((await h.canonical.prepare('SELECT count(*) AS n FROM luna_ocr_reservations').first()).n,0);
});
test('withdrawal, job revision, pause, audit and session changes at final beta fence prevent Vision but consume canonical claim',async t=>{
  for(const mutation of ["UPDATE account_acceptance SET google_decision='revoked'", "UPDATE luna_knowledge SET revision='changed'",
    'UPDATE owner_beta_testing SET enabled=0', "UPDATE sessions SET updated_at='2026-10-09T00:00:00.000Z'", 'DELETE FROM account_acceptance_events']) {
    const h=await betaOCRHarness(t),p=await h.prepare(),real=h.beta.prepare;
    h.env.BETA_PROOF_DB={prepare(sql){const st=real(sql);return {bind(...v){const bound=st.bind(...v);return {...bound,run:async()=>{
      if(sql.startsWith("UPDATE owner_beta_ocr_receipts SET phase='dispatched'"))h.beta.exec(mutation);
      return bound.run();
    }};}};}};
    await denied(h.api().extract(h.credentials,p.body));assert.equal(h.calls.length,0,mutation);
    assert.equal((await h.canonical.prepare('SELECT sum(units) AS n FROM luna_ocr_reservations').first()).n,1,mutation);
    assert.equal((await h.canonical.prepare('SELECT phase FROM luna_ocr_reservations').first()).phase,'dispatched');
    await denied(h.api().extract(h.credentials,p.body));assert.equal(h.calls.length,0);
  }
});
test('unknown Vision outcome never refunds or automatically retries; pre-token withdrawal stops before dispatch',async t=>{
  const h=await betaOCRHarness(t),p=await h.prepare();h.onVision=()=>{throw Error('synthetic-private-transport-error');};
  await denied(h.api().extract(h.credentials,p.body));await denied(h.api().extract(h.credentials,p.body));
  assert.equal(h.calls.length,1);assert.equal((await h.canonical.prepare('SELECT sum(reserved_micros) AS n FROM luna_ocr_reservations').first()).n,1500);
  const fresh=await betaOCRHarness(t),q=await fresh.prepare();fresh.onToken=()=>fresh.beta.exec("UPDATE account_acceptance SET google_decision='revoked'");
  await denied(fresh.api().extract(fresh.credentials,q.body));assert.equal(fresh.calls.length,0);
});
test('competing claims share final global and tenant slot with production reservations',async t=>{
  const h=await betaOCRHarness(t);
  for(let i=0;i<99;i++)await h.canonical.prepare("INSERT INTO luna_ocr_reservations(project_id,tenant_id,attempt_id,input_digest,units,reserved_micros,phase,created_at) VALUES(?,?,?,'historical',1,1500,'completed',?)")
    .bind(h.env.GOOGLE_VISION_PROJECT_ID,CANON,'production-'+i,h.at).run();
  // Guide jobs have independent revisions, so both receipts remain eligible.
  const a=await h.prepare({kind:'guide'}),b=await h.prepare({kind:'guide'});
  const results=await Promise.allSettled([h.api().extract(h.credentials,a.body),h.api().extract(h.credentials,b.body)]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(h.calls.length,1);
  assert.equal((await h.canonical.prepare('SELECT sum(units) AS n,sum(reserved_micros) AS micros FROM luna_ocr_reservations').first()).n,100);
  await denied(h.api().extract(h.credentials,results[0].status==='rejected'?a.body:b.body));
});
test('result save checks revocation/session/testing inside the beta write, leaving OCR private text unpersisted',async t=>{
  for(const mutation of ["UPDATE account_acceptance SET google_decision='revoked'", "UPDATE sessions SET updated_at='changed'", 'UPDATE owner_beta_testing SET enabled=0']) {
    const h=await betaOCRHarness(t),p=await h.prepare();await h.api().extract(h.credentials,p.body);
    const store=createD1KnowledgeStore({db:{prepare(sql){const st=h.beta.prepare(sql);return {bind(...v){const bound=st.bind(...v);return {...bound,run:async()=>{
      if(sql.startsWith('UPDATE luna_knowledge SET revision'))h.beta.exec(mutation);return bound.run();
    }};}};}},storageKey:'ab'.repeat(32)});
    await denied(store.save(BETA,p.r.job_revision,{revision:randomUUID(),jobs:[],draft:{text:'Never persist private result'}},{ocrGuard:p.r.id}));
    assert.equal((await h.beta.prepare('SELECT revision FROM luna_knowledge').first()).revision,p.r.job_revision);
  }
});
test('receipt and canonical helper reject cross-tenant writes and a forged reusable native proof',async t=>{
  const h=await betaOCRHarness(t),p=await h.prepare();
  await denied(createBetaOCRReceiptStore({db:h.beta,now:()=>h.instant}).prepare({...p.r,id:randomUUID(),beta_account_id:CANON}));
  assert.throws(()=>betaOCRFence(CANON,p.r.id,p.r.job_revision));
  await denied(createCanonicalBetaOCRLedger({db:h.canonical,current:async()=>{}}).dispatch(h.env.GOOGLE_VISION_PROJECT_ID,BETA,'owner-beta-ocr:any',{},{}));
});
test('OCR purpose requires current Google acceptance; native proof cannot escalate, profile preserves declined metadata',async t=>{
  const h=await betaOCRHarness(t),owner={tenantId:CANON,subjectId:h.subject,walletAddress:h.wallet};
  const proofs=createOwnerBetaSessionProof({db:h.beta,now:()=>h.instant,requestUser:async()=>({id:h.subject,identities:[{id:'web3:ethereum:'+h.wallet,user_id:h.subject,provider:'web3',identity_data:{sub:'web3:ethereum:'+h.wallet}}]})});
  const native=await proofs.authorize(h.credentials,owner);
  await assert.rejects(proofs.assertCurrentOCR(native,owner),e=>e.code==='OWNER_BETA_PROOF_PURPOSE_INVALID');
  h.beta.exec("UPDATE account_acceptance SET google_decision='declined'; UPDATE account_acceptance_events SET google_decision='declined'");
  assert.ok(await proofs.authorize(h.credentials,owner));
  await assert.rejects(proofs.authorizeOCR(h.credentials,owner),e=>e.code==='ACCOUNT_GOOGLE_ACCEPTANCE_REQUIRED');
  const profile=await h.api().profile(h.credentials);assert.equal(profile.googleAccepted,false);assert.equal(profile.approved,true);
});
test('cancellation after authorization is in flight, discards returned text and keeps conservative shared reservation',async t=>{
  const h=await betaOCRHarness(t),p=await h.prepare();h.onVision=()=>h.beta.exec("UPDATE luna_knowledge SET revision='cancelled-new-revision'");
  await denied(h.api().extract(h.credentials,p.body));assert.equal(h.calls.length,1);
  assert.equal((await h.canonical.prepare('SELECT phase,units FROM luna_ocr_reservations').first()).phase,'dispatched');
  assert.equal((await h.beta.prepare('SELECT revision FROM luna_knowledge').first()).revision,'cancelled-new-revision');
});
test('canonical CAS itself pins authenticated owner across a coherent account membership transfer',async t=>{
  const h=await betaOCRHarness(t),p=await h.prepare(),real=h.canonical.prepare;
  h.env.DB={prepare(sql){const st=real(sql);return {bind(...v){const bound=st.bind(...v);return {...bound,run:async()=>{
    if(sql.startsWith("UPDATE luna_ocr_reservations SET phase='dispatched'"))h.canonical.exec("UPDATE accounts SET unetwork_subject='new-owner',wallet_address='0x"+'34'.repeat(20)+"'; UPDATE organization_members SET subject_id='new-owner',wallet_address='0x"+'34'.repeat(20)+"'");
    return bound.run();
  }};}};}};
  await denied(h.api().extract(h.credentials,p.body));assert.equal(h.calls.length,0);
  assert.equal((await h.canonical.prepare('SELECT phase FROM luna_ocr_reservations').first()).phase,'reserved');
});

 test('actual canonical 0001–0024 schema forbids hidden consent migrations and supports private OCR without schema writes',async t=>{
  const h=await betaOCRHarness(t);
  const schema=async()=> (await h.canonical.prepare("SELECT type,name,sql FROM sqlite_master ORDER BY type,name").all()).results;
  const before=await schema();
  const columns=(await h.canonical.prepare('PRAGMA table_info(luna_ocr_reservations)').all()).results.map(r=>r.name);
  assert.deepEqual(columns,['project_id','tenant_id','attempt_id','input_digest','units','reserved_micros','phase','completed_units','created_at']);
  assert.equal(before.some(r=>/account_acceptance|owner_beta_testing|owner_beta_ocr_receipts|schedules/.test(r.name)),false);
  assert.equal((await h.beta.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name IN ('account_acceptance','account_acceptance_events','owner_beta_testing','owner_beta_ocr_receipts')").first()).n,4);
  const prepare=h.canonical.prepare;
  h.canonical.prepare=sql=>{
    assert.doesNotMatch(sql,/dispatch_acceptance_json|account_acceptance|owner_beta_testing|owner_beta_ocr_receipts|(?:CREATE|ALTER|DROP)\s/i);
    return prepare(sql);
  };
  const p=await h.prepare();
  assert.equal((await h.api().extract(h.credentials,p.body)).text,'Synthetic image text');
  assert.equal((await h.canonical.prepare('SELECT phase,completed_units FROM luna_ocr_reservations').first()).phase,'completed');
  assert.deepEqual(await schema(),before);
});

test('private identity transport redacts credential/content-bearing response stream errors',async t=>{
  const h=await betaOCRHarness(t),p=await h.prepare(),logs=[];
  const previous=console.error; console.error=(...args)=>logs.push(args);
  try {
    const original=h.fetchImpl;
    h.fetchImpl=(url,init)=>String(url).includes('/auth/v1/user')
      ? Promise.resolve(new Response(new ReadableStream({start(controller){controller.error(new Error('synthetic-transient-beta-token PRIVATE USER CONTENT',{cause:new Error('synthetic-oauth')}));}}),{status:200}))
      : original(url,init);
    await denied(h.api().extract(h.credentials,p.body));
    assert.equal(logs.length,1);
    assert.doesNotMatch(JSON.stringify(logs),/synthetic-transient|PRIVATE USER|synthetic-oauth|cause|stack/);
    assert.equal(h.calls.length,0);
    assert.equal((await h.canonical.prepare('SELECT count(*) AS n FROM luna_ocr_reservations').first()).n,0);
  } finally {console.error=previous;}
});

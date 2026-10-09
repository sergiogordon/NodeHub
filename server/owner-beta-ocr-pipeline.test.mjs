import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { betaOCRHarness } from './owner-beta-ocr-fixture.mjs';
import { createOwnerBetaOCRClient } from './owner-beta-ocr-client.mjs';
import { ownerBetaRpcReply } from './owner-beta-rpc.mjs';
import { createD1KnowledgeStore } from './storage/d1-luna-knowledge.mjs';
import { createD1GuideStore } from './storage/d1-luna-guides.mjs';
import { createKnowledgeService } from './luna-knowledge.mjs';
import { createGuideService } from './luna-guides.mjs';
import { OWNER_BETA_OCR_ACCOUNT as BETA } from './owner-beta-ocr-store.mjs';
import { syntheticPNG } from './fixtures/knowledge-harness.mjs';
import { syntheticJPEG, syntheticPDF } from './fixtures/knowledge-files.mjs';
test('paused beta rejects visual import at authorization without a queued job, receipt, reservation or provider call',async t=>{
  const h=await betaOCRHarness(t),session={tenantId:BETA,subjectId:h.subject,walletAddress:h.wallet,origin:'https://beta.unetworknodes.io',accessToken:h.credentials.accessToken};
  const binding=Object.fromEntries(['profile','authorize','extract'].map(method=>[method,(...args)=>ownerBetaRpcReply(()=>h.api()[method](...args))]));
  const client=createOwnerBetaOCRClient({env:{DB:h.beta,OWNER_BETA_OCR_ENABLED:'1',NODEHUB_RELEASE_CHANNEL:'beta',UNETWORK_ALLOWED_ORIGINS:session.origin,OWNER_BETA_OCR:binding},now:()=>h.instant,walletSessions:{tenantSessionProof:()=>({id:h.sessionId})}});
  const knowledge=createKnowledgeService({store:createD1KnowledgeStore({db:h.beta,storageKey:'ab'.repeat(32)}),assertOwner:s=>assert.equal(s.tenantId,BETA),imageEnabled:true,extract:client.extract,authorizeImport:client.authorize,ocrProfile:client.profile,now:()=>h.instant});
  const profile=await client.profile(session),before=await knowledge.status(session);
  await h.beta.exec('UPDATE owner_beta_testing SET enabled=0,expires_at=0');
  await assert.rejects(knowledge.command(session,{action:'import',revision:before.revision,idempotencyKey:randomUUID(),image:syntheticPNG,mime:'image/png',ocrProvider:profile.provider,ocrTermsVersion:profile.termsVersion,ocrConfigurationId:profile.configurationId}),{code:'OWNER_BETA_PAUSED'});
  assert.equal((await knowledge.status(session)).jobs.length,0);
  assert.equal((await h.beta.prepare('SELECT count(*) AS n FROM owner_beta_ocr_receipts').first()).n,0);
  assert.equal((await h.canonical.prepare('SELECT count(*) AS n FROM luna_ocr_reservations').first()).n,0);
  assert.equal(h.calls.length,0);
  const state=await knowledge.status(session);
  await knowledge.command(session,{action:'import',revision:state.revision,idempotencyKey:randomUUID(),image:syntheticPDF([{text:'Native text remains local while beta is paused.'}]),mime:'application/pdf',ocrProvider:profile.provider,ocrTermsVersion:profile.termsVersion,ocrConfigurationId:profile.configurationId});
  const localJob=(await knowledge.status(session)).jobs[0];
  assert.equal(localJob.localOnly,true);
  await knowledge.process(session,localJob.id);
  const result=(await knowledge.status(session)).jobs[0];
  assert.equal(result.state,'review');assert.equal(result.usage.provider,'local');
  assert.equal((await h.beta.prepare('SELECT count(*) AS n FROM owner_beta_ocr_receipts').first()).n,0);
  assert.equal((await h.canonical.prepare('SELECT count(*) AS n FROM luna_ocr_reservations').first()).n,0);
  assert.equal(h.calls.length,0);
});
test('beta image/native/scanned/mixed pipelines keep originals and reviewed drafts in beta with exact visual-page budget',async t=>{
  const h=await betaOCRHarness(t),session={tenantId:BETA,subjectId:h.subject,walletAddress:h.wallet,origin:'https://beta.unetworknodes.io',accessToken:h.credentials.accessToken};
  const binding=Object.fromEntries(['profile','authorize','extract'].map(method=>[method,(...args)=>ownerBetaRpcReply(()=>h.api()[method](...args))]));
  const client=createOwnerBetaOCRClient({env:{DB:h.beta,OWNER_BETA_OCR_ENABLED:'1',NODEHUB_RELEASE_CHANNEL:'beta',UNETWORK_ALLOWED_ORIGINS:session.origin,OWNER_BETA_OCR:binding},now:()=>h.instant,
    walletSessions:{tenantSessionProof:()=>({id:h.sessionId})}});
  const assertOwner=s=>assert.equal(s.tenantId,BETA),key='ab'.repeat(32);
  const knowledge=createKnowledgeService({store:createD1KnowledgeStore({db:h.beta,storageKey:key}),assertOwner,imageEnabled:true,extract:client.extract,authorizeImport:client.authorize,ocrProfile:client.profile,now:()=>h.instant});
  const profile=await client.profile(session),consent={ocrProvider:profile.provider,ocrTermsVersion:profile.termsVersion,ocrConfigurationId:profile.configurationId};
  for(const [mime,image] of [['image/png',syntheticPNG],['image/jpeg',syntheticJPEG]]){
    let state=await knowledge.status(session);
    state=await knowledge.command(session,{action:'import',revision:state.revision,idempotencyKey:randomUUID(),image,mime,...consent});
    const job=state.jobs[0];await knowledge.process(session,job.id);
    state=await knowledge.status(session);assert.equal(state.jobs[0].state,'review');assert.equal(state.active,null);assert.match(state.draft.text,/Synthetic image text/);
  }
  const guides=createGuideService({store:createD1GuideStore({db:h.beta,storageKey:key}),assertOwner,extract:client.extract,authorizeVisual:client.authorize,ocrProfile:client.profile,now:()=>h.instant,knowledgeSnapshot:s=>knowledge.snapshot(s)});
  for(const pages of [[{text:'Native only clause.'}],[{image:true},{image:true}],[{text:'Preserved native clause.',image:true},{text:'Native only clause.'},{image:true}]]){
    let job=await guides.upload(session,{mime:'application/pdf',name:'synthetic.pdf',file:syntheticPDF(pages),idempotencyKey:randomUUID(),...consent});
    for(let i=0;i<5&&job.state==='queued';i++)job=await guides.step(session,job.id);
    assert.equal(job.state,'ready',JSON.stringify(job));assert.equal(job.pageRefs.length,pages.length);
    for(const page of job.pageRefs){const data=await guides.page(session,job.id,page.page);if(pages[page.page-1].text)assert.match(data.nativeText,/Native|native/);}
  }
  assert.equal((await h.canonical.prepare('SELECT sum(units) AS n FROM luna_ocr_reservations').first()).n,6);
  assert.equal((await h.beta.prepare('SELECT count(*) AS n FROM luna_ocr_reservations').first()).n,0);
  assert.equal((await h.canonical.prepare('SELECT count(*) AS n FROM luna_knowledge').first()).n,0);
  assert.equal((await knowledge.status(session)).active,null);
  assert.equal(h.calls.length,5); //2images +2scanned in one batch +2mixed visual batches
});
test('delayed private RPC cannot dispatch after original operation deadline or running lease expiry',async t=>{
  for(const [leaseMs,deadlineMs,delay] of [[10000,30000,10001],[45000,8000,8001],[45000,30000,25001]]) {
    const h=await betaOCRHarness(t),p=await h.prepare({mime:'application/pdf',kind:'guide'});
    const session={tenantId:BETA,subjectId:h.subject,walletAddress:h.wallet,origin:'https://beta.unetworknodes.io',accessToken:h.credentials.accessToken};
    const binding={extract:(credentials,body)=>{h.clock=h.instant+delay;return ownerBetaRpcReply(()=>h.api().extract(credentials,body));}};
    const client=createOwnerBetaOCRClient({env:{DB:h.beta,OWNER_BETA_OCR_ENABLED:'1',NODEHUB_RELEASE_CHANNEL:'beta',UNETWORK_ALLOWED_ORIGINS:session.origin,OWNER_BETA_OCR:binding},now:()=>h.clock,
      walletSessions:{tenantSessionProof:()=>({id:h.sessionId})}});
    await assert.rejects(client.extract({session,image:p.body.image,mime:'application/pdf',pageCount:1,consent:p.body.consent,attemptId:randomUUID(),guide:true,deadline:h.instant+deadlineMs,
      assertSession:async()=>({id:p.r.job_id,revision:p.r.job_revision,expiresAt:new Date(h.instant+600000).toISOString(),leaseExpiresAt:new Date(h.instant+leaseMs).toISOString()})}),e=>typeof e.code==='string');
    assert.equal(h.calls.length,0);
    const rows=(await h.beta.prepare('SELECT expires_at FROM owner_beta_ocr_receipts WHERE id<>?').bind(p.r.id).all()).results;
    assert.equal(rows.length,1);assert.equal(rows[0].expires_at,h.instant+Math.min(25000,leaseMs,deadlineMs));
    assert.equal((await h.canonical.prepare('SELECT count(*) AS n FROM luna_ocr_reservations').first()).n,0);
  }
});

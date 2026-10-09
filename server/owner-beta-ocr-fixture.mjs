// Synthetic test support only; every external request is intercepted.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createSqliteD1 } from './storage/d1-sqlite-shim.mjs';
import { readMigrations } from './storage/migration-fixtures.mjs';
import { ACCOUNT_DISCLOSURE } from '../src/lib/account-disclosure.mjs';
import { createOwnerBetaOCRApi } from './owner-beta-ocr-api.mjs';
import { createBetaOCRReceiptStore, OWNER_BETA_OCR_ACCOUNT as BETA, OWNER_CANONICAL_OCR_ACCOUNT as CANON, ocrDigest } from './owner-beta-ocr-store.mjs';
import { GOOGLE_OCR_TERMS } from './support-providers/google-vision.mjs';
export async function betaOCRHarness(t) {
  const canonical = createSqliteD1(), beta = createSqliteD1();
  canonical.exec(readMigrations().filter(m => Number(m.name.slice(0,4)) <= 24).map(m => m.sql).join('\n'));
  beta.exec(readMigrations().filter(m => Number(m.name.slice(0,4)) <= 33).map(m => m.sql).join('\n'));
  t.after(() => { canonical.close(); beta.close(); });
  const instant = Date.now(), at = new Date(instant-1000).toISOString(), subject = 'synthetic-owner', wallet = '0x'+'12'.repeat(20), sessionId='s'.repeat(43);
  for (const [db, id] of [[canonical,CANON],[beta,BETA]]) {
    await db.prepare("INSERT INTO accounts(id,unetwork_subject,wallet_address,plan_id,created_at,updated_at) VALUES(?,?,?,'pilot',?,?)").bind(id,subject,wallet,at,at).run();
    const org = 'org_'+'a'.repeat(32);
    await db.prepare('INSERT INTO organizations(id,account_id,name,created_at) VALUES(?,?,?,?)').bind(org,id,'Synthetic owner',at).run();
    await db.prepare("INSERT INTO organization_members(organization_id,account_id,subject_id,wallet_address,role,created_at) VALUES(?,?,?,?,'owner',?)").bind(org,id,subject,wallet,at).run();
  }
  await beta.prepare('INSERT INTO sessions(id,account_id,unetwork_subject,wallet_address,chain_id,origin,encrypted_access_token,encrypted_refresh_token,access_expires_at,expires_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind(sessionId,BETA,subject,wallet,1,'https://beta.unetworknodes.io','synthetic-encrypted-access','synthetic-encrypted-refresh',instant+600000,instant+600000,at,at).run();
  const acceptanceRevision = randomUUID(), testingRevision = randomUUID();
  await beta.prepare("INSERT INTO account_acceptance(account_id,subject_id,revision,mutation_id,terms_version,privacy_version,google_version,google_decision,accepted_at,updated_at,action) VALUES(?,?,?,?,?,?,?,'accepted',?,?,'accept_terms')")
    .bind(BETA,subject,acceptanceRevision,randomUUID(),ACCOUNT_DISCLOSURE.termsVersion,ACCOUNT_DISCLOSURE.privacyVersion,ACCOUNT_DISCLOSURE.googleVersion,at,at).run();
  await beta.prepare("INSERT INTO account_acceptance_events(id,account_id,subject_id,revision,terms_version,privacy_version,google_version,google_decision,accepted_at,recorded_at,action) VALUES(?,?,?,?,?,?,?,'accepted',?,?,'accept_terms')")
    .bind(randomUUID(),BETA,subject,acceptanceRevision,ACCOUNT_DISCLOSURE.termsVersion,ACCOUNT_DISCLOSURE.privacyVersion,ACCOUNT_DISCLOSURE.googleVersion,at,at).run();
  await beta.prepare('INSERT INTO owner_beta_testing(beta_account_id,enabled,revision,mutation_id,expires_at,updated_at) VALUES(?,1,?,?,?,?)').bind(BETA,testingRevision,randomUUID(),instant+600000,instant).run();
  const key=await crypto.subtle.generateKey({ name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256' },true,['sign','verify']);
  const env={ DB:canonical,BETA_PROOF_DB:beta,OWNER_BETA_OCR_ENABLED:'1',NODE_ENV:'production',BFF_MODE:'live',NODEHUB_DEPLOYMENT:'cloudflare-workers',UNETWORK_ALLOWED_ORIGINS:'https://manage.unetworknodes.io',
    SUPPORT_KNOWLEDGE_OCR_PROVIDER:GOOGLE_OCR_TERMS.provider,SUPPORT_GOOGLE_VISION_APPROVED:'1',GOOGLE_VISION_PROJECT_ID:'gen-lang-client-0699133718',GOOGLE_VISION_GLOBAL_MAX_UNITS:'100',GOOGLE_VISION_GLOBAL_MAX_MICROS:'150000',
    GOOGLE_VISION_TENANT_APPROVALS:JSON.stringify({[CANON]:{termsVersion:GOOGLE_OCR_TERMS.version,maxUnits:100,maxMicros:150000}}),
    GOOGLE_VISION_SERVICE_ACCOUNT_JSON:JSON.stringify({type:'service_account',project_id:'gen-lang-client-0699133718',client_email:'ocr@gen-lang-client-0699133718.iam.gserviceaccount.com',private_key_id:'synthetic-only',private_key:'-----BEGIN PRIVATE KEY-----\n'+Buffer.from(await crypto.subtle.exportKey('pkcs8',key.privateKey)).toString('base64')+'\n-----END PRIVATE KEY-----'}) };
  const h={canonical,beta,env,instant,clock:instant,at,subject,wallet,sessionId,acceptanceRevision,testingRevision,calls:[],credentials:{sessionId,accessToken:'synthetic-transient-beta-token'}};
  h.fetchImpl=async(url,init)=>{
    const u=new URL(url);
    if(u.pathname==='/auth/v1/user')return Response.json({id:subject,identities:[{id:'web3:ethereum:'+wallet,user_id:subject,provider:'web3',identity_data:{sub:'web3:ethereum:'+wallet}}]});
    if(u.href==='https://oauth2.googleapis.com/token'){
      if(h.onToken)await h.onToken();
      return Response.json({access_token:'synthetic-oauth-token',token_type:'Bearer',expires_in:300});
    }
    assert.match(u.href,/^https:\/\/vision.googleapis.com\/v1\/(images|files):annotate$/);
    h.calls.push(JSON.parse(init.body));if(h.onVision)await h.onVision();
    const req=h.calls.at(-1).requests[0];
    return Response.json({responses:req.pages ? [{responses:req.pages.map(page=>({context:{pageNumber:page},fullTextAnnotation:{text:'Synthetic visual text '+page}}))}] : [{fullTextAnnotation:{text:'Synthetic image text'}}]});
  };
  h.api=()=>createOwnerBetaOCRApi({env,fetchImpl:h.fetchImpl,now:()=>h.clock});
  h.prepare=async({mime='image/png',units=1,image='c3ludGhldGlj',kind='knowledge',id=randomUUID()}={})=>{
    const revision=randomUUID();
    if(kind==='knowledge')await beta.prepare('INSERT INTO luna_knowledge(tenant_id,revision,payload,updated_at) VALUES(?,?,?,?) ON CONFLICT(tenant_id) DO UPDATE SET revision=excluded.revision').bind(BETA,revision,'[]',at).run();
    else await beta.prepare('INSERT INTO luna_guide_jobs(tenant_id,id,revision,payload,file_bytes,expires_at,created_at) VALUES(?,?,?,?,?,?,?)').bind(BETA,id,revision,'synthetic-encrypted-job',1,new Date(instant+600000).toISOString(),at).run();
    const profile=await h.api().profile(h.credentials),consent={ocrProvider:profile.provider,ocrTermsVersion:profile.termsVersion,ocrConfigurationId:profile.configurationId};
    const r={id,beta_account_id:BETA,kind,job_id:kind==='knowledge'?'synthetic-job':id,job_revision:revision,attempt_id:await ocrDigest(id),input_digest:await ocrDigest(image),mime,units,
      session_id:sessionId,session_updated_at:at,subject_id:subject,wallet_address:wallet,chain_id:1,acceptance_revision:acceptanceRevision,testing_revision:testingRevision,configuration_id:profile.configurationId,expires_at:instant+60000};
    await createBetaOCRReceiptStore({db:beta,now:()=>instant}).prepare(r);
    return {r,body:{receiptId:id,image,mime,pageCount:units,consent}};
  };
  return h;
}

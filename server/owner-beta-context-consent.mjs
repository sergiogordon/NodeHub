import { createHash, randomUUID } from 'node:crypto';
import { ProviderError } from './owner-manual-provider-http.mjs';
import { ACCOUNT_DISCLOSURE } from './owner-manual-account-disclosure.mjs';
import { BETA_CONTEXT_ACCOUNT_ID, CANONICAL_CONTEXT_ACCOUNT_ID } from './owner-beta-identity.mjs';

export { BETA_CONTEXT_ACCOUNT_ID, CANONICAL_CONTEXT_ACCOUNT_ID } from './owner-beta-identity.mjs';
const TEXT = 'For manual beta Messages draft and tone review and Community message generation, I authorize NodeHub to send OpenAI the actual customer/operator messages timestamped within the rolling last 72 hours (at most 100 messages), my draft guidance, published support knowledge, and selected dated owned-license/provider facts. Older conversation bodies will not be used as generation context. Published knowledge and older STOP, mute, cooldown, nonresponse and unresolved-support history remain available for safety decisions. Requests use the existing gpt-6-luna model and account key with Responses API store=false; this does not guarantee zero provider retention, and provider prompt-caching retention rules may apply. Every draft requires human review. In-flight provider requests cannot be recalled. Revocation blocks later provider calls and draft reuse. Existing cumulative reservations and per-run limits remain unchanged. This consent does not send messages, start testing, enable scheduling, grant additional budget, or authorize Google OCR. I can revoke this beta scope; completed encrypted records may remain for diagnostics and retention, but drafts bound to a revoked or replaced receipt cannot be reused.';
export const BETA_CONTEXT_DISCLOSURE = Object.freeze({ version:'nodehub-beta-conversation-72h-2026-10-09-v1', contextHours:72, purposes:['support_reply','community_generation'], text:TEXT });
export const BETA_CONTEXT_DISCLOSURE_HASH = createHash('sha256').update(JSON.stringify(BETA_CONTEXT_DISCLOSURE)).digest('hex');
const UUID=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const HEX=/^[a-f0-9]{64}$/;
const fail=(code,status=409)=>{throw new ProviderError(code,status);};
const primary=db=>typeof db?.withSession==='function'?db.withSession('first-primary'):db;
const instant=now=>{const n=typeof now==='function'?now():now;if(!Number.isSafeInteger(n)||n<0||n>4102358400000)fail('OWNER_BETA_CONTEXT_CLOCK_INVALID',503);return n;};
function identity(proof){
 if(proof?.betaAccountId!==BETA_CONTEXT_ACCOUNT_ID||proof.tenantId!==CANONICAL_CONTEXT_ACCOUNT_ID||typeof proof.subjectId!=='string'||!proof.subjectId||!/^0x[0-9a-f]{40}$/.test(proof.walletAddress??'')||!/^[A-Za-z0-9_-]{43}$/.test(proof.sessionId??'')||!UUID.test(proof.acceptanceRevision??'')||typeof proof.sessionUpdatedAt!=='string'||!Number.isFinite(Date.parse(proof.sessionUpdatedAt)))fail('OWNER_BETA_CONTEXT_OWNER_REQUIRED',403);
 return proof;
}
// Every mutation is fenced by the currently authenticated beta owner session and
// current, audited account Terms/Privacy receipt. Original acceptance session is
// audit metadata; a later legitimate session can revoke/renew the scope.
export function ownerBetaContextSessionFence(proof,now=Date.now){
 identity(proof);const at=instant(now);
 return {sql:`EXISTS(SELECT 1 FROM sessions s JOIN accounts a ON a.id=s.account_id JOIN account_acceptance c ON c.account_id=s.account_id AND c.subject_id=s.unetwork_subject
 WHERE s.id=? AND s.account_id=? AND s.origin='https://beta.unetworknodes.io' AND s.unetwork_subject=? AND lower(s.wallet_address)=? AND s.updated_at=? AND s.expires_at>? AND s.access_expires_at>?
 AND a.status='active' AND a.unetwork_subject=s.unetwork_subject AND a.wallet_address=lower(s.wallet_address)
 AND c.revision=? AND c.terms_version=? AND c.privacy_version=? AND c.google_version=? AND c.updated_at<=?
 AND EXISTS(SELECT 1 FROM organization_members m WHERE m.account_id=a.id AND m.subject_id=s.unetwork_subject AND m.wallet_address=lower(s.wallet_address) AND m.role='owner')
 AND EXISTS(SELECT 1 FROM account_acceptance_events e WHERE e.account_id=c.account_id AND e.subject_id=c.subject_id AND e.revision=c.revision AND e.terms_version=c.terms_version AND e.privacy_version=c.privacy_version AND e.google_version=c.google_version AND e.google_decision=c.google_decision AND e.action=c.action AND e.accepted_at=c.accepted_at AND e.recorded_at=c.updated_at)
 AND EXISTS(SELECT 1 FROM account_acceptance_events t WHERE t.account_id=c.account_id AND t.subject_id=c.subject_id AND t.terms_version=c.terms_version AND t.privacy_version=c.privacy_version AND t.google_version=c.google_version AND t.action IN ('accept_terms','accept_google') AND t.recorded_at<=c.updated_at))`,bindings:[proof.sessionId,proof.betaAccountId,proof.subjectId,proof.walletAddress,proof.sessionUpdatedAt,at,at+30000,proof.acceptanceRevision,ACCOUNT_DISCLOSURE.termsVersion,ACCOUNT_DISCLOSURE.privacyVersion,ACCOUNT_DISCLOSURE.googleVersion,new Date(at).toISOString()]};
}
const fields=['revision','beta_account_id','subject_id','canonical_account_id','wallet_address','decision','previous_revision','mutation_id','disclosure_version','disclosure_hash','acceptance_revision','session_id','session_updated_at','updated_at'];
function validRow(row,event,proof,at){
 if(!event||fields.some(k=>row[k]!==event[k])||!UUID.test(row.revision)||!UUID.test(row.mutation_id)||row.previous_revision!==null&&!UUID.test(row.previous_revision)||row.beta_account_id!==proof.betaAccountId||row.subject_id!==proof.subjectId||row.canonical_account_id!==proof.tenantId||row.wallet_address!==proof.walletAddress||!['accepted','revoked'].includes(row.decision)||!UUID.test(row.acceptance_revision)||!Number.isSafeInteger(row.updated_at)||row.updated_at>at||row.updated_at<0||!/^[A-Za-z0-9_-]{43}$/.test(row.session_id??'')||!Number.isFinite(Date.parse(row.session_updated_at))||Date.parse(row.session_updated_at)>row.updated_at)fail('OWNER_BETA_CONTEXT_CONSENT_UNAVAILABLE',503);
}
export async function readOwnerBetaContextConsent(db,proof,now=Date.now,{allowUnavailable=false}={}){
 identity(proof);const d=primary(db),at=instant(now),fence=ownerBetaContextSessionFence(proof,now);
 try{
  // Ensure schema is present even before the first receipt.
  const row=await d.prepare('SELECT * FROM owner_beta_context_consent WHERE beta_account_id=?').bind(proof.betaAccountId).first();
  const current=await d.prepare(`SELECT 1 AS current WHERE ${fence.sql}`).bind(...fence.bindings).first();
  if(!current)fail('OWNER_BETA_CONTEXT_PROOF_CHANGED',403);
  if(!row)return {available:true,accepted:false,decision:null,revision:null,acceptedAt:null,disclosure:{...BETA_CONTEXT_DISCLOSURE,hash:BETA_CONTEXT_DISCLOSURE_HASH}};
  const event=await d.prepare('SELECT * FROM owner_beta_context_consent_events WHERE revision=? AND beta_account_id=?').bind(row.revision,proof.betaAccountId).first();
  validRow(row,event,proof,at);
  const accepted=row.decision==='accepted'&&row.disclosure_version===BETA_CONTEXT_DISCLOSURE.version&&row.disclosure_hash===BETA_CONTEXT_DISCLOSURE_HASH&&row.acceptance_revision===proof.acceptanceRevision;
  return {available:true,accepted,decision:row.decision,revision:row.revision,acceptedAt:row.decision==='accepted'?new Date(row.updated_at).toISOString():null,acceptanceRevision:row.acceptance_revision,disclosure:{...BETA_CONTEXT_DISCLOSURE,hash:BETA_CONTEXT_DISCLOSURE_HASH}};
 }catch(error){if(allowUnavailable)return {available:false,accepted:false,decision:null,revision:null,acceptedAt:null,disclosure:{...BETA_CONTEXT_DISCLOSURE,hash:BETA_CONTEXT_DISCLOSURE_HASH}};if(error instanceof ProviderError)throw error;fail('OWNER_BETA_CONTEXT_CONSENT_UNAVAILABLE',503);}
}
export async function assertOwnerBetaContextConsent(db,proof,expectedRevision=null,now=Date.now){
 const value=await readOwnerBetaContextConsent(db,proof,now);
 if(!value.accepted)fail('OWNER_BETA_CONTEXT_CONSENT_REQUIRED',403);
 if(expectedRevision!==null&&value.revision!==expectedRevision)fail('OWNER_BETA_CONTEXT_CONSENT_CHANGED');
 return value;
}
export function ownerBetaContextConsentFence(proof,revision,now=Date.now){
 identity(proof);if(!UUID.test(revision??''))fail('OWNER_BETA_CONTEXT_CONSENT_REQUIRED',403);
 return {sql:`EXISTS(SELECT 1 FROM owner_beta_context_consent c JOIN owner_beta_context_consent_events e ON e.revision=c.revision AND e.beta_account_id=c.beta_account_id WHERE c.beta_account_id=? AND c.subject_id=? AND c.canonical_account_id=? AND c.wallet_address=? AND c.revision=? AND c.decision='accepted' AND c.disclosure_version=? AND c.disclosure_hash=? AND c.acceptance_revision=? AND c.updated_at<=? AND ${fields.map(k=>`e.${k}=c.${k}`).filter(s=>!s.includes('previous_revision')).join(' AND ')} AND (e.previous_revision=c.previous_revision OR e.previous_revision IS NULL AND c.previous_revision IS NULL))`,bindings:[proof.betaAccountId,proof.subjectId,proof.tenantId,proof.walletAddress,revision,BETA_CONTEXT_DISCLOSURE.version,BETA_CONTEXT_DISCLOSURE_HASH,proof.acceptanceRevision,instant(now)]};
}
export async function changeOwnerBetaContextConsent(db,proof,body,now=Date.now){
 identity(proof);
 if(!body||Array.isArray(body)||Object.keys(body).sort().join(',')!=='action,decision,disclosureHash,disclosureVersion,expectedRevision,mutationId'||body.action!=='context_consent'||!['accept','revoke'].includes(body.decision)||!UUID.test(body.mutationId??'')||body.expectedRevision!==null&&!UUID.test(body.expectedRevision??'')||body.disclosureVersion!==BETA_CONTEXT_DISCLOSURE.version||body.disclosureHash!==BETA_CONTEXT_DISCLOSURE_HASH)fail('OWNER_BETA_CONTEXT_CONSENT_INVALID',400);
 const d=primary(db),at=instant(now),fence=ownerBetaContextSessionFence(proof,now),decision=body.decision==='accept'?'accepted':'revoked';
 // A mutation identity can never be reused for another decision/revision, even
 // after the current receipt has advanced.
 const replay=await d.prepare('SELECT * FROM owner_beta_context_consent_events WHERE mutation_id=?').bind(body.mutationId).first();
 if(replay){if(replay.beta_account_id!==proof.betaAccountId||replay.subject_id!==proof.subjectId||replay.canonical_account_id!==proof.tenantId||replay.decision!==decision||replay.previous_revision!==body.expectedRevision||replay.disclosure_version!==body.disclosureVersion||replay.disclosure_hash!==body.disclosureHash||replay.acceptance_revision!==proof.acceptanceRevision)fail('OWNER_BETA_CONTEXT_MUTATION_CONFLICT');return readOwnerBetaContextConsent(db,proof,now);}
 const old=await d.prepare('SELECT * FROM owner_beta_context_consent WHERE beta_account_id=?').bind(proof.betaAccountId).first();
 if((old?.revision??null)!==body.expectedRevision)fail('OWNER_BETA_CONTEXT_CONSENT_CHANGED');
 const revision=randomUUID(),values=[proof.betaAccountId,proof.subjectId,proof.tenantId,proof.walletAddress,decision,revision,body.expectedRevision,body.mutationId,body.disclosureVersion,body.disclosureHash,proof.acceptanceRevision,proof.sessionId,proof.sessionUpdatedAt,at];
 const sql=old?`UPDATE owner_beta_context_consent SET subject_id=?,canonical_account_id=?,wallet_address=?,decision=?,revision=?,previous_revision=?,mutation_id=?,disclosure_version=?,disclosure_hash=?,acceptance_revision=?,session_id=?,session_updated_at=?,updated_at=? WHERE beta_account_id=? AND revision=? AND ${fence.sql}`:`INSERT INTO owner_beta_context_consent(beta_account_id,subject_id,canonical_account_id,wallet_address,decision,revision,previous_revision,mutation_id,disclosure_version,disclosure_hash,acceptance_revision,session_id,session_updated_at,updated_at) SELECT ${values.map(()=>'?').join(',')} WHERE ${fence.sql} ON CONFLICT(beta_account_id) DO NOTHING`;
 await d.prepare(sql).bind(...(old?[...values.slice(1),proof.betaAccountId,old.revision]:values),...fence.bindings).run();
 // D1 can include the atomic audit trigger in meta.changes. Authorize only
 // exact landed CAS state and its immutable event, never an aggregate count.
 const landed=await readOwnerBetaContextConsent(db,proof,now);
 const event=await d.prepare('SELECT * FROM owner_beta_context_consent_events WHERE revision=? AND mutation_id=?').bind(revision,body.mutationId).first();
 if(landed.revision!==revision||landed.decision!==decision||!event||event.previous_revision!==body.expectedRevision||event.disclosure_hash!==body.disclosureHash||event.acceptance_revision!==proof.acceptanceRevision)fail('OWNER_BETA_CONTEXT_CONSENT_CHANGED');
 return landed;
}
export async function finalizeOwnerBetaContext(db,proof,body,now=Date.now){
 if(!body||Object.keys(body).sort().join(',')!=='action,contextHash,expectedRevision,knowledgeHash,runId'||body.action!=='context_finalize'||!UUID.test(body.runId??'')||!HEX.test(body.contextHash??'')||!HEX.test(body.knowledgeHash??'')||!UUID.test(body.expectedRevision??''))fail('OWNER_BETA_CONTEXT_FINALIZATION_INVALID',400);
 await assertOwnerBetaContextConsent(db,proof,body.expectedRevision,now);
 const d=primary(db),at=instant(now),session=ownerBetaContextSessionFence(proof,now),consent=ownerBetaContextConsentFence(proof,body.expectedRevision,now);
 const row={beta_account_id:proof.betaAccountId,run_id:body.runId,id:randomUUID(),consent_revision:body.expectedRevision,acceptance_revision:proof.acceptanceRevision,context_hash:body.contextHash,knowledge_hash:body.knowledgeHash,subject_id:proof.subjectId,canonical_account_id:proof.tenantId,wallet_address:proof.walletAddress,session_id:proof.sessionId,session_updated_at:proof.sessionUpdatedAt,created_at:at,expires_at:at+30000};
 await d.prepare(`INSERT INTO owner_beta_context_finalizations(${Object.keys(row).join(',')}) SELECT ${Object.keys(row).map(()=>'?').join(',')} WHERE ${session.sql} AND ${consent.sql} ON CONFLICT(beta_account_id,run_id) DO NOTHING`).bind(...Object.values(row),...session.bindings,...consent.bindings).run();
 return assertOwnerBetaContextFinalization(db,proof,body,now);
}
export async function assertOwnerBetaContextFinalization(db,proof,body,now=Date.now){
 await assertOwnerBetaContextConsent(db,proof,body.expectedRevision,now);
 const row=await primary(db).prepare('SELECT * FROM owner_beta_context_finalizations WHERE beta_account_id=? AND run_id=?').bind(proof.betaAccountId,body.runId).first();
 if(!row||row.consent_revision!==body.expectedRevision||row.acceptance_revision!==proof.acceptanceRevision||row.context_hash!==body.contextHash||row.knowledge_hash!==body.knowledgeHash||row.subject_id!==proof.subjectId||row.canonical_account_id!==proof.tenantId||row.wallet_address!==proof.walletAddress||row.session_id!==proof.sessionId||row.session_updated_at!==proof.sessionUpdatedAt||!UUID.test(row.id)||!Number.isSafeInteger(row.created_at)||row.created_at>instant(now)||row.expires_at!==row.created_at+30000||row.expires_at<=instant(now))fail('OWNER_BETA_CONTEXT_FINALIZATION_CHANGED');
 return {id:row.id,expiresAt:new Date(row.expires_at).toISOString()};
}

/** Normal beta BFF review/read uses its already authenticated wallet session.
 * Only durable handle metadata is read; no bearer, key or browser-supplied owner. */
export async function assertOwnerBetaContextForSession(db,session,handle,generation,now=Date.now){
 if(session?.origin!=='https://beta.unetworknodes.io'||session.tenantId!==BETA_CONTEXT_ACCOUNT_ID)fail('OWNER_BETA_CONTEXT_OWNER_REQUIRED',403);
 const row=await primary(db).prepare('SELECT s.updated_at,c.revision FROM sessions s JOIN account_acceptance c ON c.account_id=s.account_id AND c.subject_id=s.unetwork_subject WHERE s.id=? AND s.account_id=? AND s.unetwork_subject=?').bind(handle,session.tenantId,session.subjectId).first();
 if(!row||generation.contextConsentAcceptanceRevision!==row.revision)fail('OWNER_BETA_CONTEXT_CONSENT_CHANGED');
 return assertOwnerBetaContextConsent(db,{tenantId:CANONICAL_CONTEXT_ACCOUNT_ID,betaAccountId:session.tenantId,subjectId:session.subjectId,walletAddress:session.walletAddress.toLowerCase(),sessionId:handle,sessionUpdatedAt:row.updated_at,acceptanceRevision:row.revision},generation.contextConsentRevision,now);
}

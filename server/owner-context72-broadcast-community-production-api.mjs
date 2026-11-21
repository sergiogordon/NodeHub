import { createCommunityCanonicalStores } from './broadcast-community-canonical-store.mjs';
import { createOwnerCommunitySessionProof } from './owner-community-session-proof.mjs';
import { createProviderHttp } from './owner-manual-provider-http.mjs';
import { betaReadOnlyFetch } from './beta-policy.mjs';
import { assertOwnerBetaContextConsent } from './owner-beta-context-consent.mjs';
import { createLunaSettings } from './owner-context72-support-ai-settings.mjs';
import { createGuideService } from './luna-guides.mjs';
import { createKnowledgeService } from './luna-knowledge.mjs';
import { createD1CommunityGenerationBudget } from './storage/d1-community-generation-budget.mjs';
import { createD1AiRunLedger } from './storage/d1-ai-run-ledger.mjs';
import { createMeteredAiRun } from './ai-run-meter.mjs';
import { createAuditLog } from './audit-log.mjs';
import { createD1AuditStore } from './storage/d1-audit-store.mjs';
import { storageKeyFromEnv } from './storage/cloudflare-crypto.mjs';
import { effectivePlanId, getPlanDefinition } from './entitlements.mjs';
import { supportPilotForTenant } from './support-pilot-budget.mjs';
import { createCommunityResponsesProvider } from './broadcast-community-responses.mjs';
import { COMMUNITY_GENERATION_ACCEPTED,validateCommunityGeneratedDraft } from './owner-context72-broadcast-community-drafting.mjs';
import { communityFailure } from './broadcast-community-policy.mjs';
import { createHash } from 'node:crypto';
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const exact=(v,k)=>v&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===[...k].sort().join(',');
/** In-place production RPC, not a broker or new executor. Canonical credentials
 * are read only here; beta packets arrive only from narrow server callbacks. */
export function createCommunityProductionApi({env,context,now=Date.now,fetchImpl=fetch,accepted=COMMUNITY_GENERATION_ACCEPTED,dependencies}={}) {
 async function generate(credentials,raw) {
  if(!accepted||env.OWNER_COMMUNITY_GENERATION!=='1'||env.OWNER_BETA_CONTEXT_72H_ENABLED!=='1')throw communityFailure('COMMUNITY_GENERATION_NOT_ACTIVATED',409);
  if(!exact(raw,['jobId','revision','idempotencyKey'])||!/^[a-f0-9]{64}$/.test(raw.jobId??'')||typeof raw.revision!=='string'||typeof raw.idempotencyKey!=='string'||!/^[A-Za-z0-9_-]{1,160}$/.test(raw.idempotencyKey))throw communityFailure('COMMUNITY_GENERATION_INVALID');
  if(env.NODEHUB_RELEASE_CHANNEL==='beta'||env.NODEHUB_RELEASE_CHANNEL==='retired-staging')throw communityFailure('COMMUNITY_OWNER_REQUIRED',403);
  const db=typeof env.DB.withSession==='function'?env.DB.withSession('first-primary'):env.DB;
  const stores=dependencies?.stores??createCommunityCanonicalStores({db,storageKey:storageKeyFromEnv(env),now});
  const owner=await stores.resolveOwner();
  const auditStore=dependencies?.auditStore??(dependencies?.auditLog?null:createD1AuditStore({db,storageKey:storageKeyFromEnv(env),now}));
  const auditLog=dependencies?.auditLog??createAuditLog({store:auditStore});
  const auditAiRunDenial=async({purpose,reason})=>{
   auditLog.record({eventType:'ai_run_denied',accountId:owner.tenantId,metadata:{purpose,reason}});
   await auditStore?.flush?.();
  };
  const proofs=dependencies?.proofs??createOwnerCommunitySessionProof({db:env.BETA_PROOF_DB,requestUser:createProviderHttp({fetchImpl:betaReadOnlyFetch(fetchImpl),redactTransportErrors:true}),now});
  const proof=await proofs.authorizeCommunity(credentials,owner);
  const contextConsent=await assertOwnerBetaContextConsent(env.BETA_PROOF_DB,{...owner,...proof},null,now);
  const settings=dependencies?.settings??createLunaSettings({store:stores.settingsStore,assertOwner:()=>{},now});
  const runtime=await settings.runtime(owner);
  const guides=dependencies?.knowledge?null:createGuideService({store:stores.guideStore,assertOwner:()=>{},now,textOnly:true});
  const knowledge=dependencies?.knowledge??createKnowledgeService({store:stores.knowledgeStore,assertOwner:()=>{},now,textOnly:true,readGuidePolicies:(s,r)=>guides.policies(s,r)});
  const snapshot=await knowledge.snapshot(owner),knowledgeGuard=await knowledge.assertSnapshot(owner,snapshot);
  let ticket;
  let aiMeter = null;
  const current=async()=>{
   await stores.assertOwner(owner);await proofs.assertCurrentCommunity(proof,owner);await assertOwnerBetaContextConsent(env.BETA_PROOF_DB,{...owner,...proof},contextConsent.revision,now);await settings.runtime(owner,runtime.revision);await knowledge.assertSnapshot(owner,snapshot);
   if(ticket)await context.assertTicket(credentials,owner,ticket.ticketId);
  };
  try {
   await current();
   const planRow=await db.prepare('SELECT a.plan_id,s.status AS subscription_status FROM accounts a LEFT JOIN subscriptions s ON s.account_id=a.id WHERE a.id=? AND a.status=\'active\'').bind(owner.tenantId).first();
   const planId=planRow?effectivePlanId(planRow.plan_id,planRow.subscription_status):null;
   const plan=getPlanDefinition(planId);
   const maxRuns=Number.isSafeInteger(plan?.limits?.monthlyAiRuns)&&plan.limits.monthlyAiRuns>0?plan.limits.monthlyAiRuns:planId==='pilot'?supportPilotForTenant(owner.tenantId).maxRuns:null;
   if(!maxRuns)throw communityFailure('AI_RUN_PLAN_LIMIT_UNAVAILABLE',503);
   const aiLedger=dependencies?.aiRunLedger??createD1AiRunLedger({db,now});
   aiMeter=createMeteredAiRun({ledger:aiLedger,tenantId:owner.tenantId,maxRuns,idempotencyKey:raw.idempotencyKey,purpose:'community_generation',provider:'openai-responses',fundingMode:'byok',onDenied:auditAiRunDenial,beforeFetch:current,fetchImpl});
   // Enforce the monthly cap before claiming a beta ticket or the legacy
   // cumulative support budget. Release the reservation if a later gate fails
   // before provider dispatch.
   await aiMeter.reserve();
   await current();ticket=await context.claim(credentials,owner,raw);
   if(!exact(ticket,['ticketId','packet','betaAccountId','job','proof'])||!/^[a-f0-9-]{36}$/.test(ticket.ticketId)||ticket.betaAccountId!==proof.betaAccountId||ticket.proof.sessionId!==proof.sessionId||ticket.proof.sessionUpdatedAt!==proof.sessionUpdatedAt||ticket.proof.acceptanceRevision!==proof.acceptanceRevision||ticket.job.row.job_id!==raw.jobId||ticket.job.row.tenant_id!==owner.tenantId||ticket.packet.purpose!=='community_generation')throw communityFailure('COMMUNITY_GENERATION_TICKET_CHANGED',409);
   await current();
   const budget=dependencies?.budget??createD1CommunityGenerationBudget({db,storageKey:storageKeyFromEnv(env),now,assertCanonicalOwner:async s=>{await stores.assertOwner(s);await current();},
    reservationFence:async()=>({sql:"EXISTS(SELECT 1 FROM accounts a JOIN organizations o ON o.account_id=a.id JOIN organization_members m ON m.organization_id=o.id AND m.account_id=a.id WHERE a.id=? AND a.status='active' AND a.unetwork_subject=? AND m.subject_id=a.unetwork_subject AND m.wallet_address=a.wallet_address AND m.role='owner' AND EXISTS(SELECT 1 FROM support_ai_settings WHERE tenant_id=a.id AND subject_id=a.unetwork_subject AND revision=?) AND (SELECT revision FROM luna_knowledge WHERE tenant_id=a.id) IS ?)",bindings:[owner.tenantId,owner.subjectId,runtime.revision,knowledgeGuard.revision]})});
   const reservation=await budget.reserve(owner,ticket.job,raw.idempotencyKey);await current();
   await aiMeter.dispatch();
   const provider=dependencies?.provider??createCommunityResponsesProvider({apiKey:runtime.apiKey,fetchImpl:aiMeter.fetchImpl,beforeCall:current});
   const draft=await provider.generate(structuredClone(ticket.packet));
   if(!validateCommunityGeneratedDraft(draft,ticket.packet))throw communityFailure('COMMUNITY_GENERATION_UNSAFE',409);
   await current();const review=await provider.review(structuredClone({...ticket.packet,draft}));
   if(!exact(review,['approved','toneAccepted','bodyHash'])||review.approved!==true||review.toneAccepted!==true||review.bodyHash!==hash(draft.customerDraft))throw communityFailure('COMMUNITY_GENERATION_REVIEW_FAILED',409);
   await aiMeter.settle('succeeded');
   await current();const result=await context.complete(credentials,owner,ticket.ticketId,{draft,review,reservationId:reservation.reservationId});await currentAfterCompletion();return result;
  }catch(error){if(aiMeter)try{if(aiMeter.phase==='reserved')await aiMeter.release();else await aiMeter.fail();}catch{/* Dispatched receipt remains counted; release can only affect an undispatched reservation. */}if(ticket)try{await context.fail(credentials,owner,ticket.ticketId);}catch{/* Conservative receipt remains claimed/uncertain. No resend or refund. */}throw error;}
  async function currentAfterCompletion(){await stores.assertOwner(owner);await proofs.assertCurrentCommunity(proof,owner);await assertOwnerBetaContextConsent(env.BETA_PROOF_DB,{...owner,...proof},contextConsent.revision,now);await settings.runtime(owner,runtime.revision);await knowledge.assertSnapshot(owner,snapshot);}
 }
 return Object.freeze({generate});
}

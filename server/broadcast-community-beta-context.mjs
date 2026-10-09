import { assertOwnerBetaContextConsent, ownerBetaContextConsentFence } from './owner-beta-context-consent.mjs';
import { communityGenerationContext } from './community-context-window.mjs';
import { createHash } from 'node:crypto';
import { createOwnerCommunitySessionProof } from './owner-community-session-proof.mjs';
import { assertOwnerBetaTesting } from './owner-beta-testing.mjs';
import { createProviderHttp } from './provider-http.mjs';
import { betaReadOnlyFetch,assertBetaSafety } from './beta-policy.mjs';
import { createLiveData } from './live-data.mjs';
import { createKnowledgeService,retrieveKnowledge } from './luna-knowledge.mjs';
import { createGuideService } from './luna-guides.mjs';
import { createD1KnowledgeStore } from './storage/d1-luna-knowledge.mjs';
import { createD1GuideStore } from './storage/d1-luna-guides.mjs';
import { createD1BroadcastCommunityStore } from './storage/d1-broadcast-community-store.mjs';
import { createCommunitySupportState } from './storage/d1-community-support-state.mjs';
import { createD1CommunityTickets } from './storage/d1-community-tickets.mjs';
import { createBroadcastCommunity } from './broadcast-community.mjs';
import { createCommunityKnowledge } from './broadcast-community-knowledge.mjs';
import { COMMUNITY_GENERATION_ACCEPTED,validateCommunityGeneratedDraft } from './broadcast-community-drafting.mjs';
import { communityFailure } from './broadcast-community-policy.mjs';
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const exact=(v,k)=>v&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===[...k].sort().join(',');
/** Beta alone decrypts its job/knowledge/ticket. All packet fields are loaded
 * here, never accepted from the browser or production caller. */
export function createCommunityBetaContext({env,now=Date.now,fetchImpl=fetch,accepted=COMMUNITY_GENERATION_ACCEPTED,dependencies}={}) {
 async function access(credentials,owner) {
  if(!accepted||env.OWNER_COMMUNITY_GENERATION!=='1'||env.OWNER_BETA_CONTEXT_72H_ENABLED!=='1')throw communityFailure('COMMUNITY_GENERATION_NOT_ACTIVATED',409);
  if(env.NODEHUB_RELEASE_CHANNEL!=='beta')throw communityFailure('COMMUNITY_OWNER_REQUIRED',403);
  assertBetaSafety(env);
  const db=typeof env.DB.withSession==='function'?env.DB.withSession('first-primary'):env.DB;
  const request=createProviderHttp({fetchImpl:betaReadOnlyFetch(fetchImpl),redactTransportErrors:true});
  const proofs=dependencies?.proofs??createOwnerCommunitySessionProof({db,requestUser:request,now});
  const proof=await proofs.authorizeCommunity(credentials,owner);
  const consentProof={...owner,...proof};
  const contextConsent=await assertOwnerBetaContextConsent(db,consentProof,null,now);
  const testing=await assertOwnerBetaTesting(db,proof.betaAccountId,null,now);
  const session={tenantId:proof.betaAccountId,subjectId:owner.subjectId,walletAddress:owner.walletAddress,accessToken:credentials.accessToken};
  const current=async()=>{await proofs.assertCurrentCommunity(proof,owner);await assertOwnerBetaContextConsent(db,consentProof,contextConsent.revision,now);await assertOwnerBetaTesting(db,proof.betaAccountId,testing.revision,now);};
  const assertOwner=s=>{if(s.tenantId!==session.tenantId||s.subjectId!==session.subjectId)throw communityFailure('COMMUNITY_OWNER_REQUIRED',403);};
  const store=dependencies?.store??createD1BroadcastCommunityStore({db,storageKey:env.NODEHUB_STORAGE_KEY,now});
  const guides=createGuideService({store:createD1GuideStore({db,storageKey:env.NODEHUB_STORAGE_KEY}),assertOwner,now,textOnly:true});
  const service=createKnowledgeService({store:createD1KnowledgeStore({db,storageKey:env.NODEHUB_STORAGE_KEY}),assertOwner,now,textOnly:true,readGuidePolicies:(s,r)=>guides.policies(s,r)});
  const knowledge=dependencies?.knowledge??createCommunityKnowledge({service,retrieve:retrieveKnowledge});
  const live=createLiveData({request});
  const community=dependencies?.community??createBroadcastCommunity({store,knowledge,assertOwner,now,generationConsent:async(_session,generation)=>{if(generation.contextConsentRevision!==contextConsent.revision||generation.contextConsentAcceptanceRevision!==proof.acceptanceRevision)throw communityFailure("OWNER_BETA_CONTEXT_CONSENT_CHANGED",409);await current();},defaultEnabledTenantId:session.tenantId,
   loadTarget:live.readOwnedMessagingTarget,loadConversation:live.readMessagingConversation,
   loadSupportState:createCommunitySupportState({db})});
  const tickets=createD1CommunityTickets({db,storageKey:env.NODEHUB_STORAGE_KEY,now});
  const fence={sql:"EXISTS(SELECT 1 FROM sessions s JOIN accounts a ON a.id=s.account_id JOIN account_acceptance c ON c.account_id=s.account_id AND c.subject_id=s.unetwork_subject JOIN owner_beta_testing t ON t.beta_account_id=s.account_id WHERE s.id=? AND s.account_id=? AND s.unetwork_subject=? AND lower(s.wallet_address)=? AND s.origin='https://beta.unetworknodes.io' AND s.updated_at=? AND s.expires_at>? AND s.access_expires_at>? AND a.status='active' AND a.unetwork_subject=s.unetwork_subject AND a.wallet_address=lower(s.wallet_address) AND c.revision=? AND t.revision=? AND t.enabled=1 AND t.expires_at>?)",bindings:[proof.sessionId,session.tenantId,owner.subjectId,owner.walletAddress,proof.sessionUpdatedAt,now(),now()+30000,proof.acceptanceRevision,testing.revision,now()]};
  const consentFence=ownerBetaContextConsentFence(consentProof,contextConsent.revision,now);
  const completeFence={sql:`${fence.sql} AND ${consentFence.sql}`,bindings:[...fence.bindings,...consentFence.bindings]};
  return {proof,testing,contextConsent,session,current,store,knowledge,community,tickets,fence:completeFence};
 }
 async function checked(credentials,owner,ticketId) {
  const c=await access(credentials,owner),ticket=await c.tickets.load(c.session.tenantId,ticketId);
  if(!ticket||ticket.row.state!=='claimed'||ticket.row.expires_at<=now()||ticket.value.sessionId!==c.proof.sessionId||ticket.value.sessionUpdatedAt!==c.proof.sessionUpdatedAt||ticket.value.acceptanceRevision!==c.proof.acceptanceRevision||ticket.value.testingRevision!==c.testing.revision||ticket.value.contextConsentRevision!==c.contextConsent.revision)throw communityFailure('COMMUNITY_GENERATION_TICKET_CHANGED',409);
  const job=await c.store.loadJob(c.session.tenantId,ticket.row.job_id);
  if(job?.row.revision!==ticket.value.jobRevision)throw communityFailure('COMMUNITY_STATE_CHANGED',409);
  const snap=await c.community.draftingCheck(c.session,job);
  if(hash(communityGenerationContext(snap.messages,now()).messages)!==ticket.value.contextHash)throw communityFailure('COMMUNITY_RECHECK_REQUIRED',409);
  await c.knowledge.assertCurrent(c.session,job.value.knowledgeEvidence);await c.current();
  return {...c,ticket,job};
 }
 async function claim(credentials,owner,raw) {
  if(!exact(raw,['jobId','revision','idempotencyKey'])||!/^[a-f0-9]{64}$/.test(raw.jobId??'')||typeof raw.idempotencyKey!=='string'||!/^[A-Za-z0-9_-]{1,160}$/.test(raw.idempotencyKey))throw communityFailure('COMMUNITY_GENERATION_INVALID');
  const c=await access(credentials,owner);let job=await c.store.loadJob(c.session.tenantId,raw.jobId);
  if(!job?.value||job.row.revision!==raw.revision||job.value.generation)throw communityFailure('COMMUNITY_STATE_CHANGED',409);
  const snap=await c.community.draftingCheck(c.session,job),recent=communityGenerationContext(snap.messages,now()).messages,knowledge=await c.knowledge.draftingContext(c.session,recent,job.value.knowledgeEvidence);
  const packet={purpose:'community_generation',contextHours:72,category:job.value.category,tone:snap.policyValue.tone,policies:knowledge.policies,
   transcript:recent.map(m=>({id:m.id,body:m.body,isMine:m.isMine,at:m.at})),activity:{source:'conversation',deviceState:'unknown',rewardState:'unknown'}};
  if(new TextEncoder().encode(JSON.stringify(packet)).byteLength>64000)throw communityFailure('COMMUNITY_GENERATION_INPUT_TOO_LARGE',409);
  job=await c.store.claimReview(job);
  const ticket=await c.tickets.claim(c.session.tenantId,job,{sessionId:c.proof.sessionId,sessionUpdatedAt:c.proof.sessionUpdatedAt,acceptanceRevision:c.proof.acceptanceRevision,
   testingRevision:c.testing.revision,contextConsentRevision:c.contextConsent.revision,jobRevision:job.row.revision,requestedKey:raw.idempotencyKey,contextHash:hash(recent),packet},c.fence);
  await checked(credentials,owner,ticket.row.ticket_id);
  return {ticketId:ticket.row.ticket_id,packet,betaAccountId:c.session.tenantId,job:{row:{tenant_id:owner.tenantId,job_id:job.row.job_id,revision:job.row.revision,policy_revision:job.row.policy_revision,contact_revision:job.row.contact_revision},value:{conversationId:job.value.conversationId,licenseId:job.value.licenseId,messagesHash:job.value.messagesHash,knowledgeEvidence:job.value.knowledgeEvidence}},proof:{sessionId:c.proof.sessionId,sessionUpdatedAt:c.proof.sessionUpdatedAt,acceptanceRevision:c.proof.acceptanceRevision,testingRevision:c.testing.revision}};
 }
 async function assertTicket(credentials,owner,id){await checked(credentials,owner,id);return {current:true};}
 async function complete(credentials,owner,id,result) {
  const c=await checked(credentials,owner,id),packet=c.ticket.value.packet;
  if(!exact(result,['draft','review','reservationId'])||!validateCommunityGeneratedDraft(result.draft,packet)||!exact(result.review,['approved','toneAccepted','bodyHash'])||result.review.approved!==true||result.review.toneAccepted!==true||result.review.bodyHash!==hash(result.draft.customerDraft)||!/^[a-f0-9-]{36}$/.test(result.reservationId))throw communityFailure('COMMUNITY_GENERATION_UNSAFE',409);
  const guard=await c.knowledge.assertCurrent(c.session,c.job.value.knowledgeEvidence);
  c.job.value={...c.job.value,body:result.draft.customerDraft,generation:{purpose:'community_generation',state:'reviewed',contextConsentRevision:c.contextConsent.revision,contextConsentAcceptanceRevision:c.proof.acceptanceRevision,reservationId:result.reservationId,bodyHash:hash(result.draft.customerDraft),contextHours:72,contextHash:c.ticket.value.contextHash,tone:packet.tone,policyRevision:c.job.row.policy_revision,messagesHash:c.job.value.messagesHash,snapshotId:c.job.value.knowledgeEvidence.snapshotId}};
  const landed=await c.store.transition(c.job,'review',{bindCurrent:true,knowledgeGuard:guard,communityContextFence:c.fence});
  await c.tickets.finish(c.ticket,'completed',{jobRevision:landed.row.revision,reservationId:result.reservationId});await c.current();
  return (await c.community.status(c.session)).jobs.find(j=>j.jobId===landed.row.job_id);
 }
 async function fail(credentials,owner,id) {
  const c=await access(credentials,owner),ticket=await c.tickets.load(c.session.tenantId,id);
  if(!ticket||ticket.row.state!=='claimed')return {failed:true};
  const job=await c.store.loadJob(c.session.tenantId,ticket.row.job_id);
  if(job?.row.revision===ticket.value.jobRevision){job.value={...job.value,body:null,reason:'COMMUNITY_GENERATION_FAILED'};await c.store.transition(job,'suppressed');}
  await c.tickets.finish(ticket,'failed',{reason:'COMMUNITY_GENERATION_FAILED'});return {failed:true};
 }
 return Object.freeze({claim,assertTicket,complete,fail});
}

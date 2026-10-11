import { createHash, randomUUID } from 'node:crypto';
import { createDurableLicenseMessaging, HOSTED_MESSAGING_CONTRACT } from './durable-license-messaging.mjs';
import { COMMUNITY_TEMPLATES, communityFailure, communityLocalTime } from './broadcast-community-policy.mjs';

// Review approval, environment flags and planning cannot authorize outreach.
// Release acceptance AND a separate finite job/recipient/category activation
// are required. Production always passes this false source-controlled gate.
export const COMMUNITY_DELIVERY_ACCEPTED = false;
export const COMMUNITY_DELIVERY_CONTRACT = Object.freeze({id:'broadcast.community-single-thread.v1',
  transport:HOSTED_MESSAGING_CONTRACT.id,providerIdempotency:false,liveAccepted:false});
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const hex = v => typeof v==='string' && /^[a-f0-9]{64}$/.test(v);
const terminal = new Set(['verified','suppressed','rejected']);

/** Internal queue processor; owner HTTP controls prepare disabled scopes only.
 * All sends use the existing owned single-thread outbox and its at-most-once
 * POST/readback protocol. A mass-send contract is not needed or enabled. */
export function createCommunityDelivery({store,community,outbox,requireTenantSession,assertTenantSession,assertOwner,
  sessionProof,readOwnedMessagingTarget,readMessagingConversation,request,sendQueue,executor=null,accepted=false,now=Date.now}={}) {
  if (accepted && typeof sessionProof!=='function') throw communityFailure('COMMUNITY_SESSION_FENCE_REQUIRED',503);
  const owner=s=>{assertOwner(s);assertTenantSession(s.tenantId,s);};
  async function activation(session,job,expectedRevision=null) {
    owner(session);
    const record=await store.loadRecord(session.tenantId,'policy','activation'),a=record.value;
    if (!a || a.tenantId!==session.tenantId || a.subjectId!==session.subjectId || a.enabled!==true || a.startsAt>now() || a.expiresAt<=now()
      || (expectedRevision && record.revision!==expectedRevision) || !a.jobIds.includes(job.row.job_id)
      || !a.recipientHashes.includes(job.row.recipient_hash) || !a.categories.includes(job.value.category)) throw communityFailure('COMMUNITY_ACTIVATION_REQUIRED',409);
    if(executor?.enabled) {
      const bound=a.approvals?.find(v=>v.jobId===job.row.job_id);
      if(session.tenantId!==executor.tenantId || a.executorId!==executor.id || a.sessionBinding!==digest(['community-executor-session-v1',sessionProof(session).id])
        || !bound || bound.bodyHash!==digest(job.value.body) || bound.recipientHash!==job.row.recipient_hash || bound.category!==job.value.category
        || job.row.state==='approved' && bound.revision!==job.row.revision)throw communityFailure('COMMUNITY_ACTIVATION_REQUIRED',409);
    }
    return record;
  }
  // Preparation is deliberately not exposed by BFF. A later explicitly
  // approved operator activation can use this finite, strict internal API.
  async function prepareActivation(session,raw,revision=null,{assertSession=()=>owner(session),extra={},persist=null}={}) {
    owner(session);
    const keys=['jobIds','recipientHashes','categories','startsAt','expiresAt','dailyLimit','cumulativeLimit','enabled'];
    if (!raw || Object.keys(raw).sort().join(',')!==keys.sort().join(',') || typeof raw.enabled!=='boolean'
      || !Array.isArray(raw.jobIds) || !raw.jobIds.length || raw.jobIds.length>25 || !raw.jobIds.every(hex) || new Set(raw.jobIds).size!==raw.jobIds.length
      || !Array.isArray(raw.recipientHashes) || !raw.recipientHashes.length || raw.recipientHashes.length>25 || !raw.recipientHashes.every(hex)
      || !Array.isArray(raw.categories) || !raw.categories.length || raw.categories.some(c=>!Object.hasOwn(COMMUNITY_TEMPLATES,c))
      || !Number.isSafeInteger(raw.startsAt) || raw.startsAt<now() || !Number.isSafeInteger(raw.expiresAt) || raw.expiresAt<=raw.startsAt || raw.expiresAt>now()+86400000
      || !Number.isSafeInteger(raw.dailyLimit) || raw.dailyLimit<1 || raw.dailyLimit>25 || !Number.isSafeInteger(raw.cumulativeLimit) || raw.cumulativeLimit<1 || raw.cumulativeLimit>25) throw communityFailure('COMMUNITY_ACTIVATION_INVALID');
    for (const id of raw.jobIds) {
      const job=await store.loadJob(session.tenantId,id);
      if (!job?.value || job.row.state!=='approved' || !raw.recipientHashes.includes(job.row.recipient_hash) || !raw.categories.includes(job.value.category)) throw communityFailure('COMMUNITY_ACTIVATION_INVALID');
    }
    assertSession();owner(session);
    const value={...extra,...raw,activationId:randomUUID(),tenantId:session.tenantId,subjectId:session.subjectId};
    return persist ? persist(value) : store.saveRecord(session.tenantId,'policy','activation',revision,value);
  }
  // Control-plane preparation never grants executor authority. Beta provider
  // transport remains read-only, even when a finite scope is recorded.
  async function controlStatus(session) {
    owner(session);
    if(!store)throw communityFailure('COMMUNITY_STORAGE_UNAVAILABLE',503);
    const record=await store.loadRecord(session.tenantId,'policy','activation'),a=record.value;
    if (a && (a.tenantId!==session.tenantId || a.subjectId!==session.subjectId)) throw communityFailure('COMMUNITY_OWNER_REQUIRED',403);
    const connected=accepted && executor?.enabled===true && session.tenantId===executor.tenantId;
    const bound=connected && a?.executorId===executor.id && a.sessionBinding===digest(['community-executor-session-v1',sessionProof(session).id]);
    const settings=connected && a?.enabled?await community.controls(session):null;
    const blocked=settings && (!settings.policy.enabled || settings.policy.paused || settings.killSwitch || settings.revision!==a.policyRevision);
    const state=!a?'empty':a.expiresAt<=now()?'expired':a.preparationPaused?'paused':a.enabled ? bound ? blocked?'blocked':a.startsAt>now()?'scheduled':'active' : 'executor_authority_unverified' : 'prepared';
    return {revision:record.revision,state,executorConnected:Boolean(connected),liveDispatchEnabled:state==='active',
      reason:connected?'COMMUNITY_FINITE_OWNER_AUTHORITY_REQUIRED':'COMMUNITY_EXECUTOR_NOT_CONNECTED',
      scope:a?{jobIds:a.jobIds,startsAt:a.startsAt,expiresAt:a.expiresAt,dailyLimit:a.dailyLimit,cumulativeLimit:a.cumulativeLimit}:null};
  }
  async function control(session,body,{assertSession=()=>owner(session)}={}) {
    owner(session);
    if(!store)throw communityFailure('COMMUNITY_STORAGE_UNAVAILABLE',503);
    if (!body || typeof body!=='object' || !['prepare','pause','activate'].includes(body.action)) throw communityFailure('COMMUNITY_ACTIVATION_INVALID');
    const keys=body.action==='pause'?['action','revision']:body.action==='activate'?['action','revision','acknowledgement']:['action','revision','jobIds','startsAt','expiresAt','dailyLimit','cumulativeLimit'];
    if(Object.keys(body).sort().join(',')!==keys.sort().join(',') || !(body.revision===null || typeof body.revision==='string' && /^[a-f0-9-]{36}$/.test(body.revision))) throw communityFailure('COMMUNITY_ACTIVATION_INVALID');
    const record=await store.loadRecord(session.tenantId,'policy','activation');
    if(record.revision!==body.revision)throw communityFailure('COMMUNITY_STATE_CHANGED',409);
    if(record.value && (record.value.subjectId!==session.subjectId || record.value.tenantId!==session.tenantId))throw communityFailure('COMMUNITY_OWNER_REQUIRED',403);
    if(body.action==='pause') {
      if(!record.value)throw communityFailure('COMMUNITY_ACTIVATION_REQUIRED',409);
      assertSession();owner(session);
      await store.saveRecord(session.tenantId,'policy','activation',body.revision,{...record.value,enabled:false,preparationPaused:true});
    } else if(body.action==='activate') {
      if(!accepted || !executor?.enabled || session.tenantId!==executor.tenantId)throw communityFailure('COMMUNITY_EXECUTOR_REQUIRED',503);
      if(body.acknowledgement!=='exact-reviewed-scope-v1')throw communityFailure('COMMUNITY_ACTIVATION_ACK_REQUIRED',400);
      const a=record.value;
      if(!a || a.enabled || a.preparationPaused || a.executorId!==executor.id || a.expiresAt<=now() || !Array.isArray(a.approvals) || !a.approvals.length)throw communityFailure('COMMUNITY_ACTIVATION_REQUIRED',409);
      const settings=await community.controls(session);
      if(settings.revision!==a.policyRevision || !settings.policy.enabled || settings.policy.paused || settings.killSwitch)throw communityFailure('COMMUNITY_RECHECK_REQUIRED',409);
      for(const approval of a.approvals){
        const job=await store.loadJob(session.tenantId,approval.jobId);
        if(!job || job.row.state!=='approved' || job.row.revision!==approval.revision || digest(job.value.body)!==approval.bodyHash)throw communityFailure('COMMUNITY_RECHECK_REQUIRED',409);
        await community.deliveryCheck(session,job);
      }
      assertSession();owner(session);
      const proof=sessionProof(session);
      await store.saveActivation(session,body.revision,{...a,enabled:true,sessionBinding:digest(['community-executor-session-v1',proof.id])},
        {sessionProof:proof,policyRevision:a.policyRevision,approvals:a.approvals});
    } else {
      if(!Array.isArray(body.jobIds) || !body.jobIds.length || body.jobIds.length>25 || !body.jobIds.every(hex) || new Set(body.jobIds).size!==body.jobIds.length)throw communityFailure('COMMUNITY_ACTIVATION_INVALID');
      const jobs=[];
      for(const id of body.jobIds){const job=await store.loadJob(session.tenantId,id);if(!job?.value || job.row.state!=='approved')throw communityFailure('COMMUNITY_ACTIVATION_INVALID');jobs.push(job);}
      const scoped=accepted && executor?.enabled && session.tenantId===executor.tenantId;
      const settings=scoped?await community.controls(session):null;
      const approvals=jobs.map(j=>({jobId:j.row.job_id,revision:j.row.revision,bodyHash:digest(j.value.body),recipientHash:j.row.recipient_hash,category:j.value.category}));
      const extra=scoped?{executorId:executor.id,policyRevision:settings.revision,approvals}:{};
      assertSession();owner(session);
      await prepareActivation(session,{enabled:false,jobIds:body.jobIds,recipientHashes:[...new Set(jobs.map(j=>j.row.recipient_hash))],categories:[...new Set(jobs.map(j=>j.value.category))],
        startsAt:body.startsAt,expiresAt:body.expiresAt,dailyLimit:body.dailyLimit,cumulativeLimit:body.cumulativeLimit},body.revision,{assertSession,extra,
        persist:scoped?value=>store.saveActivation(session,body.revision,value,{sessionProof:sessionProof(session),policyRevision:settings.revision,approvals}):null});
    }
    assertSession();return controlStatus(session);
  }

  async function scheduleTenant(session) {
    if (!accepted || !store || !sendQueue || executor?.enabled && session.tenantId!==executor.tenantId) return {queued:0};
    owner(session);
    const configured=await store.loadRecord(session.tenantId,'policy','activation');
    const cursor=await store.loadRecord(session.tenantId,'plan','delivery-cursor');
    const job=await store.deliveryCandidate(session.tenantId,configured.value?.jobIds??[],cursor.value?.after??'');
    if (!job) return {queued:0};
    const advance=()=>store.saveRecord(session.tenantId,'plan','delivery-cursor',cursor.revision,{after:job.row.job_id});
    if (job.row.state==='approved') {
      try {await activation(session,job);const settings=await community.controls(session);if (!settings.policy.enabled || settings.policy.paused || settings.killSwitch) {await advance();return {queued:0};}}
      catch(error){if(error.code==='COMMUNITY_ACTIVATION_REQUIRED'){await advance();return{queued:0};}throw error;}
    }
    await sendQueue({workId:'work-community-delivery-'+job.row.job_id});await advance();return {queued:1};
  }
  async function recordReceipt(session,job,result) {
    const current=await store.loadJob(session.tenantId,job.row.job_id);
    if (current.row.state==='verified') return {state:'completed',delivery:'verified'};
    if (!['dispatching','unconfirmed'].includes(current.row.state)) throw communityFailure('COMMUNITY_STATE_CHANGED',409);
    const contact=await store.loadRecord(session.tenantId,'contact',current.row.recipient_hash);
    const at=Date.parse(result.sentAt);
    if (!Number.isFinite(at) || at>now() || typeof result.messageId!=='string') throw communityFailure('COMMUNITY_RECEIPT_INVALID',502);
    await store.saveRecord(session.tenantId,'contact',current.row.recipient_hash,contact.revision,{...contact.value,
      lastContactAt:Math.max(contact.value?.lastContactAt??0,at),lastCommunityAt:at,
      ...(current.value.category==='useful_followup'?{followupAfter:result.messageId}:{}),
      ...(contact.value?.deliveryJobId===current.row.job_id?{deliveryLeaseUntil:0}:{} )});
    current.value={...current.value,receipt:{messageId:result.messageId,sentAt:result.sentAt},reason:'DELIVERY_VERIFIED'};
    await store.transition(current,'verified');return {state:'completed',delivery:'verified'};
  }
  async function process(workId) {
    if (!accepted || !store || !outbox) return {state:'disabled'};
    if (typeof workId!=='string' || !/^work-community-delivery-[a-f0-9]{64}$/.test(workId)) throw communityFailure('COMMUNITY_WORK_INVALID');
    let job=await store.findDelivery(workId.slice('work-community-delivery-'.length));
    if (!job || executor?.enabled && job.row.tenant_id!==executor.tenantId || terminal.has(job.row.state)) return {state:'completed'};
    if (job.row.state==='review') return {state:'completed'};
    if (job.row.lease_until>now()) return {state:'busy'};
    if(executor?.enabled){const configured=await store.loadRecord(job.row.tenant_id,'policy','activation');if(configured.value?.executorId!==executor.id)return{state:'disabled'};}
    const session=await requireTenantSession(job.row.tenant_id);owner(session);
    const sessionHash=digest(['community-outbox-v1',session.tenantId,session.subjectId,job.row.job_id]);
    let claimedContact=null;
    const messaging=createDurableLicenseMessaging({outbox,now,readOwnedMessagingTarget,readMessagingConversation,request,
      sessions:{requireSession:async()=>{const s=await requireTenantSession(session.tenantId);if(s!==session)throw communityFailure('PROVIDER_SESSION_UNAVAILABLE',503);return s;},
        assertCurrentSession:()=>owner(session),confirmationSessionKey:()=>sessionHash},
      onContactClaim:async()=>{
        const active=await activation(session,job,job.value.delivery.activationRevision);
        const fresh=await community.deliveryCheck(session,job);
        const settings=await community.controls(session);
        await store.reserveDelivery(job,active,communityLocalTime(now(),settings.policy.timezone).dayKey,settings.policy);
        claimedContact=await store.claimDeliveryContact(job,fresh.contact,active);
      },
      beforeDispatch:async()=>{
        // Last asynchronous checks before the sole provider POST: settings,
        // mute/STOP, support, incoming activity, evidence and activation.
        const fresh=await community.deliveryCheck(session,job,{claimedContactRevision:claimedContact?.revision});
        const active=await activation(session,job,job.value.delivery.activationRevision);
        if (await requireTenantSession(session.tenantId)!==session) throw communityFailure('PROVIDER_SESSION_UNAVAILABLE',503);
        job=await store.fenceDelivery(job,claimedContact?.revision,job.value.delivery.activationRevision,sessionProof(session),session.subjectId,fresh.knowledgeGuard);
        community.assertDeliveryClock(fresh,job);
        if (active.value.startsAt>now() || active.value.expiresAt<=now()) throw communityFailure('COMMUNITY_ACTIVATION_REQUIRED',409);
        owner(session);
      }});
    try {
      if (job.row.state==='approved') {
        const active=await activation(session,job);
        const fresh=await community.deliveryCheck(session,job);
        job=await store.transition(job,'approved',{leaseUntil:now()+60000,bindCurrent:true});
        const preview=await messaging.preview({}, {licenseId:job.value.licenseId,page:1,body:job.value.body});
        job.value={...job.value,delivery:{confirmationId:preview.confirmationId,activationRevision:active.revision,priorContactAt:fresh.contact.value.lastContactAt}};
        job=await store.transition(job,'dispatching',{leaseUntil:now()+60000,bindCurrent:true});
      } else if (job.row.state==='dispatching' || job.row.state==='unconfirmed') {
        // Inspect the persisted outbox. A preview is certainly unsent; an
        // uncertain/claimed attempt permits readback only, never another POST.
        const receipt=job.value.delivery?.confirmationId?await outbox.load(job.value.delivery.confirmationId,session,sessionHash):null;
        if (!receipt) return {state:'retry',delaySeconds:3600,delivery:'unconfirmed'};
        if (receipt.row.state==='rejected') {
          job.value={...job.value,reason:'DELIVERY_REJECTED',body:null};await store.transition(job,'suppressed');return {state:'completed',delivery:'suppressed'};
        }
        if (receipt.row.state==='preview') {
          await activation(session,job,job.value.delivery.activationRevision);
          await community.deliveryCheck(session,job);
        }
        job=await store.transition(job,job.row.state,{leaseUntil:now()+60000});
      }
      const result=await messaging.confirm({}, {confirmationId:job.value.delivery.confirmationId});
      if (result.state==='verified') return await recordReceipt(session,job,result);
      job.value={...job.value,reason:'OUTBOX_DELIVERY_UNCONFIRMED'};
      await store.transition(job,'unconfirmed');return {state:'retry',delaySeconds:300,delivery:'unconfirmed'};
    } catch(error) {
      // Never turn a possibly committed outbox into a fresh attempt. Durable
      // readback is also safe after activation expiry, owner pause or mute.
      const current=await store.loadJob(session.tenantId,job.row.job_id);
      if (!current || terminal.has(current.row.state)) return {state:'completed'};
      if (current.row.revision!==job.row.revision) return {state:'busy'};
      const receipt=current.value.delivery?.confirmationId?await outbox.load(current.value.delivery.confirmationId,session,sessionHash):null;
      if (receipt && ['dispatching','unconfirmed','verified'].includes(receipt.row.state)) {
        if(current.row.lease_until>now())return{state:'retry',delaySeconds:60,delivery:'unconfirmed'};
        await store.transition(current,'unconfirmed');return {state:'retry',delaySeconds:300,delivery:'unconfirmed'};
      }
      if (receipt?.row.state==='rejected') {
        current.value={...current.value,reason:error.code??'COMMUNITY_RECHECK_REQUIRED',body:null};
        await store.transition(current,'suppressed');return {state:'completed',delivery:'suppressed'};
      }
      if (error.code==='COMMUNITY_STATE_CHANGED' || error.code==='MESSAGING_CONFIRMATION_CHANGED') return {state:'busy'};
      current.value={...current.value,reason:error.code??'COMMUNITY_DELIVERY_FAILED',body:null};
      await store.transition(current,'suppressed');return {state:'completed',delivery:'suppressed'};
    }
  }
  return Object.freeze({prepareActivation,controlStatus,control,scheduleTenant,process});
}

import { validateCommunityBroadcast, renderCommunityBroadcast } from './community-broadcast-template.mjs';
import { communityGenerationContext } from './community-context-window.mjs';
import { createHash } from 'node:crypto';
import { COMMUNITY_DEFAULTS, communityTemplates, effectiveCommunityPolicy, COMMUNITY_KNOWLEDGE_VERSION, communityEligibility, communityFailure, communityId, communityLocalTime, communityStopRequested, validateCommunityPolicy } from './broadcast-community-policy.mjs';
import { createCommunityKnowledge } from './broadcast-community-knowledge.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const approvedBody = (job, policy, target) => policy.broadcast?.category === job.value.category
  ? !job.value.generation && job.value.broadcastTemplateHash === hash(policy.broadcast) && job.value.body === renderCommunityBroadcast(policy.broadcast,target)
  : !job.value.broadcastTemplateHash && (job.value.body === communityTemplates(policy)[job.value.category]
  || (job.value.generation?.purpose === 'community_generation' && job.value.generation.state === 'reviewed' && typeof job.value.generation.reservationId === 'string' && job.value.generation.bodyHash === hash(job.value.body)
    && job.value.generation.messagesHash === job.value.messagesHash && job.value.generation.policyRevision === job.row.policy_revision
    && job.value.generation.tone === policy.tone && job.value.generation.snapshotId === job.value.knowledgeEvidence?.snapshotId));
const exact = (body, keys) => {
  if (!body || Array.isArray(body) || Object.keys(body).sort().join(',') !== [...keys].sort().join(',')) throw communityFailure('COMMUNITY_REQUEST_INVALID');
};
const publicJob = record => ({ jobId: record.row.job_id, revision: record.row.revision, state: record.row.state, reason: record.row.reason,
  licenseId: record.value?.licenseId ?? null, alias: record.value?.alias ?? null, contactId: record.row.recipient_hash,
  reusableBroadcast: Boolean(record.value?.broadcastTemplateHash), category: record.value?.category ?? null, body: record.value?.body ?? null, nextEligibleAt: record.value?.nextEligibleAt ?? null,
  createdAt: new Date(record.row.created_at).toISOString(), observedAt: record.value?.observedAt ?? null,
  knowledgeVersion: record.value?.knowledgeVersion ?? null,
  provenance:record.value?.knowledgeEvidence?{snapshotId:record.value.knowledgeEvidence.snapshotId,sharedRevisionId:record.value.knowledgeEvidence.sharedRevisionId,
    tenantRevisionId:record.value.knowledgeEvidence.tenantRevisionId,policyIds:record.value.knowledgeEvidence.policyRefs.map(p=>p.policyId)}:null,liveDispatchEnabled: false });

/** Extension of Broadcasts. Structurally no request/send/model dependency:
 * owner review cannot become standing permission or bypass the mass-send gate. */
export function createBroadcastCommunity({ store, assertOwner, loadTarget, loadConversation, loadSupportState, audience, generationConsent = null, generationContextHours = 72, knowledge = createCommunityKnowledge(), defaultEnabledTenantId = null, killSwitch = false, now = Date.now }) {
  function owner(session) {
    assertOwner(session);
    if (!store) throw communityFailure('COMMUNITY_STORAGE_UNAVAILABLE', 503);
    return session.tenantId;
  }
  async function policyFor(session) {
    const tenant = owner(session);
    const record = await store.loadRecord(tenant, 'policy', 'owner');
    return { ...record, value: effectiveCommunityPolicy(record.value ?? { ...COMMUNITY_DEFAULTS, enabled: tenant === defaultEnabledTenantId }) };
  }
  async function assertGenerationConsent(session,job){
    if(job?.value?.generation?.contextHours!==72)return;
    if(typeof generationConsent!=='function')throw communityFailure('OWNER_BETA_CONTEXT_CONSENT_REQUIRED',403);
    await generationConsent(session,job.value.generation);
  }
  async function scopedPublicJob(session,job){
    try{await assertGenerationConsent(session,job);return publicJob(job);}
    catch{return {...publicJob({...job,value:{...job.value,body:null}}),state:'suppressed',reason:'OWNER_BETA_CONTEXT_CONSENT_CHANGED'};}
  }
  async function status(session) {
    const policy = await policyFor(session);
    let jobs = await store.list(session.tenantId);
    let expired = false;
    for (let i = 0; i < jobs.length; i++) if (['review','approved'].includes(jobs[i].row.state) && jobs[i].row.created_at < now() - 24 * 3600000) {
      expired = true;
      jobs[i].value = { ...jobs[i].value, reason: 'REVIEW_EXPIRED', body: null };
      try { jobs[i] = await store.transition(jobs[i], 'suppressed'); } catch (error) { if (error.code !== 'COMMUNITY_STATE_CHANGED') throw error; }
    }
    // A normal read already has a bounded snapshot. Re-read only after an
    // expiry CAS was attempted, including a lost race with another isolate.
    // Approval and dispatch still perform their own fresh authorization/CAS.
    if (expired) jobs = await store.list(session.tenantId);
    const metrics = await store.metrics(session.tenantId);
    return { revision: policy.revision, policy: policy.value, jobs: await Promise.all(jobs.map(job=>scopedPublicJob(session,job))), metrics, unreadReviews: metrics.review ?? 0,
      liveDispatchEnabled: false, mode: 'human_review', killSwitch, templates: communityTemplates(policy.value) };
  }
  async function settings(session, body) {
    exact(body, ['action', 'revision', 'policy']);
    const policy = await policyFor(session);
    if (body.revision !== policy.revision) throw communityFailure('COMMUNITY_STATE_CHANGED', 409);
    const value = validateCommunityPolicy({...body.policy,broadcast:body.policy?.broadcast ?? policy.value.broadcast});
    if (JSON.stringify(value.broadcast) !== JSON.stringify(policy.value.broadcast)) throw communityFailure('COMMUNITY_BROADCAST_APPROVAL_REQUIRED',409);
    await store.saveRecord(session.tenantId, 'policy', 'owner', policy.revision, value);
    return status(session);
  }
  async function approveBroadcast(session,body,{assertSession=()=>{}}={}) {
    exact(body,['action','revision','broadcast']);
    const policy=await policyFor(session);
    if(body.revision!==policy.revision)throw communityFailure('COMMUNITY_STATE_CHANGED',409);
    const broadcast=validateCommunityBroadcast(body.broadcast);
    assertSession();
    await store.saveRecord(session.tenantId,'policy','owner',policy.revision,{...policy.value,broadcast});
    return status(session);
  }
  async function snapshot(session, licenseId, { ignorePending = false } = {}) {
    if (!communityId(licenseId)) throw communityFailure('COMMUNITY_TARGET_INVALID');
    const target = await loadTarget(session, { licenseId });
    const record = await loadConversation(session, target);
    const c = record?.conversation;
    const participant = target.eligibility?.uloUserId;
    if (target.licenseId !== licenseId || !communityId(participant) || !communityId(target.leaseId)
      || !c || c.id !== target.conversationId || c.licenseId !== licenseId || c.leaseId !== target.leaseId || c.unoUserId !== session.subjectId || c.uloUserId !== participant) throw communityFailure('COMMUNITY_BINDING_UNAVAILABLE', 409);
    if (!Array.isArray(record.messages) || record.messages.length > 100) throw communityFailure('COMMUNITY_HISTORY_INVALID', 502);
    const seen = new Set();
    const messages = record.messages.map(m => {
      const at = Date.parse(m.sentAt);
      if (!communityId(m.id) || seen.has(m.id) || ![session.subjectId, participant].includes(m.senderUserId) || typeof m.body !== 'string' || m.body.length > 5000 || !Number.isFinite(at) || typeof m.sentAt!=="string" || !/T.*(?:Z|[+-]\d{2}:\d{2})$/.test(m.sentAt) || at > now()) throw communityFailure('COMMUNITY_HISTORY_INVALID', 502);
      seen.add(m.id);
      return { id: m.id, at, body: m.body, isMine: m.senderUserId === session.subjectId };
    }).sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
    if (messages.some((m, i) => i && m.at === messages[i - 1].at && m.isMine !== messages[i - 1].isMine)) throw communityFailure('COMMUNITY_ORDER_AMBIGUOUS', 409);
    const recipientHash = hash([session.tenantId, participant]);
    let contact = await store.loadRecord(session.tenantId, 'contact', recipientHash);
    const lastOutgoing = messages.findLast(m => m.isMine), lastIncoming = messages.findLast(m => !m.isMine);
    const observed = { ...(contact.value ?? {}), lastContactAt: Math.max(contact.value?.lastContactAt ?? 0, lastOutgoing?.at ?? 0),
      lastIncomingAt: Math.max(contact.value?.lastIncomingAt ?? 0, lastIncoming?.at ?? 0), stopRequested: contact.value?.stopRequested === true || communityStopRequested(messages),
      muted: contact.value?.muted === true || contact.value?.stopRequested === true || communityStopRequested(messages) };
    if (JSON.stringify(observed) !== JSON.stringify(contact.value)) contact = await store.saveRecord(session.tenantId, 'contact', recipientHash, contact.revision, observed);
    const [supportOpen, originalPending] = await Promise.all([loadSupportState(session, target, participant), store.recipientStatus(session.tenantId, recipientHash)]);
    let pending = originalPending;
    if (['review','approved'].includes(pending.pendingState) && pending.pendingCreatedAt < now() - 24 * 3600000) {
      const expired = await store.loadJob(session.tenantId, pending.pendingJobId);
      if (expired && ['review','approved'].includes(expired.row.state) && expired.row.created_at < now() - 24 * 3600000) {
        expired.value = { ...expired.value, reason: 'REVIEW_EXPIRED', body: null };
        await store.transition(expired, 'suppressed');
      }
      pending = await store.recipientStatus(session.tenantId, recipientHash);
    }
    return { target, recipientHash, contact, messages, observedAt: now(), supportOpen: observed.supportHold === true || supportOpen,
      providerAllowed: target.eligibility?.isEligible === true && target.eligibility?.unoOptedIn === true && target.eligibility?.uloOptedIn === true
        && record.myOptIn === true && record.theirOptIn === true && record.isArchived === false && !c.unoBlockedAt && !c.uloBlockedAt && target.status?.flagged === false,
      pending: ignorePending ? { ...pending, pending: false } : pending, historyComplete: record.messages.length < 100 && record.hasMore === false };
  }
  const generationCurrent = (job,snap) => !job.value.generation || job.value.generation.contextHours!==72 || job.value.generation.contextHash===hash(communityGenerationContext(snap.messages,now()).messages);
  const decisionFor = (snapshot, policy) => killSwitch ? { state: 'suppressed', reason: 'KILL_SWITCH', category: null, nextEligibleAt: null }
    : communityEligibility({ ...snapshot, contact: { ...snapshot.contact.value, ...snapshot.pending }, policy, now: now(), enrolledAt: Date.parse(snapshot.target.leaseStartAt) });
  async function preview(session, body, { assertSession = () => {} } = {}) {
    exact(body, ['action', 'licenseId']);
    const policy = await policyFor(session);
    const snap = await snapshot(session, body.licenseId);
    const decision = decisionFor(snap, policy.value);
    const knowledgeEvidence = await knowledge.resolve(session,generationContextHours===72?communityGenerationContext(snap.messages,now(),{required:false}).messages:snap.messages);
    // Ignore this job's own pending barrier when calculating replay identity;
    // changes in eligibility/time windows still produce a fresh review check.
    const baseDecision = decisionFor({ ...snap, pending: { ...snap.pending, pending: false } }, policy.value);
    const dayKey = communityLocalTime(now(), policy.value.timezone).dayKey;
    const inputHash = hash([session.tenantId, snap.recipientHash, snap.target.licenseId, snap.target.leaseId, snap.target.conversationId, policy.revision,
      snap.messages.map(m => [m.id, m.at, m.isMine, hash(m.body)]), snap.contact.revision, baseDecision.state, baseDecision.reason, baseDecision.category, baseDecision.nextEligibleAt, dayKey,knowledgeEvidence]);
    const job = { jobId: inputHash, inputHash, recipientHash: snap.recipientHash, policyRevision: policy.revision, contactRevision: snap.contact.revision,
      licenseId: snap.target.licenseId, leaseId: snap.target.leaseId, conversationId: snap.target.conversationId, alias: snap.target.alias?.slice(0, 120) ?? null,
      ...decision, nextEligibleAt: decision.nextEligibleAt ? new Date(decision.nextEligibleAt).toISOString() : null,
      broadcastTemplateHash: decision.category && policy.value.broadcast?.category===decision.category ? hash(policy.value.broadcast) : null,
      body: decision.category ? policy.value.broadcast?.category===decision.category ? renderCommunityBroadcast(policy.value.broadcast,snap.target) : communityTemplates(policy.value)[decision.category] : null, knowledgeVersion: COMMUNITY_KNOWLEDGE_VERSION, knowledgeEvidence,
      observedAt: new Date(snap.observedAt).toISOString(), messagesHash: hash(snap.messages), dayKey };
    assertSession();
    return scopedPublicJob(session,await store.putJob(session.tenantId,job,policy.value));
  }
  async function review(session, body, { assertSession = () => {} } = {}) {
    exact(body, ['action', 'jobId', 'revision', 'decision']);
    owner(session);
    if (!/^[a-f0-9]{64}$/.test(body.jobId ?? '') || !['approve', 'reject'].includes(body.decision)) throw communityFailure('COMMUNITY_REVIEW_INVALID');
    let job = await store.loadJob(session.tenantId, body.jobId);
    if (!job || !job.value) throw communityFailure('COMMUNITY_JOB_NOT_FOUND', 404);
    if (job.row.revision !== body.revision || job.row.state !== 'review') throw communityFailure('COMMUNITY_STATE_CHANGED', 409);
    if (body.decision === 'reject') { assertSession(); return scopedPublicJob(session,await store.transition(job,'rejected')); }
    if (job.row.created_at < now() - 24 * 3600000) {
      job.value = { ...job.value, reason: 'REVIEW_EXPIRED', body: null };
      await store.transition(job, 'suppressed');
      throw communityFailure('COMMUNITY_REVIEW_EXPIRED', 409);
    }
    await assertGenerationConsent(session,job);
    job = await store.claimReview(job);
    try {
      const policy = await policyFor(session);
      const snap = await snapshot(session, job.value.licenseId, { ignorePending: true });
      const decision = decisionFor(snap, policy.value);
      const knowledgeGuard = await knowledge.assertCurrent(session,job.value.knowledgeEvidence);
      if (policy.revision !== job.value.policyRevision || snap.contact.revision !== job.value.contactRevision || snap.recipientHash !== job.value.recipientHash
        || snap.target.leaseId !== job.value.leaseId || snap.target.conversationId !== job.value.conversationId || hash(snap.messages) !== job.value.messagesHash || decision.state !== 'review' || decision.category !== job.value.category || !approvedBody(job,policy.value,snap.target) || !generationCurrent(job,snap)) throw communityFailure('COMMUNITY_RECHECK_REQUIRED', 409);
      assertSession();
      const landed=await store.transition(job,'approved',{bindCurrent:true,knowledgeGuard});
      await assertGenerationConsent(session,landed);return publicJob(landed);
    } catch (error) {
      // Failed/stale review releases the recipient barrier; approval never
      // follows a timeout, mute, changed policy or new conversation activity.
      job.value = { ...job.value, reason: error.code ?? 'COMMUNITY_RECHECK_REQUIRED', body: null };
      await store.transition(job, 'suppressed');
      throw error;
    }
  }
  async function muteCommand(session, body) {
    exact(body, ['action', 'contactId', 'muted']);
    owner(session);
    if (!/^[a-f0-9]{64}$/.test(body.contactId ?? '') || typeof body.muted !== 'boolean') throw communityFailure('COMMUNITY_CONTACT_INVALID');
    const record = await store.loadRecord(session.tenantId, 'contact', body.contactId);
    if (!record.value) throw communityFailure('COMMUNITY_CONTACT_NOT_FOUND', 404);
    if (!body.muted && record.value.stopRequested) throw communityFailure('COMMUNITY_UNSUBSCRIBE_ACTIVE', 409);
    // Mute/resume cannot clear the independently recorded support hold.
    await store.saveRecord(session.tenantId, 'contact', body.contactId, record.revision, {...record.value, muted:body.muted});
    return status(session);
  }
  async function draftingCheck(session,job) {
    const policy = await policyFor(session);
    if (!job?.value || job.row.tenant_id !== session.tenantId || job.row.state !== 'review' || job.row.created_at < now()-24*3600000) throw communityFailure('COMMUNITY_RECHECK_REQUIRED',409);
    if(job.value.broadcastTemplateHash)throw communityFailure('COMMUNITY_BROADCAST_REUSE_ONLY',409);
    const snap = await snapshot(session,job.value.licenseId,{ignorePending:true});
    const decision = decisionFor(snap,policy.value);
    if (policy.revision !== job.value.policyRevision || snap.contact.revision !== job.value.contactRevision || snap.recipientHash !== job.value.recipientHash
      || snap.target.leaseId !== job.value.leaseId || snap.target.conversationId !== job.value.conversationId || hash(snap.messages) !== job.value.messagesHash
      || decision.state !== 'review' || decision.category !== job.value.category) throw communityFailure('COMMUNITY_RECHECK_REQUIRED',409);
    await knowledge.assertCurrent(session,job.value.knowledgeEvidence);
    return {...snap, policyValue:policy.value};
  }
  async function contactCommand(session, body) {
    exact(body, ['action', 'contactId', 'muted', 'supportHold']);
    owner(session);
    if (!/^[a-f0-9]{64}$/.test(body.contactId ?? '') || typeof body.muted !== 'boolean' || typeof body.supportHold !== 'boolean') throw communityFailure('COMMUNITY_CONTACT_INVALID');
    const record = await store.loadRecord(session.tenantId, 'contact', body.contactId);
    if (!record.value) throw communityFailure('COMMUNITY_CONTACT_NOT_FOUND', 404);
    if (!body.muted && record.value.stopRequested) throw communityFailure('COMMUNITY_UNSUBSCRIBE_ACTIVE', 409);
    await store.saveRecord(session.tenantId, 'contact', body.contactId, record.revision, { ...record.value, muted: body.muted, supportHold: body.supportHold });
    return status(session);
  }
  async function command(session, body, options) {
    if (body?.action === 'broadcast') return approveBroadcast(session,body,options);
    if (body?.action === 'settings') return settings(session, body);
    if (body?.action === 'preview') return preview(session, body, options);
    if (body?.action === 'review') return review(session, body, options);
    if (body?.action === 'mute') return muteCommand(session, body);
    if (body?.action === 'contact') return contactCommand(session, body);
    throw communityFailure('COMMUNITY_REQUEST_INVALID');
  }
  async function readAudience(session, context, cursor) { owner(session); return audience(context, cursor); }
  async function recordContact(session, target, { supportHold = false, at = now() } = {}) {
    if (!store || !communityId(target?.eligibility?.uloUserId)) throw communityFailure('COMMUNITY_CONTACT_UNAVAILABLE', 503);
    const recipient = hash([session.tenantId, target.eligibility.uloUserId]);
    const record = await store.loadRecord(session.tenantId, 'contact', recipient);
    if (!supportHold && record.value?.deliveryLeaseUntil > now()) throw communityFailure('COMMUNITY_CONTACT_BUSY',409);
    await store.saveRecord(session.tenantId, 'contact', recipient, record.revision, { ...(record.value ?? {}),
      muted: record.value?.muted === true, lastContactAt: Math.max(record.value?.lastContactAt ?? 0, at), supportHold: record.value?.supportHold === true || supportHold });
  }
  async function controls(session) { const policy = await policyFor(session); return { revision: policy.revision, policy: policy.value, killSwitch }; }
  async function summary(session) { owner(session); const metrics = await store.metrics(session.tenantId); return { unreadReviews: metrics.review ?? 0, liveDispatchEnabled: false }; }
  async function deliveryCheck(session,job,{claimedContactRevision=null}={}) {
    const policy = await policyFor(session);
    if (!job?.value || job.row.tenant_id !== session.tenantId || !['approved','dispatching'].includes(job.row.state) || job.row.created_at < now()-24*3600000) throw communityFailure('COMMUNITY_RECHECK_REQUIRED',409);
    await assertGenerationConsent(session,job);
    const snap = await snapshot(session,job.value.licenseId,{ignorePending:true});
    if (claimedContactRevision) {
      if (snap.contact.revision !== claimedContactRevision || snap.contact.value.deliveryJobId !== job.row.job_id || snap.contact.value.deliveryLeaseUntil <= now()) throw communityFailure('COMMUNITY_RECHECK_REQUIRED',409);
      // Ignore only this attempt's persisted shared-contact claim. Any newer
      // manual/support/mute write changes the revision and closes delivery.
      snap.contact = {...snap.contact,value:{...snap.contact.value,lastContactAt:job.value.delivery.priorContactAt}};
    } else if (snap.contact.revision !== job.value.contactRevision) throw communityFailure('COMMUNITY_RECHECK_REQUIRED',409);
    const decision = decisionFor(snap,policy.value);
    if (policy.revision !== job.value.policyRevision || snap.recipientHash !== job.value.recipientHash || snap.target.leaseId !== job.value.leaseId || snap.target.conversationId !== job.value.conversationId || hash(snap.messages) !== job.value.messagesHash || decision.state !== 'review' || decision.category !== job.value.category || !approvedBody(job,policy.value,snap.target) || !generationCurrent(job,snap)) throw communityFailure('COMMUNITY_RECHECK_REQUIRED',409);
    const knowledgeGuard = await knowledge.assertCurrent(session,job.value.knowledgeEvidence);
    return {...snap,policyValue:policy.value,knowledgeGuard};
  }
  function assertDeliveryClock(snap,job) {
    if (job.row.lease_until<=now() || job.row.created_at<now()-24*3600000 || decisionFor(snap,snap.policyValue).state!=='review') throw communityFailure('COMMUNITY_RECHECK_REQUIRED',409);
  }
  return Object.freeze({ status, controls, summary, command, readAudience, recordContact,draftingCheck,deliveryCheck,assertDeliveryClock });
}

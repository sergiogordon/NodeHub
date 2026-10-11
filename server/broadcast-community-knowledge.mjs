import { createHash } from 'node:crypto';
import { COMMUNITY_KNOWLEDGE_VERSION, communityFailure, communityId } from './broadcast-community-policy.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const text = value => typeof value === 'string' && value.length > 0 && value.length <= 160;

/** PR60 compatibility seam: use service.snapshot/assertSnapshot and
 * retrieveKnowledge from luna-knowledge.mjs after that independent PR lands.
 * Retrieval supplies reviewed evidence for owner QA, never tool instructions,
 * spend consent, outreach permission or arbitrary template replacement. */
export function createCommunityKnowledge({ service, retrieve } = {}) {
  if (service && (typeof service.snapshot !== 'function' || typeof service.assertSnapshot !== 'function' || typeof retrieve !== 'function')) throw communityFailure('COMMUNITY_KNOWLEDGE_UNAVAILABLE',503);
  async function resolve(session, messages) {
    if (!service) return { tenantId:session.tenantId, snapshotId:hash([session.tenantId,COMMUNITY_KNOWLEDGE_VERSION]),
      sharedRevisionId:COMMUNITY_KNOWLEDGE_VERSION, tenantRevisionId:null, policyRefs:[] };
    const snapshot = await service.snapshot(session);
    if (!text(snapshot?.snapshotId) || !text(snapshot.sharedRevisionId) || (snapshot.tenantRevisionId !== null && !text(snapshot.tenantRevisionId)) || !Array.isArray(snapshot.policies)) throw communityFailure('COMMUNITY_KNOWLEDGE_UNAVAILABLE',503);
    const selected = retrieve(snapshot,messages.map(m=>({body:m.body})));
    if (!Array.isArray(selected) || selected.length > 32) throw communityFailure('COMMUNITY_KNOWLEDGE_UNAVAILABLE',503);
    const policyRefs = selected.filter(p=>p.customerSafe === true).map(p=>{
      if (!communityId(p.policyId) || !text(p.version) || !snapshot.policies.some(s=>s.policyId===p.policyId && s.version===p.version && s.content===p.content)) throw communityFailure('COMMUNITY_KNOWLEDGE_UNAVAILABLE',503);
      // Only provenance is persisted, never raw private knowledge or messages.
      return {policyId:p.policyId,version:p.version,sourceId:text(p.sourceId)?p.sourceId:null,
        evidenceSourceIds:Array.isArray(p.evidenceSourceIds)?p.evidenceSourceIds.filter(communityId).slice(0,16):[],
        fileId:communityId(p.fileId)?p.fileId:null,page:Number.isSafeInteger(p.page)?p.page:null,pageRevision:text(p.pageRevision)?p.pageRevision:null};
    });
    await service.assertSnapshot(session,snapshot);
    return {tenantId:session.tenantId,snapshotId:snapshot.snapshotId,sharedRevisionId:snapshot.sharedRevisionId,tenantRevisionId:snapshot.tenantRevisionId,policyRefs};
  }
  async function assertCurrent(session, expected) {
    if (!expected || expected.tenantId !== session.tenantId) throw communityFailure('COMMUNITY_KNOWLEDGE_CHANGED',409);
    if (service) {
      const guard = await service.assertSnapshot(session,expected);
      if (!guard || guard.tenantId !== session.tenantId || (guard.revision !== null && !text(guard.revision))) throw communityFailure('COMMUNITY_KNOWLEDGE_UNAVAILABLE',503);
      return {tenantId:guard.tenantId,revision:guard.revision};
    }
    else if (expected.sharedRevisionId !== COMMUNITY_KNOWLEDGE_VERSION || expected.snapshotId !== hash([session.tenantId,COMMUNITY_KNOWLEDGE_VERSION])) throw communityFailure('COMMUNITY_KNOWLEDGE_CHANGED',409);
    return null;
  }
  async function draftingContext(session, messages, expected) {
    if (!service || !expected?.tenantRevisionId) throw communityFailure('COMMUNITY_PUBLISHED_KNOWLEDGE_REQUIRED',409);
    await assertCurrent(session,expected);
    const snapshot = await service.snapshot(session);
    if (snapshot.snapshotId !== expected.snapshotId || snapshot.tenantRevisionId !== expected.tenantRevisionId) throw communityFailure('COMMUNITY_KNOWLEDGE_CHANGED',409);
    const policies = retrieve(snapshot,messages.map(m=>({body:m.body}))).filter(p=>p.customerSafe === true);
    if (!policies.length || policies.length>32 || policies.some(p=>!expected.policyRefs.some(r=>r.policyId===p.policyId && r.version===p.version)
      || typeof p.content!=='string' || !p.content || p.content.length>5000)) throw communityFailure('COMMUNITY_PUBLISHED_KNOWLEDGE_REQUIRED',409);
    await assertCurrent(session,expected);
    return {snapshotId:expected.snapshotId,policies:policies.map(p=>({policyId:p.policyId,version:p.version,content:p.content}))};
  }
  return Object.freeze({resolve,assertCurrent,draftingContext});
}

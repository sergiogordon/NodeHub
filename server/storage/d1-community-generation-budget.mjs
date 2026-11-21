import { randomUUID } from 'node:crypto';
import { parseStorageKey,deriveStorageKey,sealString } from './cloudflare-crypto.mjs';
import { pilotReservation,supportPilotForTenant } from '../support-pilot-budget.mjs';
import { communityFailure } from '../owner-community-policy.mjs';
import { createRekeyTarget, rekeyMethods } from './d1-rekey.mjs';

// The reservation envelope's record identity, in the column order `reserve()`
// seals it with: tenant, run, scope, idempotency, conversation, license,
// created, updated.
const reservationAad = row => JSON.stringify(['community-generation-v1', row.tenant_id, row.run_id, row.scope_id, row.idempotency_key, row.conversation_id, row.license_id, row.created_at, row.updated_at]);

/** Claim-only adapter over the canonical shared run ledger. Separate encryption
 * domain and scope namespace make this reservation unavailable to reply stores.
 * Normal reply stores must apply the namespace exclusion integration patch.
 * The trusted private entrypoint supplies an atomic canonical SQL fence for the
 * current tenant/session/settings/knowledge and explicit beta activity ticket.
 * This module cannot install, grant, recover, complete or send a support run. */
export function createD1CommunityGenerationBudget({db,storageKey,assertCanonicalOwner,reservationFence,now=Date.now}={}) {
  const key=deriveStorageKey(parseStorageKey(storageKey),'community-generation-reservations-v1');
  // Only this domain's rows: support_runs is shared with the support-run key.
  const rekeying=rekeyMethods(db,[createRekeyTarget({db,name:'support_runs.community_budget',table:'support_runs',key:()=>key,
    where:"scope_id LIKE 'community-budget-%'",columns:[{name:'payload',aad:reservationAad}]})]);
  return Object.freeze({...rekeying,async reserve(session,job,requestedKey) {
    await assertCanonicalOwner(session);
    if (job?.row?.tenant_id!==session.tenantId || !/^[a-f0-9]{64}$/.test(job.row.job_id??'') || !job.value?.knowledgeEvidence || typeof requestedKey!=='string' || requestedKey.length>160) throw communityFailure('COMMUNITY_BUDGET_BINDING_INVALID',409);
    const fence=await reservationFence(session,job);
    if (!fence || typeof fence.sql!=='string' || !fence.sql.startsWith('EXISTS(') || /;/.test(fence.sql) || !Array.isArray(fence.bindings)) throw communityFailure('COMMUNITY_BUDGET_FENCE_REQUIRED',503);
    const stamp=new Date(now()).toISOString(),runId=randomUUID(),scope='community-budget-'+job.row.job_id,idempotency='community-generation-v1';
    const columns=[session.tenantId,runId,scope,idempotency,job.value.conversationId,job.value.licenseId,stamp,stamp];
    const policy=supportPilotForTenant(session.tenantId);
    const payload=await sealString(await key,JSON.stringify({purpose:'community_generation',tenantId:session.tenantId,subjectId:session.subjectId,
      reservationId:runId,requestedKey,jobId:job.row.job_id,jobRevision:job.row.revision,policyRevision:job.row.policy_revision,
      contactRevision:job.row.contact_revision,messagesHash:job.value.messagesHash,knowledgeEvidence:job.value.knowledgeEvidence,
      customerDraft:null,deliveryPermission:'prohibited',pilotBudget:pilotReservation(session.tenantId)}),JSON.stringify(['community-generation-v1',...columns]));
    const start=stamp.slice(0,10)+'T00:00:00.000Z',end=new Date(Date.parse(start)+86400000).toISOString();
    const result=await db.prepare(`INSERT INTO support_runs(tenant_id,run_id,scope_id,idempotency_key,conversation_id,license_id,payload,created_at,updated_at)
      SELECT ?,?,?,?,?,?,?,?,? WHERE ${fence.sql}
      AND (SELECT COUNT(*) FROM support_runs WHERE tenant_id=? AND created_at>=? AND created_at<?)<10
      AND (SELECT COUNT(*) FROM support_runs WHERE tenant_id=?)<? ON CONFLICT(tenant_id,scope_id,idempotency_key) DO NOTHING`)
      .bind(...columns.slice(0,6),payload,stamp,stamp,...fence.bindings,session.tenantId,start,end,session.tenantId,policy.maxRuns).run();
    if (result.meta?.changes!==1) {
      const existing=await db.prepare('SELECT run_id FROM support_runs WHERE tenant_id=? AND scope_id=? AND idempotency_key=?').bind(session.tenantId,scope,idempotency).first();
      if(existing)throw communityFailure('COMMUNITY_GENERATION_ALREADY_RESERVED',409);
      const counts=await db.prepare('SELECT count(*) AS n FROM support_runs WHERE tenant_id=?').bind(session.tenantId).first();
      throw communityFailure(counts.n>=policy.maxRuns?'SUPPORT_RUN_PILOT_LIMIT':'COMMUNITY_BUDGET_LIMIT_OR_STATE_CHANGED',429);
    }
    return {reservationId:runId};
  }});
}

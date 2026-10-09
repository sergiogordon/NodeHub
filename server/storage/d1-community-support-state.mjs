import { communityFailure } from '../broadcast-community-policy.mjs';
/** Fresh bounded tenant/participant-only read. Never hydrate unrelated support
 * content or reservation rows into Community memory. Corrupt summary denies. */
export function createCommunitySupportState({db}={}) {
 return async(session,target,participant)=>{
  const result=await db.prepare('SELECT durable_summary,unresolved_issue,support_ticket_number FROM support_thread_contexts WHERE tenant_id=? AND (participant_identity=? OR conversation_id=?) LIMIT 257').bind(session.tenantId,participant,target.conversationId).all();
  if(!Array.isArray(result.results)||result.results.length>256)throw communityFailure('COMMUNITY_SUPPORT_STATE_UNAVAILABLE',503);
  return result.results.some(row=>{let summary;try{summary=JSON.parse(row.durable_summary);}catch{throw communityFailure('COMMUNITY_SUPPORT_STATE_UNAVAILABLE',503);}
   return Boolean(row.unresolved_issue||row.support_ticket_number||summary?.unresolvedIssue||!['none','not_detected','resolved',undefined,null].includes(summary?.escalationStatus));
  });
 };
}

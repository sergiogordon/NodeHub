import { randomUUID } from 'node:crypto';
import { deriveStorageKey,parseStorageKey,sealString,openString } from './cloudflare-crypto.mjs';
import { communityFailure } from '../broadcast-community-policy.mjs';
const aad=r=>JSON.stringify(['owner-community-ticket-v1',r.ticket_id,r.beta_account_id,r.job_id,r.revision,r.state,r.expires_at,r.updated_at]);
export function createD1CommunityTickets({db,storageKey,now=Date.now}={}) {
 const key=deriveStorageKey(parseStorageKey(storageKey),'owner-community-tickets-v1');
 const load=async(tenant,id)=>{const row=await db.prepare('SELECT * FROM owner_beta_community_tickets WHERE beta_account_id=? AND ticket_id=?').bind(tenant,id).first();return row?{row,value:JSON.parse(await openString(await key,row.payload,aad(row)))}:null;};
 async function claim(tenant,job,value,fence) {
  if(!fence?.sql?.startsWith('EXISTS(')||/;/.test(fence.sql)||!Array.isArray(fence.bindings))throw communityFailure('COMMUNITY_BUDGET_FENCE_REQUIRED',503);
  const row={ticket_id:randomUUID(),beta_account_id:tenant,job_id:job.row.job_id,revision:randomUUID(),state:'claimed',expires_at:now()+60000,updated_at:now()};
  const payload=await sealString(await key,JSON.stringify(value),aad(row));
  const r=await db.prepare(`INSERT INTO owner_beta_community_tickets(ticket_id,beta_account_id,job_id,revision,state,expires_at,updated_at,payload) SELECT ?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM community_jobs WHERE tenant_id=? AND job_id=? AND revision=? AND state='review') AND ${fence.sql} ON CONFLICT DO NOTHING`)
   .bind(...Object.values(row),payload,tenant,job.row.job_id,job.row.revision,...fence.bindings).run();
  if(r.meta?.changes!==1)throw communityFailure('COMMUNITY_GENERATION_ALREADY_RESERVED',409);
  return {row,value};
 }
 async function finish(ticket,state,value) {
  const row={...ticket.row,state,revision:randomUUID(),updated_at:now()},payload=await sealString(await key,JSON.stringify(value),aad(row));
  const r=await db.prepare("UPDATE owner_beta_community_tickets SET state=?,revision=?,updated_at=?,payload=? WHERE ticket_id=? AND beta_account_id=? AND revision=? AND state='claimed'")
   .bind(state,row.revision,row.updated_at,payload,row.ticket_id,row.beta_account_id,ticket.row.revision).run();
  if(r.meta?.changes!==1)throw communityFailure('COMMUNITY_STATE_CHANGED',409);
  return {row,value};
 }
 return Object.freeze({load,claim,finish});
}

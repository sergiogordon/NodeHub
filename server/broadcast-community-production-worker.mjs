import { WorkerEntrypoint } from 'cloudflare:workers';
import { ownerBetaRpcCall,ownerBetaRpcReply } from './owner-beta-rpc.mjs';
import { createCommunityProductionApi } from './broadcast-community-production-api.mjs';
export class OwnerCommunityApi extends WorkerEntrypoint {
 generate(credentials,body){return ownerBetaRpcReply(()=>createCommunityProductionApi({env:this.env,context:{
  claim:(...a)=>ownerBetaRpcCall(this.env.OWNER_COMMUNITY_CONTEXT,'claim',...a),assertTicket:(...a)=>ownerBetaRpcCall(this.env.OWNER_COMMUNITY_CONTEXT,'assertTicket',...a),
  complete:(...a)=>ownerBetaRpcCall(this.env.OWNER_COMMUNITY_CONTEXT,'complete',...a),fail:(...a)=>ownerBetaRpcCall(this.env.OWNER_COMMUNITY_CONTEXT,'fail',...a)}}).generate(credentials,body));}
}

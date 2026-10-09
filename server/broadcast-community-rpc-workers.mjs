import { WorkerEntrypoint } from 'cloudflare:workers';
import { ownerBetaRpcCall,ownerBetaRpcReply } from './owner-beta-rpc.mjs';
import { createCommunityProductionApi } from './broadcast-community-production-api.mjs';
import { createCommunityBetaContext } from './broadcast-community-beta-context.mjs';
export class OwnerCommunityApi extends WorkerEntrypoint {
 generate(credentials,body){return ownerBetaRpcReply(()=>createCommunityProductionApi({env:this.env,context:{
  claim:(...a)=>ownerBetaRpcCall(this.env.OWNER_COMMUNITY_CONTEXT,'claim',...a),assertTicket:(...a)=>ownerBetaRpcCall(this.env.OWNER_COMMUNITY_CONTEXT,'assertTicket',...a),
  complete:(...a)=>ownerBetaRpcCall(this.env.OWNER_COMMUNITY_CONTEXT,'complete',...a),fail:(...a)=>ownerBetaRpcCall(this.env.OWNER_COMMUNITY_CONTEXT,'fail',...a)}}).generate(credentials,body));}
}
export class OwnerCommunityContext extends WorkerEntrypoint {
 claim(credentials,owner,body){return ownerBetaRpcReply(()=>createCommunityBetaContext({env:this.env}).claim(credentials,owner,body));}
 assertTicket(credentials,owner,id){return ownerBetaRpcReply(()=>createCommunityBetaContext({env:this.env}).assertTicket(credentials,owner,id));}
 complete(credentials,owner,id,result){return ownerBetaRpcReply(()=>createCommunityBetaContext({env:this.env}).complete(credentials,owner,id,result));}
 fail(credentials,owner,id){return ownerBetaRpcReply(()=>createCommunityBetaContext({env:this.env}).fail(credentials,owner,id));}
}

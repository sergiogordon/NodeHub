import { WorkerEntrypoint } from 'cloudflare:workers';
import { ownerBetaRpcReply } from './owner-beta-rpc.mjs';
import { createCommunityBetaContext } from './broadcast-community-beta-context.mjs';
export class OwnerCommunityContext extends WorkerEntrypoint {
 claim(credentials,owner,body){return ownerBetaRpcReply(()=>createCommunityBetaContext({env:this.env}).claim(credentials,owner,body));}
 assertTicket(credentials,owner,id){return ownerBetaRpcReply(()=>createCommunityBetaContext({env:this.env}).assertTicket(credentials,owner,id));}
 complete(credentials,owner,id,result){return ownerBetaRpcReply(()=>createCommunityBetaContext({env:this.env}).complete(credentials,owner,id,result));}
 fail(credentials,owner,id){return ownerBetaRpcReply(()=>createCommunityBetaContext({env:this.env}).fail(credentials,owner,id));}
}

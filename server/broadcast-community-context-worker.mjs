import { WorkerEntrypoint } from 'cloudflare:workers';
import { ownerBetaRpcReply } from './owner-beta-rpc.mjs';
import { createCommunityBetaContext } from './broadcast-community-beta-context.mjs';
import { createCommunityBetaContext as createLegacyCommunityBetaContext } from './owner-community-legacy-beta-context.mjs';
const context=env=>(env.OWNER_BETA_CONTEXT_72H_ENABLED==='1'?createCommunityBetaContext:createLegacyCommunityBetaContext)({env});
export class OwnerCommunityContext extends WorkerEntrypoint {
 claim(credentials,owner,body){return ownerBetaRpcReply(()=>context(this.env).claim(credentials,owner,body));}
 assertTicket(credentials,owner,id){return ownerBetaRpcReply(()=>context(this.env).assertTicket(credentials,owner,id));}
 complete(credentials,owner,id,result){return ownerBetaRpcReply(()=>context(this.env).complete(credentials,owner,id,result));}
 fail(credentials,owner,id){return ownerBetaRpcReply(()=>context(this.env).fail(credentials,owner,id));}
}

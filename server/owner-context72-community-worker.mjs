import { WorkerEntrypoint } from 'cloudflare:workers';
import { ownerBetaRpcCall, ownerBetaRpcReply } from './owner-beta-rpc.mjs';
import { createCommunityProductionApi } from './broadcast-community-production-api.mjs';
import { createCommunityProductionApi as createContext72CommunityProductionApi } from './owner-context72-broadcast-community-production-api.mjs';
import { selectOwnerContextFactory } from './owner-context72-production-select.mjs';

// Keep the original RPC surface and callback binding; only the explicitly
// selected private factory changes. The public/default handler is untouched.
export class OwnerCommunityApi extends WorkerEntrypoint {
  generate(credentials, body) {
    return ownerBetaRpcReply(() => selectOwnerContextFactory(this.env, createCommunityProductionApi, createContext72CommunityProductionApi)({
      env: this.env,
      context: {
        claim: (...args) => ownerBetaRpcCall(this.env.OWNER_COMMUNITY_CONTEXT, 'claim', ...args),
        assertTicket: (...args) => ownerBetaRpcCall(this.env.OWNER_COMMUNITY_CONTEXT, 'assertTicket', ...args),
        complete: (...args) => ownerBetaRpcCall(this.env.OWNER_COMMUNITY_CONTEXT, 'complete', ...args),
        fail: (...args) => ownerBetaRpcCall(this.env.OWNER_COMMUNITY_CONTEXT, 'fail', ...args),
      },
    }).generate(credentials, body));
  }
}

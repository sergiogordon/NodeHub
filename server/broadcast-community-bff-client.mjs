import { ownerBetaRpcCall } from './owner-beta-rpc.mjs';
import { assertOwnerBetaTesting } from './owner-beta-testing.mjs';
import { COMMUNITY_GENERATION_ACCEPTED } from './broadcast-community-drafting.mjs';
import { communityFailure } from './broadcast-community-policy.mjs';
export function createCommunityBffClient({env,walletSessions,flushStorage,accepted=COMMUNITY_GENERATION_ACCEPTED}={}) {
 const available=accepted&&env.NODEHUB_RELEASE_CHANNEL==='beta'&&env.OWNER_COMMUNITY_GENERATION==='1'&&env.OWNER_BETA_CONTEXT_72H_ENABLED==='1'&&typeof env.OWNER_COMMUNITY_API?.generate==='function';
 return Object.freeze({available,async generate(session,raw){
  if(!available)throw communityFailure('COMMUNITY_GENERATION_NOT_ACTIVATED',409);
  if(session.origin!=='https://beta.unetworknodes.io')throw communityFailure('AUTH_ORIGIN_INVALID',403);
  await assertOwnerBetaTesting(env.DB,session.tenantId);await flushStorage();
  const {id}=walletSessions.tenantSessionProof(session.tenantId,session);
  return ownerBetaRpcCall(env.OWNER_COMMUNITY_API,'generate',{sessionId:id,accessToken:session.accessToken},raw);
 }});
}

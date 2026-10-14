import { isRestrictedRelease } from './beta-policy.mjs';

// Reviewed implementation of a narrowly scoped production executor. The legacy
// broad background/delivery gates stay false. Runtime rollout defaults off and
// cannot create authority: an owner must activate an exact finite reviewed scope.
export const COMMUNITY_SCOPED_EXECUTOR_IMPLEMENTED = true;
export function communityProductionExecutor(env) {
  const tenantId=env.NODEHUB_COMMUNITY_EXECUTOR_TENANT_ID,id=env.NODEHUB_COMMUNITY_EXECUTOR_ID;
  const enabled=COMMUNITY_SCOPED_EXECUTOR_IMPLEMENTED && !isRestrictedRelease(env)
    && env.NODEHUB_RELEASE_CHANNEL==='production' && env.NODE_ENV==='production'
    && env.NODEHUB_DEPLOYMENT==='cloudflare-workers' && env.BFF_MODE==='live'
    && env.UNETWORK_ALLOWED_ORIGINS==='https://manage.unetworknodes.io'
    && env.NODEHUB_COMMUNITY_EXECUTOR_APPROVED==='1' && env.NODEHUB_COMMUNITY_DELIVERY==='1'
    && env.NODEHUB_COMMUNITY_BACKGROUND==='1' && env.NODEHUB_REVIEWED_MESSAGING==='1'
    && typeof tenantId==='string' && /^acct_[a-f0-9]{32}$/.test(tenantId)
    && env.NODEHUB_COMMUNITY_REVIEW_TENANT_ID===tenantId
    && typeof id==='string' && /^production-[a-z0-9-]{1,64}$/.test(id)
    && typeof env.DB?.prepare==='function' && typeof env.AUTOMATION_QUEUE?.send==='function';
  return Object.freeze({enabled:Boolean(enabled),tenantId:enabled?tenantId:null,id:enabled?id:null});
}

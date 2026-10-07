/** An explicitly scoped review gate cannot fall back to global access.
 * This controls human review only, never planning or delivery authority. */
export function communityReviewAccess(env) {
  const scoped = env.NODEHUB_COMMUNITY_REVIEW_TENANT_ID !== undefined;
  const value = env.NODEHUB_COMMUNITY_REVIEW_TENANT_ID;
  const tenantId = typeof value === 'string' && /^acct_[a-f0-9]{32}$/.test(value) ? value : null;
  const enabled = Boolean(env.DB) && (scoped ? tenantId !== null : env.NODEHUB_COMMUNITY_REVIEW === '1');
  return Object.freeze({
    enabled,
    allows: session => enabled && (!scoped || session?.tenantId === tenantId),
  });
}

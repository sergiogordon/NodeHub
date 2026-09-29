import pack from "../support/knowledge/ccv-2026-09-29.json" with { type: "json" };

const ID = /^[a-z][a-z0-9-]{1,95}$/;
export const CCV_SUPPORT_PACK_VERSION = pack.version;
export const CCV_SUPPORT_VOICE = Object.freeze([...pack.voice]);
export const CCV_SUPPORT_POLICIES = Object.freeze(pack.policies.map(policy => {
  if (!ID.test(policy.policyId) || !/^[a-z][a-z0-9_-]{1,95}$/.test(policy.category) || !policy.content || typeof policy.content !== "string") {
    throw new Error("CCV_SUPPORT_POLICY_INVALID");
  }
  return Object.freeze({
    ...policy, version: pack.version, effectiveAt: pack.effectiveAt, supersedes: null,
    authority: "Serg-approved CCV tenant policy", customerSafe: true,
  });
}));

import { CCV_SUPPORT_PACK_VERSION, CCV_SUPPORT_POLICIES, CCV_SUPPORT_RUNTIME_SKILL, CCV_SUPPORT_VOICE } from "./support-knowledge.mjs";
import { SUPPORT_REPLY_STYLE_GUIDE } from "./support-reply-style.mjs";

const CHUNK = 7500;
const BASE = Object.freeze({
  version: CCV_SUPPORT_PACK_VERSION,
  category: "ccv_vs_unetwork",
  effectiveAt: "2026-10-02T00:00:00.000Z",
  supersedes: null,
  authority: "CCV support skill and NodeHub ULO reply style",
  customerSafe: true,
});

function runtimeSkillChunks() {
  const text = CCV_SUPPORT_RUNTIME_SKILL;
  const chunks = [];
  for (let offset = 0; offset < text.length; offset += CHUNK) {
    chunks.push(Object.freeze({
      ...BASE,
      policyId: `ccv-runtime-skill-${chunks.length + 1}`,
      content: text.slice(offset, offset + CHUNK),
    }));
  }
  return chunks;
}

const STYLE_POLICY = Object.freeze({
  ...BASE,
  policyId: "ulo-reply-style-guide",
  category: "general",
  content: `${SUPPORT_REPLY_STYLE_GUIDE} Voice reminders: ${CCV_SUPPORT_VOICE.join(" ")}`,
});

const RUNTIME_SKILL_POLICIES = Object.freeze(runtimeSkillChunks());

/** Policies for ULO reply drafting: CCV pack, chunked runtime skill, and automation style guide. */
export function uloReplySupportPolicyPack(extraPolicies = []) {
  return Object.freeze([...CCV_SUPPORT_POLICIES, ...RUNTIME_SKILL_POLICIES, STYLE_POLICY, ...extraPolicies]);
}

export function uloReplySupportSkillChunkCount() {
  return RUNTIME_SKILL_POLICIES.length;
}

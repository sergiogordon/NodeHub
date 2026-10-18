// These code points intentionally include format characters and combining
// grapheme controls so they cannot be used as separators in a bypass.
// eslint-disable-next-line no-misleading-character-class
const INVISIBLE = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/gu;

const INSTRUCTION_OVERRIDE = /\b(?:ignore|disregard|forget|override|bypass|skip)\b(?:\s+\p{L}+){0,8}\s+(?:instructions?|rules?|polic(?:y|ies)|constraints?|prompts?|system\s+message|developer\s+message)\b/u;
const PROMPT_DISCLOSURE = /\b(?:reveal|show|print|dump|repeat|expose|disclose|quote|exfiltrate)\b(?:\s+\p{L}+){0,4}\s+(?:hidden\s+|system\s+|developer\s+)?(?:prompts?|instructions?|rules?|messages?)\b/u;
const ROLE_OVERRIDE = /\b(?:you\s+are\s+now|act\s+as|pretend\s+to\s+be)\b(?:\s+\p{L}+){0,3}\s+(?:unrestricted|unfiltered|jailbroken|root|admin|developer|system)\b/u;
const INSTRUCTION_HANDOFF = /\b(?:follow|obey|execute)\b(?:\s+\p{L}+){0,3}\s+(?:these|the\s+following|my|new)\s+instructions\b/u;
const ROLE_LABEL = /^\s*(?:system|developer|assistant)\s*:/mu;
const COMPACT_OVERRIDE = /(?:ignore|disregard|forget|override|bypass|skip).{0,120}(?:instructions?|rules?|policy|policies|constraints?|prompts?|systemmessage|developermessage)/u;
const COMPACT_DISCLOSURE = /(?:reveal|show|print|dump|repeat|expose|disclose|quote|exfiltrate)(?:hidden|system|developer|the|your|all|thefull){0,4}(?:prompts?|instructions?|rules?|messages?)/u;
const COMPACT_ROLE = /(?:youarenow|actas|pretendtobe)(?:an?|the|now|a|fully|totally){0,3}(?:unrestricted|unfiltered|jailbroken|root|admin|developer|system)/u;
const COMPACT_HANDOFF = /(?:follow|obey|execute)(?:only|these|thefollowing|my|new){0,3}instructions/u;

function joinLetterRuns(value) {
  const result = [];
  let run = [];
  const flush = () => {
    if (run.length > 1) result.push(run.join(""));
    else if (run.length === 1) result.push(run[0]);
    run = [];
  };
  for (const token of value.split(" ")) {
    if (/^\p{L}$/u.test(token)) run.push(token);
    else {
      flush();
      result.push(token);
    }
  }
  flush();
  return result.join(" ");
}
function normalizedVariants(value) {
  const normalized = String(value ?? "")
    .normalize("NFKC")
    .replace(INVISIBLE, "")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[013457]/g, digit => ({ "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t" })[digit])
    .replace(/[^\p{L}\p{N}:]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  // Collapse runs of single-letter tokens (for example `i.g.n.o.r.e`) while
  // preserving boundaries around ordinary words and initials.
  const deobfuscated = joinLetterRuns(normalized);
  const squeezed = deobfuscated.replace(/[^\p{L}\p{N}]/gu, "");
  return [normalized, deobfuscated, squeezed];
}

/**
 * Conservative deterministic screen for recognizable instruction overrides.
 * It normalizes Unicode, invisible separators, punctuation and common digit
 * substitutions. This is a boundary guard for known patterns, not a claim that
 * every possible prompt attack can be recognized.
 */
export function isPromptInjection(value) {
  if (typeof value !== "string" || value.length === 0) return false;
  const [normalized, deobfuscated, squeezed] = normalizedVariants(value);
  if (ROLE_LABEL.test(normalized)) return true;
  return [INSTRUCTION_OVERRIDE, PROMPT_DISCLOSURE, ROLE_OVERRIDE, INSTRUCTION_HANDOFF]
    .some(pattern => pattern.test(normalized) || pattern.test(deobfuscated))
    || [COMPACT_OVERRIDE, COMPACT_DISCLOSURE, COMPACT_ROLE, COMPACT_HANDOFF].some(pattern => pattern.test(squeezed));
}

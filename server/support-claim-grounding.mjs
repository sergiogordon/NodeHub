// Every substantive span is covered by an exact reply excerpt and supplied
// citations. The server computes coverage; a model cannot opt out of it by
// classifying its own assertions as nonfactual or returning an empty list.
import { isCompleteUncertaintyDeclaration } from "./typesafe-jev.mjs";
const normalize = value => value.replace(/\s+/g, " ").trim();
const COURTESY = /^(?:hi|hello|thanks(?: for (?:the update|sharing the model and android version))?|thank you(?: for the update)?|i hear you|i understand why this is frustrating|regards,?\s*serg)[.!]*$/i;

export function validateClaimGrounding(value, packet) {
  if (!value.customerDraft) return true;
  const draft = normalize(value.customerDraft);
  const policies = new Set((packet.policies ?? []).map(item => item.policyId));
  const evidence = new Map((packet.evidence ?? []).filter(item => item.value !== null && item.value !== undefined && item.state !== "unknown").map(item => [item.id, item]));
  const messages = new Set((packet.transcript ?? []).map(item => item.id).filter(id => typeof id === "string"));
  const sources = new Set([...policies, ...evidence.keys(), ...messages]);
  const covered = new Uint8Array(draft.length);
  const citedSpans = [];
  for (const item of value.claimSupport) {
    const claim = normalize(item.claim);
    if (!claim || !item.sourceIds.length || item.sourceIds.some(id => !sources.has(id))
      || item.sourceIds.some(id => policies.has(id) && !value.usedPolicyIds.includes(id))) return false;
    let start = draft.indexOf(claim);
    if (start < 0) return false;
    while (start >= 0) {
      covered.fill(1, start, start + claim.length);
      citedSpans.push({ start, end: start + claim.length, sourceIds: item.sourceIds });
      start = draft.indexOf(claim, start + claim.length);
    }
  }
  // Only a closed set of courtesy sentences and the sign-off need no source.
  // Questions and instructions also need context/policy support, avoiding a
  // punctuation-based escape for assertions phrased as leading questions.
  const parts = draft.matchAll(/[^.!?]+(?:[.!?]+|$)/g);
  for (const part of parts) {
    if (COURTESY.test(part[0].trim())) continue;
    // Compute account-status scope over the whole sentence, so splitting an
    // assertion between several claimed excerpts cannot evade the boundary.
    if (/\b(?:your|the)\s+(?:account|withdrawal|kyc|verification|earnings|reward balance|task status)\b[^.!?\n]*\b(?:is|are|was|were|has|have|will|received|approved|completed|queued|pending|verified|processed)\b/i.test(part[0])
      && !/^(?:you (?:said|reported|mentioned)|according to your message)\b/i.test(part[0].trim())
      // A complete scoped disclaimer declines certainty; it does not assert
      // an account status. It still needs full supplied-source coverage below.
      && !isCompleteUncertaintyDeclaration(part[0].trim())
      && !citedSpans.some(span => span.start <= part.index && span.end >= part.index + part[0].trimEnd().length && span.sourceIds.some(id => evidence.get(id)?.scope?.subject === "ulo_account"))) return false;
    let index = part.index;
    for (const character of part[0]) {
      if (/[\p{L}\p{N}]/u.test(character) && !covered[index]) return false;
      index += character.length;
    }
  }
  return true;
}

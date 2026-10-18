// Every substantive span is covered by an exact reply excerpt and supplied
// citations. The server computes coverage; a model cannot opt out of it by
// classifying its own assertions as nonfactual or returning an empty list.
import { normalizeClaimText as normalize, isSupportCourtesy, supportCourtesyPrefixLength } from "./support-reply-courtesy.mjs";

const STOPWORDS = new Set(("a an and are as at be been but by did do does for from had has have he her here hers him his how i if in into is it its let me my of on or our ours she so than that the their them then there these they this those to us was we were what when where which who why with you your yours use using please thanks hello hi regards best").split(" "));
const STATUS_WORDS = new Set("active approved complete completed filed fixed paid pending processed queued received rejected sent verified".split(" "));
const NEGATIVE_WORDS = new Set("cannot never no not unless without".split(" "));

function contentTokens(value) {
  return new Set((String(value ?? "").normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter(token => (token.length > 2 || /^\d+$/u.test(token)) && !STOPWORDS.has(token)));
}

function isSafeContextPrompt(value) {
  const text = normalize(value).toLowerCase().replace(/[.!?]+$/u, "").trim();
  // These exact prompts ask the customer to provide context. General status
  // questions such as "Is this account verified?" must have relevant evidence.
  return /^(?:how can (?:i|we) help you(?: today)?|what do you see in (?:the|your) (?:app|screen|page)|is this a separate device)$/u.test(text);
}

function polarityMatches(claim, sourceText) {
  const claimTokens = contentTokens(claim);
  const sourceTokens = contentTokens(sourceText);
  const claimNegative = [...claimTokens].some(token => NEGATIVE_WORDS.has(token))
    || /\b(?:can't|cannot|didn't|doesn't|don't|isn't|aren't|wasn't|weren't|won't|wouldn't|shouldn't|couldn't|hasn't|haven't|hadn't)\b/u.test(claim.toLowerCase());
  const sourceNegative = [...sourceTokens].some(token => NEGATIVE_WORDS.has(token))
    || /\b(?:can't|cannot|didn't|doesn't|don't|isn't|aren't|wasn't|weren't|won't|wouldn't|shouldn't|couldn't|hasn't|haven't|hadn't)\b/u.test(String(sourceText ?? "").toLowerCase());
  return claimNegative === sourceNegative;
}

function claimHasSourceSupport(claim, sourceIds, sourceTexts, evidenceById) {
  if (isSafeContextPrompt(claim)) return true;
  const claimTokens = contentTokens(claim);
  if (!claimTokens.size) return false;
  const requiredMatches = Math.max(2, Math.ceil(claimTokens.size * 0.6));
  for (const sourceId of sourceIds) {
    const sourceText = sourceTexts.get(sourceId);
    const sourceTokens = contentTokens(sourceText);
    if (!polarityMatches(claim, sourceText)) continue;
    let matches = 0;
    for (const token of claimTokens) if (sourceTokens.has(token)) matches += 1;
    if (matches >= requiredMatches) return true;
  }

  // Current account states have a stronger pre-existing scope check below.
  // Permit a sparse, server-read value such as "queued" to support that exact
  // status word only when the cited evidence explicitly carries account scope.
  const hasAccountStatus = /\b(?:your|the)\s+(?:account|withdrawal|kyc|verification|earnings|reward balance|task status)\b[^.!?\n]*\b(?:is|are|was|were|has|have|will|received|approved|completed|queued|pending|verified|processed)\b/i.test(claim);
  if (!hasAccountStatus) return false;
  for (const sourceId of sourceIds) {
    const item = evidenceById.get(sourceId);
    if (item?.scope?.subject !== "ulo_account") continue;
    const valueTokens = contentTokens(JSON.stringify(item.value));
    if (!polarityMatches(claim, JSON.stringify(item.value))) continue;
    if ([...claimTokens].some(token => STATUS_WORDS.has(token) && valueTokens.has(token))) return true;
  }
  return false;
}

export function validateClaimGrounding(value, packet) {
  if (!value.customerDraft) return true;
  const draft = normalize(value.customerDraft);
  const policyItems = packet.policies ?? [];
  const policies = new Set(policyItems.map(item => item.policyId));
  const evidence = new Map((packet.evidence ?? []).filter(item => item.value !== null && item.value !== undefined && item.state !== "unknown").map(item => [item.id, item]));
  const transcriptItems = packet.transcript ?? [];
  const messages = new Set(transcriptItems.map(item => item.id).filter(id => typeof id === "string"));
  const sources = new Set([...policies, ...evidence.keys(), ...messages]);
  const sourceTexts = new Map();
  for (const item of policyItems) if (typeof item.policyId === "string") sourceTexts.set(item.policyId, item.content ?? "");
  for (const item of evidence.values()) sourceTexts.set(item.id, `${item.key ?? ""} ${JSON.stringify(item.value)}`);
  for (const item of transcriptItems) if (typeof item.id === "string") sourceTexts.set(item.id, item.body ?? item.text ?? item.content ?? "");
  const covered = new Uint8Array(draft.length);
  const citedSpans = [];
  for (const item of value.claimSupport) {
    const claim = normalize(item.claim);
    if (!claim || !item.sourceIds.length || item.sourceIds.some(id => !sources.has(id))
      || item.sourceIds.some(id => policies.has(id) && !value.usedPolicyIds.includes(id))
      || !claimHasSourceSupport(claim, item.sourceIds, sourceTexts, evidence)) return false;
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
    if (isSupportCourtesy(part[0])) continue;
    const prefixLength = supportCourtesyPrefixLength(part[0]);
    covered.fill(1, part.index, part.index + prefixLength);
    const substantive = part[0].slice(prefixLength);
    if (prefixLength && isSupportCourtesy(substantive)) continue;
    const substantiveStart = part.index + prefixLength + (substantive.match(/^\s*/)?.[0].length ?? 0);
    // Compute account-status scope over the whole sentence, so splitting an
    // assertion between several claimed excerpts cannot evade the boundary.
    if (/\b(?:your|the)\s+(?:account|withdrawal|kyc|verification|earnings|reward balance|task status)\b[^.!?\n]*\b(?:is|are|was|were|has|have|will|received|approved|completed|queued|pending|verified|processed)\b/i.test(substantive)
      && !/^(?:you (?:said|reported|mentioned)|according to your message)\b/i.test(substantive.trim())
      && !citedSpans.some(span => span.start <= substantiveStart && span.end >= part.index + part[0].trimEnd().length && span.sourceIds.some(id => evidence.get(id)?.scope?.subject === "ulo_account"))) return false;
    let index = part.index;
    for (const character of part[0]) {
      if (/[\p{L}\p{N}]/u.test(character) && !covered[index]) return false;
      index += character.length;
    }
  }
  return true;
}

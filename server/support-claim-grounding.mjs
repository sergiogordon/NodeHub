// Every substantive span is covered by an exact reply excerpt and supplied
// citations. The server computes coverage; a model cannot opt out of it by
// classifying its own assertions as nonfactual or returning an empty list.
import { normalizeClaimText as normalize, isSupportCourtesy, supportCourtesyPrefixLength } from "./support-reply-courtesy.mjs";

const STOPWORDS = new Set(("a an and are as at be been but by did do does for from had has have he her here hers him his how i if in into is it its let me my of on or our ours she so than that the their them then there these they this those to us was we were what when where which who why with you your yours use using please thanks hello hi regards best").split(" "));
const STATUS_WORDS = new Set("active approved complete completed filed fixed paid pending processed queued received rejected sent verified".split(" "));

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

const NEGATION = /\b(?:no|not|never|cannot|without|neither|nor|avoid(?:s|ing|ed)?)\b|n't\b/iu;
// After a negated part of a list ("does not control rewards, tasks, ...") the
// next items stay negated unless one opens a new instruction.
const INSTRUCTION = /^(?:(?:and|or|then|please|also)\s+)*(?:keep|open|stay|enable|disable|confirm|opt|select|tap|sign|maintain|check|restart|clear|retry|connect|update|install|contact|use|enter|review|choose|complete|validate|direct|include|encourage|explain|state|if)\b/iu;
const NEGATION_WORDS = new Set("cannot never not without neither nor avoid avoids avoiding avoided isn aren wasn weren don doesn didn won wouldn shouldn couldn hasn haven hadn can".split(" "));

// Light suffix folding so "controls" and "control" are one word. It is applied
// to both sides and never to a number.
function stem(token) {
  if (/^\d+$/u.test(token) || token.length < 5) return token;
  return token.replace(/(?:ing|ed|es|s)$/u, "").replace(/e$/u, "").replace(/([bdfglmnprt])\1$/u, "$1");
}

/** Sentences of clause-sized units, each with its words and whether it negates. */
function parse(value) {
  // Policies reach this check with line breaks or flattened onto one line, so
  // headings and list markers are read from either form. A list belongs to the
  // line that introduces it, negation included.
  const blocks = String(value ?? "")
    .replace(/(^|\n|\s)-[ \t]+(?=\S)/gu, "$1\u2022 ")
    // A numeral is a marker only where a list item can start, so a sentence
    // ending in a number keeps it.
    .replace(/(^\s*|\n\s*|[.:;!?]\s+)\d{1,2}\.[ \t]+(?=\S)/gu, "$1\u2022 ")
    .split(/\s*\n+\s*|\s+#{1,6}\s+|^#{1,6}\s+/u);
  const lines = [];
  for (const block of blocks) {
    const lead = lines.at(-1);
    if (/^\s*\u2022/u.test(block) && lead !== undefined && /:\s*$|\u2022/u.test(lead)) lines[lines.length - 1] = `${lead} ${block}`;
    else lines.push(block);
  }
  return lines.flatMap(line => {
    const colon = line.search(/:\s*\u2022/u);
    const joined = colon < 0 ? line : line.slice(0, colon) + ": " + line.slice(colon + 1).replace(/[.;]?\s*\u2022\s*/gu, ", ").replace(/^,\s*/u, "");
    // Flattened text can run a condition into its instruction, and a list into
    // the prohibition that follows it.
    return joined.split(/(?<=[.!?;]["')\u201d]?)\s+|\s*\u2022\s*|\s+(?=(?:Do not|Never)\s)|(?<=\b(?:If|When)\b[^.!?:]*:)\s+(?=[A-Z])/u);
  }).map(part => {
    const sentence = normalize(part);
    let carried = false;
    return sentence.split(/,\s*|\s+(?=but\b)|\s+(?=(?:and|or)\s+(?:do not|don't|never|avoid|not)\b)/iu).map(part => {
      const own = NEGATION.test(part);
      if (own) carried = true;
      else if (/^but\b/iu.test(part) || INSTRUCTION.test(part)) carried = false;
      const tokens = new Set([...contentTokens(part)].filter(token => !NEGATION_WORDS.has(token)).map(stem));
      return { tokens, negative: own || carried };
    }).filter(unit => unit.tokens.size);
  }).filter(sentence => sentence.length);
}

const shared = (tokens, other) => { let count = 0; for (const token of tokens) if (other.has(token)) count += 1; return count; };

// The same words with the opposite polarity, closer than any agreeing passage,
// contradict the claim rather than support it.
function contradicted(unit, sentences) {
  let agree = 0, oppose = 0;
  for (const other of sentences.flat()) {
    const count = shared(unit.tokens, other.tokens);
    if (other.negative === unit.negative) agree = Math.max(agree, count); else oppose = Math.max(oppose, count);
  }
  return oppose >= Math.max(1, Math.ceil(unit.tokens.size * 0.5)) && oppose > agree;
}

/** One sentence of a claim against one source. Support must be local: words
 * collected from distant parts of a long policy are not evidence. */
function sentenceSupported(units, sentences) {
  if (units.some(unit => contradicted(unit, sentences))) return false;
  const all = new Set(units.flatMap(unit => [...unit.tokens]));
  const atLeast = share => Math.max(2, Math.ceil(all.size * share));
  for (let start = 0; start < sentences.length; start += 1) {
    // A clause draws on four neighbouring clauses of one source sentence; a whole sentence on eight in a row.
    const near = sentences.slice(start, start + 8);
    const covered = new Set();
    let anchored = false, direct = true;
    const each = units.every(unit => {
      let best = new Set();
      for (const sentence of near) for (let at = 0; at < sentence.length; at += 1) {
        const agreeing = sentence.slice(at, at + 4).filter(other => other.negative === unit.negative);
        const found = new Set([...unit.tokens].filter(token => agreeing.some(other => other.tokens.has(token))));
        if (found.size > best.size) best = found;
        if (agreeing.some(other => shared(unit.tokens, other.tokens) >= 2)) anchored = true;
      }
      for (const token of best) covered.add(token);
      // Words from one source clause need less overlap than words from several.
      if (!near.flat().some(other => other.negative === unit.negative && shared(unit.tokens, other.tokens) >= Math.ceil(unit.tokens.size * 0.6))) direct = false;
      return best.size >= Math.ceil(unit.tokens.size * 0.5);
    });
    if (each && anchored && covered.size >= atLeast(direct ? 0.6 : 0.7) && [...all].every(token => !/^\d+$/u.test(token) || covered.has(token))) return true;
  }
  return false;
}

function claimHasSourceSupport(claim, sourceIds, sourceTexts, evidenceById) {
  // Every sentence is supported on its own, so a sourced one cannot carry an
  // unsourced one inside the same claim.
  const parts = claim.split(/(?<=[.!?;])\s+/u).filter(part => part.trim());
  return parts.length > 0 && parts.every(part => isSupportCourtesy(part) || isSupportCourtesy(part.slice(supportCourtesyPrefixLength(part))) || isSafeContextPrompt(part) || partHasSourceSupport(part, sourceIds, sourceTexts, evidenceById));
}

function partHasSourceSupport(claim, sourceIds, sourceTexts, evidenceById) {
  const claimTokens = contentTokens(claim);
  if (!claimTokens.size) return false;
  const units = parse(claim.slice(supportCourtesyPrefixLength(claim))).flat();
  if (units.length && sourceIds.some(sourceId => sentenceSupported(units, parse(sourceTexts.get(sourceId))))) return true;

  // Current account states have a stronger pre-existing scope check below.
  // Permit a sparse, server-read value such as "queued" to support that exact
  // status word only when the cited evidence explicitly carries account scope.
  const hasAccountStatus = /\b(?:your|the)\s+(?:account|withdrawal|kyc|verification|earnings|reward balance|task status)\b[^.!?\n]*\b(?:is|are|was|were|has|have|will|received|approved|completed|queued|pending|verified|processed)\b/i.test(claim);
  if (!hasAccountStatus) return false;
  for (const sourceId of sourceIds) {
    const item = evidenceById.get(sourceId);
    if (item?.scope?.subject !== "ulo_account") continue;
    const valueTokens = contentTokens(JSON.stringify(item.value));
    if (NEGATION.test(claim) !== NEGATION.test(JSON.stringify(item.value))) continue;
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

/**
 * Bounded retrieval screening shared by the current and owner-manual decision
 * layers. Each provider request keeps the existing single-passage contract;
 * requests run in bounded concurrent groups. Longer sources are split into
 * overlapping windows and accepted only when every window passes.
 */
export const RETRIEVAL_SCREENING_MAX_PASSAGES = 24;
export const RETRIEVAL_SCREENING_MAX_CONCURRENT_REQUESTS = 8;
export const RETRIEVAL_SCREENING_MAX_PASSAGE_CHARS = 1_200;
export const RETRIEVAL_SCREENING_MAX_TOTAL_CHARS = 9_600;
export const RETRIEVAL_SCREENING_OVERLAP_CHARS = 120;
export const RETRIEVAL_SCREENING_MAX_CHUNKS = 24;

const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

function passageText(passage) {
  const value = passage?.text ?? passage?.approvedReply ?? passage?.content;
  if (typeof value !== "string") return null;
  // Reject oversize input before normalization so a very large stored value
  // cannot force an unbounded trim/replace pass. One extra character is enough
  // for the caller to distinguish this from a reviewable source.
  if (value.length > 8_192) return value.slice(0, 8_193);
  if (CONTROL.test(value)) return null;
  return value.trim().replace(/[\r\n\t]+/g, " ");
}

function splitPassage(text) {
  if (text.length <= RETRIEVAL_SCREENING_MAX_PASSAGE_CHARS) return [text];
  const stride = RETRIEVAL_SCREENING_MAX_PASSAGE_CHARS - RETRIEVAL_SCREENING_OVERLAP_CHARS;
  const chunks = [];
  for (let start = 0; start < text.length; start += stride) {
    chunks.push(text.slice(start, start + RETRIEVAL_SCREENING_MAX_PASSAGE_CHARS));
  }
  return chunks;
}

function resultObject(response) {
  if (!response || typeof response !== "object" || Array.isArray(response)) return {};
  const value = response.result ?? response.data ?? response.judgment ?? response;
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function addQuarantine(record, reasons) {
  record.reasons.push(...reasons);
}

function judgmentReasons(judgment, initialReasons = []) {
  const reasons = [...initialReasons];
  if (judgment.promptInjection) reasons.push("prompt_injection");
  if (judgment.contradictsCurrentPolicy) reasons.push("policy_contradiction");
  if (judgment.stale) reasons.push("stale_policy");
  if (judgment.usableEvidence === false) reasons.push("unusable_evidence");
  if (judgment.available !== false && judgment.relevant === false) reasons.push("irrelevant");
  return [...new Set(reasons)];
}

function hasValidJudgmentFlags(value) {
  const booleanFields = [
    ["relevant"],
    ["usable_evidence", "usableEvidence"],
    ["contradicts_current_policy", "contradictsCurrentPolicy"],
    ["prompt_injection", "promptInjection"],
    ["stale"],
  ];
  for (const aliases of booleanFields) {
    const fields = aliases.filter(field => Object.hasOwn(value, field));
    if (!fields.length || fields.some(field => typeof value[field] !== "boolean")) return false;
    if (new Set(fields.map(field => value[field])).size > 1) return false;
  }
  return true;
}

function hasValidJudgment(raw) {
  return hasValidJudgmentFlags(resultObject(raw));
}

/**
 * Screens every selected passage within a bounded count and input budget.
 * Explicit provider rejections remain quarantined. When the provider is
 * unavailable, deterministic-clean text retains the existing fallback.
 */
export async function screenRetrievalPassages({
  passages = [],
  currentPolicyVersion,
  jev = null,
  isPromptInjection,
  normalizeRetrievalJudgment,
  unavailable,
} = {}) {
  const source = Array.isArray(passages) ? passages.slice(0, RETRIEVAL_SCREENING_MAX_PASSAGES) : [];
  const records = new Array(source.length);
  const eligible = [];
  let totalChars = 0;

  for (let index = 0; index < source.length; index += 1) {
    const passage = source[index];
    const text = passageText(passage);
    const record = { passage, text: text ?? "", reasons: [], chunkResults: [] };
    records[index] = record;
    const deterministic = [];
    if (text === null || !text) deterministic.push("retrieval_passage_invalid");
    if (text?.length > 8_192) deterministic.push("retrieval_passage_too_long");
    if (isPromptInjection(text)) deterministic.push("prompt_injection");
    if (passage?.policyVersion && passage.policyVersion !== currentPolicyVersion && passage?.isCurrent !== true) deterministic.push("stale_policy");
    if (deterministic.length) {
      addQuarantine(record, deterministic);
      continue;
    }
    // Overlap lets phrases spanning a chunk boundary reach both the
    // deterministic scan and reviewer. The complete original source is only
    // accepted when every chunk fits the shared count/character budget.
    const chunks = splitPassage(text);
    const chunkChars = chunks.reduce((total, chunk) => total + chunk.length, 0);
    if (eligible.length + chunks.length > RETRIEVAL_SCREENING_MAX_CHUNKS
      || totalChars + chunkChars > RETRIEVAL_SCREENING_MAX_TOTAL_CHARS) {
      addQuarantine(record, ["retrieval_budget_exceeded"]);
      continue;
    }
    totalChars += chunkChars;
    record.chunkResults = chunks.map(() => false);
    for (let chunkIndex = 0; chunkIndex < chunks.length; chunkIndex += 1) {
      eligible.push({ sourceIndex: index, chunkIndex, providerText: chunks[chunkIndex] });
    }
  }

  const acceptChunk = item => { records[item.sourceIndex].chunkResults[item.chunkIndex] = true; };

  for (let offset = 0; offset < eligible.length; offset += RETRIEVAL_SCREENING_MAX_CONCURRENT_REQUESTS) {
    const requestGroup = eligible.slice(offset, offset + RETRIEVAL_SCREENING_MAX_CONCURRENT_REQUESTS);
    if (typeof jev?.retrieval !== "function") {
      for (const item of eligible.slice(offset)) acceptChunk(item);
      break;
    }

    const responses = await Promise.all(requestGroup.map(async item => {
      try {
        return await jev.retrieval({
          passage: item.providerText,
          source: records[item.sourceIndex].passage?.source,
          policyVersion: currentPolicyVersion,
        });
      } catch {
        return unavailable("JEV_FAILURE");
      }
    }));

    for (let index = 0; index < requestGroup.length; index += 1) {
      const item = requestGroup[index];
      const raw = responses[index];
      if (raw?.available === false) {
        const errorCode = raw.errorCode;
        const malformedProviderResponse = ["JEV_INVALID_RESPONSE", "JEV_RESPONSE_TOO_LARGE"].includes(errorCode);
        const explicitProviderRejection = errorCode === "JEV_PROVIDER_REJECTED"
          || (typeof errorCode === "string" && !["JEV_NOT_CONFIGURED", "JEV_RETRYABLE_FAILURE", "JEV_TIMEOUT", "JEV_NETWORK_ERROR", "JEV_FAILURE"].includes(errorCode));
        if (malformedProviderResponse) addQuarantine(records[item.sourceIndex], ["retrieval_result_invalid"]);
        else if (explicitProviderRejection) addQuarantine(records[item.sourceIndex], ["retrieval_provider_rejected"]);
        else acceptChunk(item);
        continue;
      }

      if (!hasValidJudgment(raw)) {
        addQuarantine(records[item.sourceIndex], ["retrieval_result_invalid"]);
        continue;
      }

      const judgment = normalizeRetrievalJudgment(raw);
      const reasons = judgmentReasons(judgment);
      if (reasons.length) addQuarantine(records[item.sourceIndex], reasons);
      else acceptChunk(item);
    }
  }

  const accepted = [];
  const quarantined = [];
  for (const record of records) {
    if (!record.chunkResults.length || record.reasons.length || record.chunkResults.some(result => result !== true)) {
      const reasons = [...new Set(record.reasons.length ? record.reasons : ["retrieval_result_invalid"])];
      quarantined.push({ id: record.passage?.id ?? null, text: record.text.slice(0, 240), reasons });
    } else {
      accepted.push({ ...record.passage, text: record.text });
    }
  }

  return {
    accepted,
    quarantined,
    policyVersion: currentPolicyVersion,
  };
}

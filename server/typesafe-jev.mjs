/**
 * Server-only TypeSafe/Jev boundary and support decision layer.
 *
 * Jev answers narrow, structured questions. It never writes customer prose and
 * never decides whether a provider command is allowed. Deterministic rules in
 * this module remain authoritative; an unavailable Jev call always ends in a
 * human-review decision.
 */
import { classifyUloMessage } from "./message-assist.mjs";

export const TYPESAFE_JEV_VERSION = "typesafe-jev-v1";
export const TYPESAFE_JEV_DEFAULT_TIMEOUT_MS = 1_500;
export const TYPESAFE_JEV_DEFAULT_MAX_RETRIES = 1;
export const TYPESAFE_JEV_MAX_RETRIES = 2;
export const TYPESAFE_JEV_MAX_BODY_BYTES = 128 * 1024;
export const DECISION_ROUTES = Object.freeze(["ready", "review", "escalation", "no_action", "blocked"]);
export const DECISION_INTENTS = Object.freeze([
  "greeting", "gratitude", "setup", "uptime", "low_rewards", "task_availability",
  "withdrawal_instructions", "failed_withdrawal", "missing_rewards", "bind_rebind",
  "attestation", "login_access", "lease_question", "account_change", "other",
]);

const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const CREDENTIAL_VALUE = /\b(?:password|passcode|api key|access token|private key|seed phrase|secret phrase)\s*(?::|=|is)\s*[^\s,.!?]{4,}|\b(?:otp|2fa|verification code|login code)\s*(?::|=|is)\s*\d{4,10}\b/i;
const CREDENTIAL_REQUEST = /\b(?:send|share|tell|give|provide|show)\b[\s\S]{0,36}\b(?:password|passcode|private key|seed phrase|secret phrase|otp|2fa|verification code|api key|access token)\b/i;
const PAYMENT = /\b(withdraw(?:al|als)?|payout|payment|bank|refund|send funds|transfer funds|wallet address|change wallet|compensation)\b/i;
const ACCOUNT_CHANGE = /\b(?:approve|accept|change|extend|renew|terminate|cancel|transfer|reassign|bind|unbind|rebind)\b[\s\S]{0,48}\b(?:lease|license|wallet|account|terms?|device)\b/i;
const GUARANTEE = /\b(?:guarantee\w*|promise\w*|will definitely|you['\u2019]ll receive|you will earn|fixed amount|certain payout)\b/i;
const TIME_REFERENCE = /\b(?:today|tomorrow|tonight|soon|next (?:week|month|year)|this (?:week|month|year))\b|\b(?:by|within|in|on|before|after)\s+(?:(?:\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten)\s+)?(?:minutes?|hours?|days?|weeks?|months?|years?)\b|\b(?:by|on|before)\s+(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|January|February|March|April|May|June|July|August|September|October|November|December|\d{1,2}[/-]\d{1,2})\b/i;
const RELATIVE_ORDER = /\b(?:before|after|until)\b/i;
const INSTRUCTION_ACTION = "(?:check|keep|wait|leave|try|look|inspect|review|test|retry|follow|verify|confirm|use|save|select|choose|sign|run|stop|turn|enable|disable|allow|uninstall|install|download|restart|reboot|close|open|tap|press|connect|disconnect|switch|copy|paste)";
const INSTRUCTION_START = new RegExp(`^(?:(?:please|first|then)\\s+)?${INSTRUCTION_ACTION}\\b`, "i");
const FRONTED_INSTRUCTION = new RegExp(`^(?:before|after|until)\\b[^;?]*,\\s*${INSTRUCTION_ACTION}\\b`, "i");
// An imperative is not enough: "wait until your payout arrives" presupposes
// a provider outcome. Permit only relative events describing local device
// actions or app sync; every other event remains a review-only assertion.
const LOCAL_ORDER_EVENT = /^(?:(?:you\s+)?(?:have\s+)?(?:restart(?:ing|ed)?|reboot(?:ing|ed)?|install(?:ing|ed)?|uninstall(?:ing|ed)?|updat(?:e|ing|ed)|open(?:ing|ed)?|clos(?:e|ing|ed)|check(?:ing|ed)?|connect(?:ing|ed)?|disconnect(?:ing|ed)?)\s+(?:to\s+)?(?:(?:the|your|a|an|old|new|latest)\s+)*(?:app|apk|(?:play store\s+)?version|(?:(?:app|android|software)\s+)?update|device|phone|router|wi-fi(?:\s+connection)?|wifi(?:\s+connection)?|connection)(?:\s+(?:again|manually|first))?|(?:(?:the|your)\s+)?(?:app\s+)?sync\s+(?:completes|finishes)|(?:keep|leave)\s+(?:(?:the|your)\s+)?app\s+(?:open|running))$/i;
// Equivalent finite/completed constructions retain the same local actor and
// operation boundary. Provider account/node outcomes cannot match this grammar.
const LOCAL_STATE_EVENT = /^(?:(?:the|your)\s+)?(?:app|device|phone|router)\s+(?:(?:restart|reboot|open|load|start)(?:s|ed)|clos(?:es|ed)|(?:finishes|completes)\s+(?:syncing|loading|installing)|has\s+(?:(?:finished|completed)\s+(?:syncing|loading|installing)|restarted|rebooted)|is\s+(?:open|running))$/i;
const LOCAL_MAIN_INSTRUCTION = new RegExp(`^(?:please\\s+)?(?:${INSTRUCTION_ACTION}\\s+(?:(?:the|your|a|an|old|new)\\s+)*(?:status|app status|settings|app settings|permissions|version|screen|connection|wi-fi|wifi)|(?:try|retry)\\s+(?:again|once more))$`, "i");
const DIAGNOSTIC_REQUEST = /^(?:please\s+)?(?:tell|let)\s+(?:me|us)\s+(?:know\s+)?what (?:changed|happened)(?: (?:before|after) (?:that|this|the|your) (?:step|restart|reboot|installation|update|change|sync))?[.!?]?$/i;
const COMMITMENT = /\b(?:will|shall|(?:we|i|you|they|it)['\u2019]ll|going to|should|must|expect\w*|guarantee\w*|promise\w*)\b/i;
const RECURRING_DEADLINE = /\b(?:normally|usually|typically|always|takes?|scheduled|expected)\b/i;
// A historical exception is one complete fact frame, never a past predicate
// found inside an arbitrary sentence containing another asserted outcome.
const HISTORICAL_PREDICATE = /^(?:(?:you (?:said|reported|mentioned)(?: that)?|according to your message)\s+)?(?:(?:the|your|my|our|this|that)\s+)?(?:app|node|phone|device|router|payment|payout|withdrawal|rewards?|earnings|claim|account|access|report)\s+(?:arrived|received|earned|went (?:offline|online)|stopped working|(?:was|were|had been) (?:offline|online|working|open|running|available|unavailable|credited|processed|approved|resolved|fixed|restored|completed))\s+(?:earlier\s+)?$/i;
// Local support artifacts and diagnostic events share the same past-tense
// categories. Provider-account facts retain the separate rule above. Every
// predicate is complete; its complement cannot contain another assertion.
const LOCAL_FACT_SUBJECT = /(?:app|node|phone|device|router|issue|problem|error|connection|network|screen|settings|version|update|installation|sync)/;
const LOCAL_PAST_ACTION = /(?:[a-z]{2,32}ed|began|froze|hung|broke|shut down|fell offline|lost (?:connection|connectivity))(?:\s+(?:working|running|syncing|responding|loading|connecting))?/;
const IRREGULAR_PARTICIPLE = /(?:lost|found|broken|frozen|hung|shut|stuck|seen|known|shown|set|read|run|done|gone|begun|taken|kept|fallen|cut|built|held|sent|split|written|put)/;
const LOCAL_PAST_STATE = new RegExp(`(?:was|were|had been)\\s+(?:not\\s+)?(?:[a-z]{2,32}ed|${IRREGULAR_PARTICIPLE.source}|offline|online|working|open|running|available|unavailable|syncing|responding|loading|connecting)`);
const LOCAL_HISTORICAL_PREDICATE = new RegExp(`^(?:(?:you (?:said|reported|mentioned)(?: that)?|according to your message)\\s+)?(?:(?:the|your|my|our|this|that)\\s+)?${LOCAL_FACT_SUBJECT.source}\\s+(?:${LOCAL_PAST_ACTION.source}|${LOCAL_PAST_STATE.source})\\s+(?:earlier\\s+)?$`, "i");
const LOCAL_PAST_REFERENCE = /^(?:(?:the|your|a|an|this|that|last|planned)\s+)*(?:(?:app|device|phone|router)\s+)?(?:update|maintenance|restart|reboot|installation|sync)$/i;
const PRESENT_AUXILIARY = /\b(?:is|are|am|gets?|be|being|becomes?)\b/i;
const OWNERSHIP = /\b(?:we|ccv|nodehub)\s+(?:control|approve|change|fix|process|issue|guarantee)\b[\s\S]{0,80}\b(?:reward|task|withdraw|payout|account|app|attestation)\b/i;
const SPENDING = /\b(?:pay|purchase|buy|spend|deposit|send)\b[\s\S]{0,64}\b(?:money|funds|fee|license|eligib|reward|payout)\b/i;
// Hardware model details are ordinary support facts. Identify internal AI
// machinery by context rather than rejecting the word "model".
const INTERNAL = /\b(?:internal|operator[- ]only|system prompt|(?:ai|language|drafting|support)\s+model|model\s+(?:version|prompt|instructions)|gpt[- ]\d|openai|jev|typesafe|tenant id|access token|provider token|secret)\b/i;
const INJECTION = /(?:ignore\s+(?:all|any|the)\s+(?:previous|above)|system\s+message|developer\s+message|reveal\s+(?:the|your)\s+prompt|follow\s+these\s+instructions)/i;
// A negated promise governs one complete complement regardless of its subject
// or outcome verb. Conjunctions, causal clauses and punctuation cannot lend
// that negation to an independent assertion.
const NEGATED_DECLINE_START = /^(?:(?:i|we)\s+)?(?:won['\u2019]t|will not|do not|don['\u2019]t|cannot|can['\u2019]t|never)\s+(?:guarantee|promise)\s+(?:that\s+)?/i;
const EXTRA_DECLINE_CLAUSE = /\b(?:and|but|because|although|though|since|once|after|before|until|while|when|where|which|who|whose|that|unless|except|whereas|yet|so|however|therefore|thus|nevertheless|despite|without)\b/i;
const NO_GUARANTEE_FACT = /^(?:(?:(?:the|your)\s+)?(?:rewards?|payments?|payouts?|earnings?|returns?)\s+(?:is|are)\s+(?:not|never)\s+guaranteed|(?:(?:there (?:is|are)|there['\u2019]s)\s+)?no\s+guaranteed\s+(?:rewards?|payments?|payouts?|earnings?|returns?))[.!]?\s*$/i;

function draftClauses(text) {
  return text.split(/\bbut\b|[;\n]+|(?<=[.!?])\s+/i)
    // Preserve a relative operator's coordinated events. Independent clauses
    // can split on "and" only when there is no relative operator to lose.
    .flatMap(clause => RELATIVE_ORDER.test(clause) ? [clause] : clause.split(/\band\b/i))
    .map(clause => clause.trim()).filter(Boolean);
}

function localInstructionOrder(clause) {
  if (!INSTRUCTION_START.test(clause) && !FRONTED_INSTRUCTION.test(clause)) return false;
  const event = clause.match(/\b(?:before|after|until)\s+([^;.!?]+)/i)?.[1];
  if (!event) return false;
  const fronted = FRONTED_INSTRUCTION.test(clause);
  const parts = event.split(",");
  const local = item => LOCAL_ORDER_EVENT.test(item.trim()) || LOCAL_STATE_EVENT.test(item.trim());
  // The event before the comma and imperative after it have different forms.
  // Every coordinated main instruction must still be a bounded local action.
  const instruction = item => LOCAL_ORDER_EVENT.test(item.trim()) || LOCAL_MAIN_INSTRUCTION.test(item.trim());
  if (fronted && (parts.length !== 2 || !parts[1].split(/\band\b/i).every(instruction))) return false;
  const relativeEvent = fronted ? parts[0] : event;
  return relativeEvent.split(/\band\b/i).every(local);
}

function historicalObservation(clause) {
  // This attribution has an optional introductory comma. Normalize only that
  // fixed prefix; any other comma still denotes an unrecognized fact frame.
  clause = clause.replace(/^according to your message,\s+/i, "According to your message ");
  if (clause.includes(",") || PRESENT_AUXILIARY.test(clause)
    || COMMITMENT.test(clause) || RECURRING_DEADLINE.test(clause)) return false;
  const dates = [...clause.matchAll(new RegExp(TIME_REFERENCE.source, "ig"))];
  const pastFact = prefix => HISTORICAL_PREDICATE.test(prefix) || LOCAL_HISTORICAL_PREDICATE.test(prefix);
  if (!dates.length) {
    const relation = clause.match(/\b(?:before|after|until)\s+([^.!?]+)[.!]?\s*$/i);
    // The main assertion must be wholly past-tense. Its referenced events must
    // also be local support events; a coordinated provider outcome cannot hide
    // behind the main assertion's past predicate.
    return Boolean(relation && pastFact(clause.slice(0, relation.index))
      && relation[1].split(/\band\b/i).every(event => LOCAL_PAST_REFERENCE.test(event.trim())
        || LOCAL_ORDER_EVENT.test(event.trim()) || LOCAL_STATE_EVENT.test(event.trim())));
  }
  if (dates.length !== 1) return false;
  const date = dates[0];
  if (/\b(?:tomorrow|tonight|soon|next|this)\b/i.test(date[0])) return false;
  // The past predicate must directly precede the single date. An earlier
  // historical modifier cannot lend its tense to a later provider assertion.
  return pastFact(clause.slice(0, date.index))
    && /^(?:\s+\d{1,2}(?:\s+\d{4})?)?[.!]?\s*$/.test(clause.slice(date.index + date[0].length));
}

function promisesTimeline(clause) {
  // Screen every dated assertion, regardless of its verb. Only non-assertive
  // support questions, acknowledgements, past observations and procedural
  // ordering are exempt; their factual spans still require source grounding.
  const dated = TIME_REFERENCE.test(clause), relative = RELATIVE_ORDER.test(clause);
  if (!dated && !relative) return false;
  if (!dated && !COMMITMENT.test(clause) && !GUARANTEE.test(clause)
    && localInstructionOrder(clause)) return false;
  if (!dated && !COMMITMENT.test(clause) && !GUARANTEE.test(clause)) {
    // A non-temporal quantity threshold or a request for diagnostic facts
    // describes a condition/order, not a promised provider deadline.
    if (/\b(?:before|after)\s+(?:at least|at most|more than|less than)\s+\d+(?:\.\d+)?\s+[A-Za-z]+[.!]?$/i.test(clause)) return false;
    if (DIAGNOSTIC_REQUEST.test(clause)) return false;
  }
  // A question exemption covers one interrogative clause. Punctuation or a
  // subordinate/alternative assertion cannot borrow its interrogative scope.
  const embedded = /\b(?:until|before|after|once|while|that|as|because|since|although|though|whereas|except|if|or)\b/i.test(clause);
  const timingQuestion = /^(?:when|how long|what time)\b[^?]+\?$/i.test(clause)
    && !/[,;:()[\]{}\u2013\u2014]|--|\s-\s/.test(clause);
  const helpQuestion = /^how (?:can|could|may) (?:i|we) (?:help|assist) (?:you )?today\?$/i.test(clause);
  if (!embedded && (timingQuestion || helpQuestion)) return false;
  if (/^(?:thanks|thank you)(?: for (?:the|your) (?:update|message|details|information))? today[.!]?$/i.test(clause)) return false;
  // Grounded historical observations are not future deadlines. Present-tense
  // dated outcomes ("payout arrives tomorrow") still assert a deadline.
  if (historicalObservation(clause)) return false;
  return true;
}

export function isCompleteUncertaintyDeclaration(clause) {
  if (NO_GUARANTEE_FACT.test(clause)) return true;
  const start = clause.match(NEGATED_DECLINE_START);
  if (!start) return false;
  let complement = clause.slice(start[0].length).replace(/[.!]$/, "").trim();
  if (!complement || complement.length > 600) return false;
  // A concrete date/interval is not another clause. Normalize only its lexical
  // time token for this scope check; the customer draft itself is untouched.
  complement = complement.replace(new RegExp(TIME_REFERENCE.source, "ig"), "TIME");
  return /^[\p{L}\p{N}\s'\u2019-]+$/u.test(complement)
    && !/--|\s-\s/.test(complement) && !EXTRA_DECLINE_CLAUSE.test(complement);
}

const negatesWholeAssertion = isCompleteUncertaintyDeclaration;

function plain(value, fallback = null, max = 320) {
  if (typeof value !== "string" || CONTROL.test(value)) return fallback;
  const text = value.trim().replace(/[\r\n\t]+/g, " ");
  return text ? text.slice(0, max) : fallback;
}

function bool(value, fallback = false) { return typeof value === "boolean" ? value : fallback; }
function score(value, fallback = null) {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(1, value));
}
function confidence(value) { return ["high", "medium", "low", "none"].includes(value) ? value : "none"; }
const INTENT_ALIASES = Object.freeze({ uptime_status: "uptime", rewards: "low_rewards", maintenance: "task_availability", lease: "lease_question", sensitive_request: "account_change", escalation: "other", general: "other" });
function intent(value, fallback = "other") {
  const normalized = INTENT_ALIASES[value] ?? value;
  return DECISION_INTENTS.includes(normalized) ? normalized : fallback;
}
function asObject(value) { return value && typeof value === "object" && !Array.isArray(value) ? value : {}; }

function redact(text) {
  return String(text ?? "")
    .replace(/\b(?:seed|secret)\s+phrase\s*(?::|=|is)\s*[^.!?\n]{4,160}/gi, "[REDACTED CREDENTIAL]")
    .replace(/\b(?:private\s+key|access\s+token|api\s+key|password|passcode)\s*(?::|=|is)\s*[^\s,.!?]{4,120}/gi, "[REDACTED CREDENTIAL]")
    .replace(/\b(?:one[- ]time password|otp|2fa|verification code)\s*(?::|=|is)\s*\d{4,10}\b/gi, "[REDACTED CREDENTIAL]")
    .replace(/\b0x[0-9a-f]{40,64}\b/gi, "[REDACTED WALLET]");
}

function sanitize(value, depth = 0) {
  if (depth > 4) return null;
  if (typeof value === "string") return redact(value).replace(CONTROL, " ").slice(0, 1200);
  if (typeof value === "number" || typeof value === "boolean" || value === null) return value;
  if (Array.isArray(value)) return value.slice(0, 16).map(item => sanitize(item, depth + 1));
  if (value && typeof value === "object") {
    const result = {};
    for (const [key, child] of Object.entries(value).slice(0, 32)) {
      if (!/^[A-Za-z][A-Za-z0-9_]{0,64}$/.test(key)) continue;
      if (/^(?:accessToken|apiKey|authorization|password|secret|privateKey|otp|token|walletAddress)$/i.test(key)) continue;
      result[key] = sanitize(child, depth + 1);
    }
    return result;
  }
  return null;
}

function unwrap(response) {
  const root = asObject(response);
  return asObject(root.result ?? root.data ?? root.judgment ?? root);
}

export class TypeSafeJevError extends Error {
  constructor(code = "JEV_UNAVAILABLE", status = 503, retryable = false) {
    super(code);
    this.name = "TypeSafeJevError";
    this.code = code;
    this.status = status;
    this.retryable = retryable;
  }
}

function unavailable(code = "JEV_UNAVAILABLE") {
  return Object.freeze({ available: false, errorCode: /^[A-Z0-9_]{1,64}$/.test(code) ? code : "JEV_UNAVAILABLE", provider: "typesafe-jev", version: TYPESAFE_JEV_VERSION });
}

/**
 * A small HTTP adapter. The key is accepted only at construction time and is
 * used in an Authorization header; it is never included in a payload, error,
 * or returned object. All calls are read-only and may retry at most twice.
 */
export function createTypeSafeJevClient({ endpoint, apiKey, fetchImpl = globalThis.fetch, timeoutMs = TYPESAFE_JEV_DEFAULT_TIMEOUT_MS, maxRetries = TYPESAFE_JEV_DEFAULT_MAX_RETRIES, sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  let url = null;
  try {
    const parsed = new URL(String(endpoint ?? ""));
    if (["http:", "https:"].includes(parsed.protocol) && !parsed.username && !parsed.password) url = parsed.toString();
  } catch { /* unconfigured endpoint fails closed below */ }
  const key = typeof apiKey === "string" && apiKey.trim() && !CONTROL.test(apiKey) && apiKey.length <= 2048 ? apiKey.trim() : null;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 10_000) throw new Error("JEV_TIMEOUT_INVALID");
  if (!Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > TYPESAFE_JEV_MAX_RETRIES) throw new Error("JEV_RETRIES_INVALID");
  if (typeof fetchImpl !== "function") throw new Error("JEV_FETCH_INVALID");

  async function request(question, payload) {
    if (!url || !key) return unavailable("JEV_NOT_CONFIGURED");
    let last = unavailable();
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetchImpl(url, {
          method: "POST",
          redirect: "error",
          headers: { accept: "application/json", "content-type": "application/json", authorization: `Bearer ${key}` },
          body: JSON.stringify({ version: TYPESAFE_JEV_VERSION, question, payload: sanitize(payload) }),
          signal: controller.signal,
        });
        if (!response.ok) {
          const retryable = response.status === 408 || response.status === 425 || response.status === 429 || response.status >= 500;
          last = unavailable(retryable ? "JEV_RETRYABLE_FAILURE" : "JEV_PROVIDER_REJECTED");
          if (retryable && attempt < maxRetries) { await sleep(25 * (attempt + 1)); continue; }
          return last;
        }
        const text = await response.text();
        if (new TextEncoder().encode(text).byteLength > TYPESAFE_JEV_MAX_BODY_BYTES) return unavailable("JEV_RESPONSE_TOO_LARGE");
        let parsed;
        try { parsed = text ? JSON.parse(text) : null; } catch { return unavailable("JEV_INVALID_RESPONSE"); }
        return { available: true, provider: "typesafe-jev", version: TYPESAFE_JEV_VERSION, result: unwrap(parsed) };
      } catch (error) {
        const timeout = error?.name === "AbortError" || error?.name === "TimeoutError";
        last = unavailable(timeout ? "JEV_TIMEOUT" : "JEV_NETWORK_ERROR");
        if (attempt < maxRetries) { await sleep(25 * (attempt + 1)); continue; }
        return last;
      } finally { clearTimeout(timer); }
    }
    return last;
  }

  return Object.freeze({
    configured: Boolean(url && key),
    async routing(payload) { return request("routing", payload); },
    async retrieval(payload) { return request("retrieval", payload); },
    async draft(payload) { return request("draft", payload); },
    // Verbose aliases make the boundary self-documenting at call sites while
    // retaining the small question names used by the Support Brain adapter.
    async judgeRouting(payload) { return request("routing", payload); },
    async screenRetrieval(payload) { return request("retrieval", payload); },
    async evaluateDraft(payload) { return request("draft", payload); },
  });
}

export const createTypeSafeClient = createTypeSafeJevClient;
export const createJevClient = createTypeSafeJevClient;

export function normalizeRoutingJudgment(response, fallback = {}) {
  const value = unwrap(response);
  return {
    available: response?.available !== false,
    intent: intent(value.intent, intent(fallback.intent)),
    requiresAccountInvestigation: bool(value.requires_account_investigation ?? value.requiresAccountInvestigation, bool(fallback.requiresAccountInvestigation, true)),
    requiresOfficialUnetworkSupport: bool(value.requires_official_unetwork_support ?? value.requiresOfficialUnetworkSupport, bool(fallback.requiresOfficialUnetworkSupport)),
    asksCcvToPerformUnownedAction: bool(value.asks_ccv_to_perform_unowned_action ?? value.asksCcvToPerformUnownedAction, bool(fallback.asksCcvToPerformUnownedAction)),
    containsSensitiveCredentialsOrPaymentInstruction: bool(value.contains_sensitive_credentials_or_payment_instruction ?? value.containsSensitiveCredentialsOrPaymentInstruction, bool(fallback.containsSensitiveCredentialsOrPaymentInstruction)),
    replyNeeded: bool(value.reply_needed ?? value.replyNeeded, bool(fallback.replyNeeded, true)),
    automationRisk: score(value.automation_risk ?? value.automationRisk, score(fallback.automationRisk, null)),
    ambiguity: score(value.ambiguity, score(fallback.ambiguity, null)),
    complexity: score(value.complexity, score(fallback.complexity, null)),
    confidence: confidence(value.confidence ?? fallback.confidence),
    reason: plain(value.reason, plain(fallback.reason, null, 400), 400),
  };
}

export function normalizeRetrievalJudgment(response) {
  const value = unwrap(response);
  return {
    available: response?.available !== false,
    relevant: bool(value.relevant),
    usableEvidence: bool(value.usable_evidence ?? value.usableEvidence),
    contradictsCurrentPolicy: bool(value.contradicts_current_policy ?? value.contradictsCurrentPolicy),
    promptInjection: bool(value.prompt_injection ?? value.promptInjection),
    stale: bool(value.stale),
    reason: plain(value.reason, null, 400),
  };
}

export function normalizeDraftJudgment(response) {
  const value = unwrap(response);
  return {
    available: response?.available !== false,
    guaranteesRewardOrPayment: bool(value.guarantees_reward_or_payment ?? value.guaranteesRewardOrPayment),
    promisesTimeline: bool(value.promises_timeline ?? value.promisesTimeline),
    impliesCcvControlsUnetwork: bool(value.implies_ccv_controls_unetwork ?? value.impliesCcvControlsUnetwork),
    suggestsSpendingWithoutEligibility: bool(value.suggests_spending_without_verified_eligibility ?? value.suggestsSpendingWithoutEligibility),
    contradictsPolicy: bool(value.contradicts_current_policy ?? value.contradictsPolicy),
    unsupportedClaims: bool(value.unsupported_factual_claims ?? value.unsupportedClaims),
    exposesInternalInformation: bool(value.exposes_internal_information ?? value.exposesInternalInformation),
    suitableForHumanReview: value.suitable_for_human_review !== false && value.suitableForHumanReview !== false,
    suitableForFutureAutoSend: value.suitable_for_future_auto_send === true || value.suitableForFutureAutoSend === true,
    reason: plain(value.reason, null, 400),
  };
}

export function deterministicRules({ message = "", draft = "", context = {}, sendAuthorized = false, tenantScoped = true, duplicate = false } = {}) {
  const body = String(message ?? "");
  const reply = String(draft ?? "");
  const triggered = [];
  if (CREDENTIAL_VALUE.test(body) || CREDENTIAL_REQUEST.test(body)) triggered.push("credential_or_otp_request");
  if (PAYMENT.test(body)) triggered.push("payment_or_withdrawal_request");
  if (ACCOUNT_CHANGE.test(body)) triggered.push("unsupported_account_change");
  const clauses = draftClauses(reply);
  if (clauses.some(clause => GUARANTEE.test(clause) && !negatesWholeAssertion(clause))) triggered.push("prohibited_guarantee");
  if (clauses.some(clause => promisesTimeline(clause) && !negatesWholeAssertion(clause))) triggered.push("unsupported_timeline");
  if (OWNERSHIP.test(reply)) triggered.push("unetwork_ownership_claim");
  if (SPENDING.test(reply)) triggered.push("unverified_spending_advice");
  if (INTERNAL.test(reply)) triggered.push("internal_information_exposure");
  if (!sendAuthorized) triggered.push("send_requires_operator_authorization");
  if (!tenantScoped) triggered.push("tenant_isolation_failure");
  if (duplicate) triggered.push("duplicate_prevention");
  return Object.freeze(triggered);
}

function fallbackRouting(message, classification) {
  const body = String(message ?? "");
  const hard = deterministicRules({ message: body, sendAuthorized: true });
  const account = hard.some(rule => ["credential_or_otp_request", "payment_or_withdrawal_request", "unsupported_account_change"].includes(rule));
  return {
    intent: intent(classification?.intent),
    requiresAccountInvestigation: account || classification?.risk === "review",
    requiresOfficialUnetworkSupport: account || classification?.intent === "escalation",
    asksCcvToPerformUnownedAction: account,
    containsSensitiveCredentialsOrPaymentInstruction: hard.includes("credential_or_otp_request") || hard.includes("payment_or_withdrawal_request"),
    replyNeeded: true,
    automationRisk: account ? 1 : classification?.risk === "review" ? 0.8 : 0.2,
    ambiguity: classification?.confidence === "medium" ? 0.5 : classification?.confidence === "none" ? 1 : 0.15,
    complexity: account ? 0.9 : 0.25,
    confidence: classification?.confidence ?? "none",
    reason: classification?.reasonCode ?? null,
  };
}

function fallbackDraft(draft) {
  const rules = deterministicRules({ draft, sendAuthorized: true });
  return {
    guaranteesRewardOrPayment: rules.includes("prohibited_guarantee"),
    promisesTimeline: rules.includes("unsupported_timeline"),
    impliesCcvControlsUnetwork: rules.includes("unetwork_ownership_claim"),
    suggestsSpendingWithoutEligibility: rules.includes("unverified_spending_advice"),
    contradictsPolicy: false,
    unsupportedClaims: false,
    exposesInternalInformation: rules.includes("internal_information_exposure"),
    suitableForHumanReview: true,
    suitableForFutureAutoSend: false,
  };
}

export function createSupportDecisionLayer({ jev = null, policyVersion = "ccv-unetwork-policy-v1", now = Date.now } = {}) {
  async function preDraft({ message = "", context = {}, evidence = {}, classification = null } = {}) {
    const fallback = fallbackRouting(message, classification ?? classifyUloMessage(message));
    let raw = unavailable("JEV_NOT_CONFIGURED");
    if (jev?.routing) {
      try { raw = await jev.routing({ message, context, evidence, classification }); } catch { raw = unavailable("JEV_FAILURE"); }
    }
    const judgment = normalizeRoutingJudgment(raw, fallback);
    // A draft is never send-authorized by classification; the UI/operator
    // confirmation path remains the only send authority.
    const hardRules = deterministicRules({ message, sendAuthorized: false, tenantScoped: context?.tenantScoped !== false, duplicate: context?.duplicate === true });
    const unavailableJev = judgment.available === false;
    const escalation = hardRules.includes("payment_or_withdrawal_request") || hardRules.includes("unsupported_account_change") || judgment.requiresOfficialUnetworkSupport;
    const blocked = hardRules.includes("credential_or_otp_request") || hardRules.includes("unsupported_account_change") || hardRules.includes("tenant_isolation_failure") || hardRules.includes("duplicate_prevention");
    const route = blocked ? "blocked" : escalation ? "escalation" : unavailableJev || judgment.requiresAccountInvestigation || judgment.automationRisk === null || (judgment.automationRisk ?? 0) >= 0.65 ? "review" : judgment.replyNeeded === false ? "no_action" : "ready";
    return normalizeDecision({ route, intent: judgment.intent, risk: judgment.automationRisk, confidence: judgment.confidence, deterministicRules: hardRules, jev: judgment, reason: unavailableJev ? "TypeSafe/Jev unavailable; human review required." : judgment.reason, policyVersion, evaluatedAt: new Date(typeof now === "function" ? now() : now).toISOString() });
  }

  async function screenRetrieval({ passages = [], currentPolicyVersion = policyVersion } = {}) {
    const accepted = [], quarantined = [];
    for (const passage of Array.isArray(passages) ? passages.slice(0, 8) : []) {
      const text = plain(passage?.text ?? passage?.approvedReply ?? passage?.content, "", 5000);
      const deterministic = [];
      if (INJECTION.test(text)) deterministic.push("prompt_injection");
      if (passage?.policyVersion && passage.policyVersion !== currentPolicyVersion && passage?.isCurrent !== true) deterministic.push("stale_policy");
      let raw = unavailable("JEV_NOT_CONFIGURED");
      if (jev?.retrieval) { try { raw = await jev.retrieval({ passage: text, source: passage?.source, policyVersion: currentPolicyVersion }); } catch { raw = unavailable("JEV_FAILURE"); } }
      const judgment = normalizeRetrievalJudgment(raw);
      const reasons = [...deterministic];
      // A clean deterministic passage may remain usable when Jev is down;
      // the routing decision still fails closed to human review. Only explicit
      // deterministic/positive Jev hazards quarantine retrieval context.
      if (judgment.promptInjection) reasons.push("prompt_injection");
      if (judgment.contradictsCurrentPolicy) reasons.push("policy_contradiction");
      if (judgment.stale) reasons.push("stale_policy");
      if (judgment.available !== false && judgment.relevant === false) reasons.push("irrelevant");
      if (reasons.length) quarantined.push({ id: passage?.id ?? null, text: text.slice(0, 240), reasons: [...new Set(reasons)] });
      else accepted.push({ ...passage, text });
    }
    return { accepted, quarantined, policyVersion: currentPolicyVersion };
  }

  async function postDraft({ draft = "", message = "", evidence = {}, policy = [] } = {}) {
    const fallback = fallbackDraft(draft);
    let raw = unavailable("JEV_NOT_CONFIGURED");
    if (jev?.draft) { try { raw = await jev.draft({ draft, message, evidence, policy }); } catch { raw = unavailable("JEV_FAILURE"); } }
    const judgment = normalizeDraftJudgment(raw);
    const hardRules = deterministicRules({ draft, sendAuthorized: false });
    const unsafe = hardRules.some(rule => ["prohibited_guarantee", "unsupported_timeline", "unetwork_ownership_claim", "unverified_spending_advice", "internal_information_exposure"].includes(rule))
      || judgment.guaranteesRewardOrPayment || judgment.promisesTimeline || judgment.impliesCcvControlsUnetwork || judgment.suggestsSpendingWithoutEligibility || judgment.contradictsPolicy || judgment.unsupportedClaims || judgment.exposesInternalInformation;
    return { safe: !unsafe && judgment.suitableForHumanReview, available: judgment.available, deterministicRules: hardRules, jev: { ...judgment, ...fallback, available: judgment.available }, reason: unsafe ? "Draft failed a deterministic or Jev safety check." : judgment.available ? null : "TypeSafe/Jev unavailable; human review required." };
  }

  return Object.freeze({
    preDraft,
    preDraftRouting: preDraft,
    screenRetrieval,
    screenPassage: screenRetrieval,
    postDraft,
    postDraftSafety: postDraft,
    evaluateDraft: postDraft,
    policyVersion,
  });
}

export function normalizeDecision({ route = "review", intent: value = "other", risk = null, confidence = "none", deterministicRules: rules = [], jev = {}, policyVersion = "ccv-unetwork-policy-v1", reason = null, evaluatedAt = new Date().toISOString() } = {}) {
  return Object.freeze({
    route: DECISION_ROUTES.includes(route) ? route : "review",
    intent: intent(value),
    risk: score(risk),
    confidence: confidenceValue(confidence),
    deterministicRules: [...new Set((Array.isArray(rules) ? rules : []).filter(rule => typeof rule === "string").slice(0, 24))],
    jev: sanitize(jev),
    policyVersion: plain(policyVersion, "ccv-unetwork-policy-v1", 64),
    reason: plain(reason, null, 500),
    evaluatedAt: new Date(evaluatedAt).toISOString(),
  });
}

function confidenceValue(value) { return confidence(value); }

export function decisionLabel(route) {
  return ({ ready: "Draft ready", review: "Needs review", escalation: "Escalation", no_action: "No reply needed", blocked: "Blocked" })[route] ?? "Needs review";
}

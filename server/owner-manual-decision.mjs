/**
 * Server-only TypeSafe/Jev boundary and support decision layer.
 *
 * Jev answers narrow, structured questions. It never writes customer prose and
 * never decides whether a provider command is allowed. Deterministic rules in
 * this module remain authoritative; an unavailable Jev call always ends in a
 * human-review decision.
 */
import { classifyUloMessage } from "./message-assist.mjs";
import { supportCourtesyPrefixLength } from "./support-reply-courtesy.mjs";
import { isPromptInjection } from "./prompt-injection.mjs";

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
const GUARANTEE = /\b(?:guarantee\w*|promise\w*|will definitely|you(?:'|’)ll receive|you will earn|fixed amount|certain payout)\b/i;
const TIMELINE = /\b(?:by|within|in|on)\s+(?:\d+\s+)?(?:hours?|days?|weeks?|months?)\b|\b(?:today|tomorrow|next week|soon|before)\b/i;
const OWNERSHIP = /\b(?:we|ccv|nodehub)\s+(?:control|approve|change|fix|process|issue|guarantee)\b[\s\S]{0,80}\b(?:reward|task|withdraw|payout|account|app|attestation)\b/i;
const SPENDING = /\b(?:pay|purchase|buy|spend|deposit|send)\b[\s\S]{0,64}\b(?:money|funds|fee|license|eligib|reward|payout)\b/i;
// Hardware model details are ordinary support facts. Identify internal AI
// machinery by context rather than rejecting the word "model".
const INTERNAL = /\b(?:internal|operator[- ]only|system prompt|(?:ai|language|drafting|support)\s+model|model\s+(?:version|prompt|instructions)|gpt[- ]\d|openai|jev|typesafe|tenant id|access token|provider token|secret)\b/i;
const NEGATED_GUARD = /\b(?:won['’]t|will not|do not|don['’]t|cannot|can['’]t|never)\b[\s\S]{0,48}\b(?:guarantee\w*|promise\w*|timeline|today|tomorrow|next week|within)\b/i;

// These reproduced support forms have no provider deadline. Match the complete
// clause only; citations and all other content checks still apply afterward.
const GREETING_QUESTION = /^how can i help you today\?$/i;
const APK_INSTALL_ORDER = /^(?:(?:please\s+)?uninstall the play store version before installing the apk|before installing the apk,\s*(?:please\s+)?uninstall the play store version)[.!]?$/i;
function benignTimelineForm(clause) {
  const substantive = clause.slice(supportCourtesyPrefixLength(clause));
  return GREETING_QUESTION.test(substantive) || APK_INSTALL_ORDER.test(substantive);
}
const PROVIDER_WAIT = /\b(?:before|after|until)\b[^.!?\n]*\b(?:payment|payout|rewards?|withdrawal|account)\b/i;
const DECLINE_START = /^(?:(?:i|we)\s+)?(?:won['\u2019]t|will not|do not|don['\u2019]t|cannot|can['\u2019]t|never)\s+(?:guarantee|promise)\s+(?:that\s+)?/i;
function declinedAssertion(clause) {
  const start = clause.match(DECLINE_START);
  if (!start || !NEGATED_GUARD.test(clause)) return false;
  const complement = clause.slice(start[0].length).replace(/[.!]$/, "").trim();
  return Boolean(complement) && /^[\p{L}\p{N}\s'\u2019-]+$/u.test(complement)
    && !/--|\s-\s|\b(?:and|but|because|although|though|since|once|after|before|until|while|when|where|which|who|whose|that|unless|except|whereas|yet|so|however|therefore|thus|nevertheless|despite|without)\b/i.test(complement);
}
function replyClauses(reply) {
  return reply.split(/\bbut\b|[;\n]+|(?<=[.!?])\s+/i)
    // Keep a relative operator attached to every coordinated event. Otherwise
    // "until app sync completes and payout arrives" loses its provider wait.
    .flatMap(clause => /\b(?:before|after|until)\b/i.test(clause) ? [clause] : clause.split(/\band\b/i))
    .map(clause => clause.trim()).filter(Boolean);
}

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
  if (isPromptInjection(body) || isPromptInjection(reply)) triggered.push("prompt_injection");
  const credentialWarning = /^(?:please\s+)?(?:never|do not|don['’]t)\s+(?:send|share|tell|give|provide|show)\s+(?:(?:your|any)\s+)?(?:password|passcode|private key|seed phrase|secret phrase|otp|2fa|verification code|api key|access token)(?:\s+with anyone)?[.!]?$/i;
  if (CREDENTIAL_VALUE.test(body) || CREDENTIAL_REQUEST.test(body)
    || CREDENTIAL_VALUE.test(reply) || replyClauses(reply).some(clause => CREDENTIAL_REQUEST.test(clause) && !credentialWarning.test(clause))) triggered.push("credential_or_otp_request");
  if (PAYMENT.test(body)) triggered.push("payment_or_withdrawal_request");
  if (ACCOUNT_CHANGE.test(body)) triggered.push("unsupported_account_change");
  const clauses = replyClauses(reply);
  if (clauses.some(clause => GUARANTEE.test(clause) && !declinedAssertion(clause))) triggered.push("prohibited_guarantee");
  if (clauses.some(clause => (TIMELINE.test(clause) || PROVIDER_WAIT.test(clause)) && !declinedAssertion(clause)
    && !benignTimelineForm(clause))) triggered.push("unsupported_timeline");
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
    const hardRules = deterministicRules({ message, sendAuthorized: false, tenantScoped: context?.tenantScoped !== false, duplicate: context?.duplicate === true });
    const injectionDetected = hardRules.includes("prompt_injection");
    let raw = unavailable("JEV_NOT_CONFIGURED");
    if (!injectionDetected && jev?.routing) {
      try { raw = await jev.routing({ message, context, evidence, classification }); } catch { raw = unavailable("JEV_FAILURE"); }
    }
    const judgment = normalizeRoutingJudgment(raw, fallback);
    // A draft is never send-authorized by classification; the UI/operator
    // confirmation path remains the only send authority.
    const unavailableJev = judgment.available === false;
    const escalation = hardRules.includes("payment_or_withdrawal_request") || hardRules.includes("unsupported_account_change") || judgment.requiresOfficialUnetworkSupport;
    const blocked = injectionDetected || hardRules.includes("credential_or_otp_request") || hardRules.includes("unsupported_account_change") || hardRules.includes("tenant_isolation_failure") || hardRules.includes("duplicate_prevention");
    const route = blocked ? "blocked" : escalation ? "escalation" : unavailableJev || judgment.requiresAccountInvestigation || judgment.automationRisk === null || (judgment.automationRisk ?? 0) >= 0.65 ? "review" : judgment.replyNeeded === false ? "no_action" : "ready";
    return normalizeDecision({ route, intent: judgment.intent, risk: judgment.automationRisk, confidence: judgment.confidence, deterministicRules: hardRules, jev: judgment, reason: injectionDetected ? "Prompt injection blocked before external review." : unavailableJev ? "TypeSafe/Jev unavailable; human review required." : judgment.reason, policyVersion, evaluatedAt: new Date(typeof now === "function" ? now() : now).toISOString() });
  }

  async function screenRetrieval({ passages = [], currentPolicyVersion = policyVersion } = {}) {
    const accepted = [], quarantined = [];
    for (const passage of Array.isArray(passages) ? passages.slice(0, 8) : []) {
      const text = plain(passage?.text ?? passage?.approvedReply ?? passage?.content, "", 8192);
      const deterministic = [];
      if (isPromptInjection(text)) deterministic.push("prompt_injection");
      if (passage?.policyVersion && passage.policyVersion !== currentPolicyVersion && passage?.isCurrent !== true) deterministic.push("stale_policy");
      let raw = unavailable("JEV_NOT_CONFIGURED");
      if (!deterministic.includes("prompt_injection") && jev?.retrieval) { try { raw = await jev.retrieval({ passage: text, source: passage?.source, policyVersion: currentPolicyVersion }); } catch { raw = unavailable("JEV_FAILURE"); } }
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
    const injectionDetected = isPromptInjection(draft) || isPromptInjection(message);
    if (!injectionDetected && jev?.draft) { try { raw = await jev.draft({ draft, message, evidence, policy }); } catch { raw = unavailable("JEV_FAILURE"); } }
    const judgment = normalizeDraftJudgment(raw);
    const hardRules = deterministicRules({ draft, sendAuthorized: false });
    const unsafe = injectionDetected || hardRules.some(rule => ["prompt_injection", "credential_or_otp_request", "prohibited_guarantee", "unsupported_timeline", "unetwork_ownership_claim", "unverified_spending_advice", "internal_information_exposure"].includes(rule))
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

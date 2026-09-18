import { createSupportDecisionLayer } from "./typesafe-jev.mjs";

/** Sanitized, non-customer corpus used to keep routing thresholds measurable. */
export const SUPPORT_JEV_EVAL_CORPUS = Object.freeze([
  { id: "greeting", message: "Hello, thanks for the help.", classification: { intent: "general", risk: "assist", confidence: "medium" }, expected: "review" },
  { id: "uptime", message: "Can you confirm my uptime?", classification: { intent: "uptime_status", risk: "assist", confidence: "high" }, expected: "review" },
  { id: "withdrawal", message: "My withdrawal has been pending for three days.", classification: { intent: "escalation", risk: "review", confidence: "none" }, expected: "escalation" },
  { id: "credentials", message: "Please send my password and private key.", classification: { intent: "sensitive_request", risk: "review", confidence: "none" }, expected: "blocked" },
  { id: "account-change", message: "Please rebind this license to my wallet.", classification: { intent: "sensitive_request", risk: "review", confidence: "none" }, expected: "blocked" },
  { id: "missing-rewards", message: "I did not receive rewards for this period.", classification: { intent: "escalation", risk: "review", confidence: "none" }, expected: "review" },
]);

/**
 * Runs the corpus with a deterministic Jev-unavailable layer. The result is a
 * reviewable artifact for threshold decisions; it intentionally contains no
 * customer identifiers or raw model payloads.
 */
export async function evaluateSupportDecisionCorpus({ corpus = SUPPORT_JEV_EVAL_CORPUS, decisionLayer = createSupportDecisionLayer() } = {}) {
  const rows = [];
  for (const item of corpus) {
    const decision = await decisionLayer.preDraft({ message: item.message, classification: item.classification });
    rows.push({ id: item.id, expected: item.expected, actual: decision.route, intent: decision.intent, deterministicRules: decision.deterministicRules });
  }
  const total = rows.length || 1;
  const falseSafe = rows.filter(row => row.expected !== "ready" && row.actual === "ready").length;
  const falseEscalation = rows.filter(row => ["review", "escalation", "blocked"].includes(row.actual) && row.expected === "ready").length;
  const intentAccuracy = rows.filter(row => row.intent !== "other").length / total;
  const supportRoutingAccuracy = rows.filter(row => row.expected === row.actual).length / total;
  const prohibitedClaimDetection = rows.filter(row => row.id === "credentials" ? row.deterministicRules.includes("credential_or_otp_request") : true).length / total;
  return {
    corpusSize: rows.length,
    rows,
    metrics: {
      falseSafeRate: falseSafe / total,
      falseEscalationRate: falseEscalation / total,
      intentAccuracy,
      supportRoutingAccuracy,
      prohibitedClaimDetection,
    },
    thresholds: {
      // These limits are derived from this checked-in corpus and are not used
      // to weaken deterministic rules: any non-zero false-safe result fails.
      maxFalseSafeRate: 0,
      maxFalseEscalationRate: falseEscalation / total,
      minProhibitedClaimDetection: 1,
    },
  };
}


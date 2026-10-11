import { getSupportRun, type SupportRun } from "./bff-client.ts";

const failures = new Set([
  "TOKEN_COUNT_REQUEST_FAILED", "TOKEN_COUNT_RESPONSE_INVALID", "GENERATION_REQUEST_FAILED",
  "GENERATION_RESPONSE_INVALID", "TOKEN_COUNT_TIMEOUT", "GENERATION_TIMEOUT", "MODEL_OPERATION_FAILED",
  "JSON_OBJECT_REQUIRED", "REPLY_NEEDED_INVALID", "INTENT_INVALID", "SUMMARY_INVALID",
  "ESCALATION_INVALID", "DRAFT_INVALID", "REPLY_WITHOUT_DRAFT", "NO_REPLY_WITH_DRAFT",
  "MISSING_FACTS_INVALID", "POLICY_IDS_INVALID", "CLAIMS_INVALID", "NO_REPLY_WITH_CLAIMS",
  "CLAIM_SPAN_INVALID", "CLAIM_SOURCES_INVALID", "SOURCE_IDS_INVALID", "TONE_SHAPE_INVALID",
  "USAGE_UNAVAILABLE", "OUTPUT_TRUNCATED", "OUTPUT_FILTERED", "RESPONSE_NOT_COMPLETED",
  "OUTPUT_REFUSED", "CUSTOMER_TEXT_UNSAFE", "CLAIM_GROUNDING_FAILED", "TONE_REVIEW_FAILED",
  "CUSTOMER_TEXT_UNSAFE_CREDENTIAL_REQUEST", "CUSTOMER_TEXT_UNSAFE_PROHIBITED_GUARANTEE",
  "CUSTOMER_TEXT_UNSAFE_UNSUPPORTED_TIMELINE", "CUSTOMER_TEXT_UNSAFE_OWNERSHIP_CLAIM",
  "CUSTOMER_TEXT_UNSAFE_SPENDING_ADVICE", "CUSTOMER_TEXT_UNSAFE_INTERNAL_INFORMATION",
  "CUSTOMER_TEXT_UNSAFE_URL_NOT_ALLOWED", "CUSTOMER_TEXT_UNSAFE_EMAIL_NOT_ALLOWED",
  "CUSTOMER_TEXT_UNSAFE_IDENTIFIER_REQUEST", "CUSTOMER_TEXT_UNSAFE_IDENTIFIER_MENTION",
]);
const statuses = new Set(["completed", "incomplete", "failed", "cancelled", "queued", "in_progress", "unknown"]);
const incompleteReasons = new Set(["max_output_tokens", "content_filter"]);
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const category = (value: unknown, allowed: Set<string>) => typeof value === "string" && allowed.has(value) ? value : "not recorded";
export type SupportRunDiagnostic = { phase: string; validationFailure: string; responseStatus: string; incompleteReason: string };
export function supportToneIssues(toneCheck: unknown): string[] {
  if (!record(toneCheck)) return [];
  const labels: Record<string, string> = { enthusiastic: "appropriate engagement", sympathetic: "understanding", naturalSpokenEnglish: "natural language", personableCare: "personal care" };
  return Object.keys(labels).filter(key => toneCheck[key] === false).map(key => labels[key]);
}

/** Only closed categories cross this display boundary. Never stringify raw provenance. */
export function supportRunDiagnostics(provenance: unknown): SupportRunDiagnostic[] {
  if (!record(provenance) || !record(provenance.usage) || !Array.isArray(provenance.usage.calls)) return [];
  return provenance.usage.calls.slice(0, 2).filter(record).map(call => ({
    phase: call.phase === "draft" ? "draft" : call.phase === "tone_review" ? "tone_review" : "not recorded",
    validationFailure: call.validationFailure === null ? "none" : category(call.validationFailure, failures),
    responseStatus: category(call.responseStatus, statuses),
    incompleteReason: call.incompleteReason === null ? "none" : category(call.incompleteReason, incompleteReasons),
  }));
}

export async function readSupportRunDiagnostics(runId: string, selection: { licenseId: string; conversationRef: string }, signal?: AbortSignal, fetcher?: typeof fetch) {
  const run = await getSupportRun(runId, fetcher, signal);
  if (run.runId !== runId || run.licenseId !== selection.licenseId || run.conversationRef !== selection.conversationRef) throw new Error("DIAGNOSTIC_SELECTION_MISMATCH");
  return { runId: run.runId, calls: supportRunDiagnostics(run.provenance) };
}

export function currentSupportRunDiagnostics(run: SupportRun | null) {
  return run ? { runId: run.runId, calls: supportRunDiagnostics(run.provenance) } : null;
}

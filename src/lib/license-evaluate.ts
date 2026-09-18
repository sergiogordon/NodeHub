/**
 * Client half of the bounded holder-evaluate adapter
 * (`server/license-evaluate.mjs`).
 *
 * Evaluate is a read, so it is the one menu action with no write gate. It posts
 * a bounded license ID list to this console's own route, and the server applies
 * the ownership check, the leased/bound gate, the provider's per-license daily
 * window, and the concurrency cap before it talks to Unetwork.
 */

export const LICENSE_EVALUATE_PATH = "/api/licenses/evaluate";
export const MAX_EVALUATE_LICENSES = 25;

export type LicenseEvaluationState = "ok" | "rate_limited" | "unavailable" | "skipped";

export type LicenseEvaluationOutcome = {
  licenseId: string;
  state: LicenseEvaluationState;
  onProxy: boolean | null;
  /** Stable, truncated digest of the holder address. The address itself is not returned. */
  holderFingerprint: string | null;
  lastSeenAt: string | null;
  source: "provider" | "local" | "gate";
};

export type LicenseEvaluationResponse = {
  outcomes: LicenseEvaluationOutcome[];
  checkedAt: string;
  perLicenseLimit: number;
};

export class LicenseEvaluateError extends Error {
  code: string;
  status: number;
  constructor(code: string, status: number) {
    super(code);
    this.name = "LicenseEvaluateError";
    this.code = code;
    this.status = status;
  }
}

export function evaluationErrorMessage(code: string) {
  const messages: Record<string, string> = {
    EVALUATE_REQUEST_INVALID: "Select between one and twenty-five licenses to evaluate.",
    APP_ROUTE_NOT_FOUND: "Holder evaluation is not wired into this build yet. No request was sent.",
    EVALUATE_RATE_LIMITED: "The provider allows two holder checks per license per day. Try the rest after that window.",
    SIGN_IN_REQUIRED: "Your session ended. Sign in again to continue.",
  };
  return messages[code] ?? "NodeHub could not complete the holder evaluation. No provider state changed.";
}

const LICENSE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const STATES = new Set<LicenseEvaluationState>(["ok", "rate_limited", "unavailable", "skipped"]);
const SOURCES = new Set(["provider", "local", "gate"]);

function validOutcome(value: unknown): value is LicenseEvaluationOutcome {
  if (!value || typeof value !== "object") return false;
  const outcome = value as Partial<LicenseEvaluationOutcome>;
  return typeof outcome.licenseId === "string" && LICENSE_ID.test(outcome.licenseId)
    && typeof outcome.state === "string" && STATES.has(outcome.state as LicenseEvaluationState)
    && (outcome.onProxy === true || outcome.onProxy === false || outcome.onProxy === null)
    && (outcome.holderFingerprint === null || (typeof outcome.holderFingerprint === "string" && /^[a-f0-9]{12}$/.test(outcome.holderFingerprint)))
    && (outcome.lastSeenAt === null || (typeof outcome.lastSeenAt === "string" && Number.isFinite(Date.parse(outcome.lastSeenAt))))
    && typeof outcome.source === "string" && SOURCES.has(outcome.source);
}

export async function evaluateLicenses(licenseIds: readonly string[], signal?: AbortSignal, fetcher: typeof fetch = fetch): Promise<LicenseEvaluationResponse> {
  const ids = Array.from(new Set(licenseIds));
  if (ids.length === 0 || ids.length > MAX_EVALUATE_LICENSES || ids.some(id => !LICENSE_ID.test(id))) throw new LicenseEvaluateError("EVALUATE_REQUEST_INVALID", 400);
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (signal?.aborted) cancel(); else signal?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(cancel, 45000);
  try {
    controller.signal.throwIfAborted();
    const response = await fetcher(LICENSE_EVALUATE_PATH, { method: "POST", credentials: "same-origin", cache: "no-store", signal: controller.signal, headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify({ licenseIds: ids }) });
    let result: any;
    try { result = await response.json(); } catch { throw new LicenseEvaluateError("EVALUATE_RESULT_INVALID", response.status || 502); }
    if (!response.ok || result?.version !== 1 || result?.ok !== true) throw new LicenseEvaluateError(result?.error?.code ?? "EVALUATE_FAILED", response.status || 502);
    const outcomes = result.outcomes;
    if (!Array.isArray(outcomes) || outcomes.length === 0 || !outcomes.every(validOutcome) || typeof result.checkedAt !== "string" || !Number.isFinite(Date.parse(result.checkedAt)) || !Number.isSafeInteger(result.perLicenseLimit) || result.perLicenseLimit < 1) throw new LicenseEvaluateError("EVALUATE_RESULT_INVALID", 502);
    // Every requested license must come back, so a partial response can never
    // read as "nothing to report" for the rows the provider skipped.
    const seen = new Set(outcomes.map((outcome: LicenseEvaluationOutcome) => outcome.licenseId));
    if (ids.some(id => !seen.has(id))) throw new LicenseEvaluateError("EVALUATE_RESULT_INVALID", 502);
    return result as LicenseEvaluationResponse;
  } catch (error) {
    if (signal?.aborted) throw error;
    if (error instanceof LicenseEvaluateError) throw error;
    throw new LicenseEvaluateError("EVALUATE_FAILED", 503);
  } finally { clearTimeout(timer); signal?.removeEventListener("abort", cancel); }
}

import { ProviderError } from "./provider-http.mjs";

/**
 * Map automation webhook failures: ProviderError codes pass through; everything else
 * becomes a stable internal code with a bounded log line (no secrets).
 */
export function automationRouteErrorResponse(error, { defaultCode, internalCode, logEvent }) {
  if (error instanceof ProviderError) {
    return {
      status: error.status ?? 500,
      code: error.code ?? defaultCode,
    };
  }
  const message = typeof error?.message === "string"
    ? error.message.replace(/[\r\n]+/g, " ").slice(0, 240)
    : "unknown";
  return {
    status: 500,
    code: internalCode,
    log: { event: logEvent, message },
  };
}

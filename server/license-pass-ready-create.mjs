/** After a provider client error on create, skip this license for ready refill. */
export const LICENSE_PASS_READY_CREATE_COOLDOWN_MS = 24 * 60 * 60 * 1000;
/** Per tick/run cap on individual candidate attempts (rate limit still applies). */
export const LICENSE_PASS_READY_FILL_MAX_ATTEMPTS_PER_RUN = 64;

const SAFE_LOG_CODE = /^[A-Z0-9_]{1,80}$/;
const SAFE_LOG_MESSAGE = /^[\x20-\x7E]{1,240}$/;

export function readyLeaseCandidatePriority(observedLeaseEndAt, nowMs) {
  if (typeof observedLeaseEndAt !== "string" || observedLeaseEndAt.length === 0) return 0;
  const endMs = Date.parse(observedLeaseEndAt);
  if (!Number.isFinite(endMs) || !Number.isFinite(nowMs)) return 2;
  return endMs > nowMs ? 2 : 1;
}

export function compareReadyLeaseCandidates(left, right, nowMs) {
  const priorityDelta = readyLeaseCandidatePriority(left?.observedLeaseEndAt, nowMs)
    - readyLeaseCandidatePriority(right?.observedLeaseEndAt, nowMs);
  if (priorityDelta !== 0) return priorityDelta;
  const addedDelta = String(left?.addedAt ?? "").localeCompare(String(right?.addedAt ?? ""));
  if (addedDelta !== 0) return addedDelta;
  return String(left?.entryId ?? "").localeCompare(String(right?.entryId ?? ""));
}

export function isReadyCreateProviderCooldownError(error) {
  const code = error?.code;
  if (code === "LICENSE_PASS_EXISTING_CODE_REQUIRES_STOCK_REVIEW") return true;
  if (code === 'LICENSE_PASS_BULK_TARGET_NOT_FRESH' || code === 'LICENSE_PASS_BULK_ITEM_REJECTED') return true;
  if (code === "PROVIDER_HTTP_400" || code === "LICENSE_PASS_TARGET_NOT_ELIGIBLE" || code === "LEASE_CODE_NOT_PRESENT") return true;
  if (code === "LEASE_CODE_GENERATION_UNCONFIRMED" || code === "LEASE_CODE_READBACK_MISMATCH") return true;
  return false;
}

export function sanitizeReadyCreateProviderFailure(error) {
  const code = typeof error?.code === "string" && SAFE_LOG_CODE.test(error.code) ? error.code : "LICENSE_PASS_READY_CREATE_FAILED";
  const raw = typeof error?.message === "string" ? error.message : "";
  const message = SAFE_LOG_MESSAGE.test(raw) && !/code|secret|token|lease/i.test(raw) ? raw : code;
  return Object.freeze({ code, message });
}

export function logReadyCreateProviderFailure({ tenantId, widgetId, licenseId, error }) {
  const { code, message } = sanitizeReadyCreateProviderFailure(error);
  console.log(JSON.stringify({
    event: "license_pass_ready_create_failed",
    tenantId,
    widgetId,
    licenseIdSuffix: typeof licenseId === "string" && licenseId.length > 8 ? licenseId.slice(-8) : null,
    providerCode: code,
    providerMessage: message,
  }));
}

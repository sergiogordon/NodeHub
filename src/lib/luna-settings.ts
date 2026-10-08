import { LicenseMessagingError } from "./bff-client.ts";

export type LunaSettings = {
  revision: string | null; keyConfigured: boolean; enabled: boolean; pricingCurrent: boolean;
  accessVerifiedAt: string | null; consentAcceptedAt: string | null; usedRuns: number; remainingRuns: number;
  terms: { version: string; provider: string; model: string; pricingUrl: string; pricingVerifiedAt: string; pricingValidUntil: string;
    maxRuns: number; reservedUsdPerRun: number; totalReservationUsd: number; maxInputTokensPerCall: number; maxOutputTokensPerCall: number };
};
export type LunaCommand = { action: "save_key"; revision: string | null; apiKey: string }
  | { action: "enable"; revision: string | null; termsVersion: string; dataConsent: true; budgetConsent: true }
  | { action: "disable" | "delete_key"; revision: string | null };

export async function requestLunaSettings(command?: LunaCommand, signal?: AbortSignal, fetcher: typeof fetch = fetch): Promise<LunaSettings> {
  const requestSignal = AbortSignal.any([AbortSignal.timeout(15_000), ...(signal ? [signal] : [])]);
  requestSignal.throwIfAborted();
  const response = await fetcher("/api/settings/luna", { method: command ? "POST" : "GET", credentials: "same-origin", cache: "no-store", signal: requestSignal,
    headers: { accept: "application/json", ...(command ? { "content-type": "application/json" } : {}) }, ...(command ? { body: JSON.stringify(command) } : {}) });
  let result;
  try { result = await response.json(); } catch { throw new LicenseMessagingError("LUNA_STORAGE_UNAVAILABLE", response.status || 503); }
  if (!response.ok) throw new LicenseMessagingError(result?.error?.code ?? "LUNA_STORAGE_UNAVAILABLE", response.status);
  const value = result?.data;
  if (result?.ok !== true || result?.version !== 1 || !value || typeof value.keyConfigured !== "boolean" || typeof value.enabled !== "boolean"
    || typeof value.pricingCurrent !== "boolean" || !(value.revision === null || typeof value.revision === "string" && /^[0-9a-f-]{36}$/.test(value.revision))
    || !Number.isSafeInteger(value.usedRuns) || value.usedRuns < 0 || !Number.isSafeInteger(value.remainingRuns) || value.remainingRuns < 0 || value.remainingRuns !== Math.max(0, value.terms?.maxRuns - value.usedRuns)
    || value.terms?.model !== "gpt-6-luna" || value.terms?.provider !== "OpenAI" || ![10, 50].includes(value.terms?.maxRuns)
    || value.terms?.totalReservationUsd !== value.terms?.maxRuns / 10 || value.terms?.reservedUsdPerRun !== 0.1 || typeof value.terms?.version !== "string"
    || [value.accessVerifiedAt, value.consentAcceptedAt].some(time => time !== null && (typeof time !== "string" || !Number.isFinite(Date.parse(time))))) throw new LicenseMessagingError("LUNA_SETTINGS_RESULT_INVALID", 502);
  // Keep only the public contract, even if a malformed server adds fields.
  return { revision: value.revision, keyConfigured: value.keyConfigured, enabled: value.enabled, pricingCurrent: value.pricingCurrent,
    accessVerifiedAt: value.accessVerifiedAt, consentAcceptedAt: value.consentAcceptedAt, usedRuns: value.usedRuns, remainingRuns: value.remainingRuns,
    terms: { version: value.terms.version, provider: value.terms.provider, model: value.terms.model, pricingUrl: value.terms.pricingUrl,
      pricingVerifiedAt: value.terms.pricingVerifiedAt, pricingValidUntil: value.terms.pricingValidUntil, maxRuns: value.terms.maxRuns,
      reservedUsdPerRun: value.terms.reservedUsdPerRun, totalReservationUsd: value.terms.totalReservationUsd,
      maxInputTokensPerCall: value.terms.maxInputTokensPerCall, maxOutputTokensPerCall: value.terms.maxOutputTokensPerCall } };
}

export function lunaSettingsError(error: unknown): string {
  const code = error instanceof LicenseMessagingError ? error.code : "";
  return ({ LUNA_OWNER_REQUIRED: "Only the account owner can manage AI suggested replies and its key.", LUNA_SETTINGS_CHANGED: "Settings changed in another request. Refresh before trying again.",
    LUNA_KEY_INVALID: "Enter a valid OpenAI API key.", LUNA_KEY_ACCESS_DENIED: "OpenAI rejected this key or its model permissions. Check your project key.",
    LUNA_MODEL_UNAVAILABLE: "This OpenAI project cannot access gpt-6-luna.", LUNA_ACCESS_CHECK_FAILED: "NodeHub could not complete the OpenAI model check. Try again; if this continues, contact NodeHub support.",
    LUNA_KEY_REQUIRED: "Save and verify your OpenAI key first.", LUNA_CONSENT_REQUIRED: "Accept both the data terms and the pilot spending terms before enabling AI suggested replies.",
    LUNA_PRICING_REVIEW_REQUIRED: "AI suggested replies are paused until its pricing limits have been reviewed.", SUPPORT_PILOT_LIMIT_REACHED: "All reply reservations have been used. Replacing a key does not reset this limit.",
    SIGN_IN_REQUIRED: "Your session expired. Reconnect before managing AI suggested replies.", LUNA_SETTINGS_RESULT_INVALID: "The settings response could not be verified. Refresh to check the current state." } as Record<string, string>)[code]
    ?? "AI suggested replies settings are unavailable. Refresh to check the current state before retrying.";
}

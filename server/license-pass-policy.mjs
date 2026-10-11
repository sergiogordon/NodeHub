import { ProviderError } from "./provider-http.mjs";
import { resolveLicensePassTerms } from "./license-pass-provider.mjs";
import { assertCap1PilotPolicy } from "./license-pass-cap1-pilot.mjs";

const fail = (code, status = 400) => { throw new ProviderError(code, status); };
export function normalizePassPolicy(input = {}, previous = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) fail("LICENSE_PASS_POLICY_INVALID");
  const hardLimit = input.hardLimit === undefined ? previous.hardLimit ?? 0 : input.hardLimit;
  if (!Number.isSafeInteger(hardLimit) || hardLimit < 0 || hardLimit > 10000) fail("LICENSE_PASS_HARD_LIMIT_INVALID");
  const values = input.allowedOrigins === undefined ? previous.allowedOrigins ?? [] : input.allowedOrigins;
  if (!Array.isArray(values) || values.length > 20) fail("LICENSE_PASS_DOMAINS_INVALID");
  const allowedOrigins = [...new Set(values.map(value => {
    if (typeof value !== "string") fail("LICENSE_PASS_DOMAINS_INVALID");
    let url;
    try { url = new URL(value); } catch { fail("LICENSE_PASS_DOMAINS_INVALID"); }
    if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash || url.hostname.includes("*")) fail("LICENSE_PASS_DOMAINS_INVALID");
    return url.origin;
  }))];
  const passExpiresAt = input.passExpiresAt === undefined ? previous.passExpiresAt ?? null : input.passExpiresAt;
  if (passExpiresAt !== null && (typeof passExpiresAt !== "string" || !Number.isFinite(Date.parse(passExpiresAt)) || new Date(passExpiresAt).toISOString() !== passExpiresAt)) fail("LICENSE_PASS_EXPIRY_INVALID");
  return { policyVersion: 2, hardLimit, allowedOrigins, passExpiresAt };
}

export function validatedPassTerms(requested) {
  if (!requested || typeof requested !== "object" || Array.isArray(requested)) fail("LICENSE_PASS_TERMS_INVALID");
  for (const field of ["sharePercentage", "durationMonths", "minUptimePercentage"]) if (requested[field] !== undefined && !Number.isSafeInteger(requested[field])) fail("LICENSE_PASS_TERMS_INVALID");
  if (requested.marketplaceOn !== undefined && typeof requested.marketplaceOn !== "boolean") fail("LICENSE_PASS_MARKETPLACE_INVALID");
  const terms = resolveLicensePassTerms({ requested });
  // The upstream display clamps this combination. A saved policy must instead
  // reject it so the user's intended split cannot silently change.
  if (requested?.marketplaceOn === true && requested.sharePercentage < 50) fail("LICENSE_PASS_MARKETPLACE_SPLIT_INVALID");
  return { sharePercentage: terms.sharePercentage, durationMonths: terms.durationMonths, minUptimePercentage: terms.minUptimePercentage, marketplaceOn: terms.marketplaceOn };
}

export function assertPassPilot(config, env, now = Date.now()) {
  assertCap1PilotPolicy(env, config, { now });
  const pilot = env.NODEHUB_LICENSE_PASS_PILOT_TENANT;
  if (typeof pilot !== "string" || !pilot || pilot.trim() !== pilot || /[,\s]/.test(pilot) || pilot !== config?.tenantId) fail("LICENSE_PASS_PILOT_NOT_ALLOWED", 403);
}

export function assertPassPolicy(config, { origin, now }) {
  if (config?.policyVersion !== 2 || config.hardLimit < 1 || config.allowedOrigins?.length < 1) fail("LICENSE_PASS_POLICY_REQUIRED", 403);
  if (config.state !== "open") fail("LICENSE_PASS_WIDGET_CLOSED", 403);
  if (config.passExpiresAt && Date.parse(config.passExpiresAt) <= now) fail("LICENSE_PASS_EXPIRED", 403);
  if (typeof origin !== "string" || !config.allowedOrigins.includes(origin)) fail("LICENSE_PASS_DOMAIN_NOT_ALLOWED", 403);
}

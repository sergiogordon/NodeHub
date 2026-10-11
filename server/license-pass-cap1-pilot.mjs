import { ProviderError } from "./provider-http.mjs";

// Approval is limited to the already authorized one-license website pilot.
// General issuance approval remains false in license-pass-provider.mjs.
export const LICENSE_PASS_CAP1_PILOT_APPROVED = true;
export const CAP1_PILOT_ORIGIN = "https://unetwork.crowncapitalventures.us";
const fail = () => { throw new ProviderError("LICENSE_PASS_CAP1_PILOT_NOT_ALLOWED", 403); };

export function cap1PilotProfile(env = {}, now = Date.now(), { allowExpired = false } = {}) {
  if (!LICENSE_PASS_CAP1_PILOT_APPROVED || env.NODEHUB_LICENSE_PASS_CAP1_PILOT !== "1") return null;
  const tenantId = env.NODEHUB_LICENSE_PASS_PILOT_TENANT;
  const licenseId = env.NODEHUB_LICENSE_PASS_PILOT_LICENSE;
  const expiresAt = env.NODEHUB_LICENSE_PASS_PILOT_EXPIRES_AT;
  if (typeof tenantId !== "string" || !/^acct_[a-f0-9]{32}$/.test(tenantId)
    || typeof licenseId !== "string" || !/^0x[a-f0-9]{64}$/.test(licenseId)
    || typeof expiresAt !== "string" || !Number.isFinite(Date.parse(expiresAt))
    || new Date(expiresAt).toISOString() !== expiresAt || (!allowExpired && Date.parse(expiresAt) <= now)) fail();
  const widgetId = env.NODEHUB_LICENSE_PASS_PILOT_WIDGET;
  if (widgetId !== undefined && (typeof widgetId !== "string" || !/^lpw_[a-f0-9]{32}$/.test(widgetId))) fail();
  return { tenantId, licenseId, expiresAt, widgetId: widgetId ?? null };
}

export function cap1PilotIssuingEnabled(env = {}, now = Date.now()) {
  try {
    const pilot = cap1PilotProfile(env, now);
    return Boolean(pilot?.widgetId && env.NODEHUB_LICENSE_PASS_ISSUING === "1" && env.UNETWORK_LIVE_MUTATIONS === "1");
  } catch { return false; }
}

export function assertCap1PilotOwner(env, tenantId, now = Date.now(), options = {}) {
  if (env.NODEHUB_LICENSE_PASS_CAP1_PILOT !== "1") return;
  const pilot = cap1PilotProfile(env, now, options);
  if (!pilot || pilot.tenantId !== tenantId) fail();
}

export function assertCap1PilotPolicy(env, config, { issuing = true, now = Date.now(), allowExpired = false } = {}) {
  if (env.NODEHUB_LICENSE_PASS_CAP1_PILOT !== "1") return;
  const pilot = cap1PilotProfile(env, now, { allowExpired: !issuing && allowExpired });
  if (!pilot || config?.tenantId !== pilot.tenantId || config?.policyVersion !== 2
    || config.hardLimit !== 1 || config.allowedOrigins?.length !== 1 || config.allowedOrigins[0] !== CAP1_PILOT_ORIGIN
    || config.sharePercentage !== 45 || config.durationMonths !== 12 || config.minUptimePercentage !== 50 || config.marketplaceOn !== false
    || config.passExpiresAt !== pilot.expiresAt
    || (pilot.widgetId && config.widgetId !== pilot.widgetId) || (issuing && !pilot.widgetId)) fail();
}

export function assertCap1PilotLicense(env, licenseIds, now = Date.now(), options = {}) {
  if (env.NODEHUB_LICENSE_PASS_CAP1_PILOT !== "1") return;
  const pilot = cap1PilotProfile(env, now, options);
  if (!pilot || !Array.isArray(licenseIds) || licenseIds.length !== 1 || licenseIds[0] !== pilot.licenseId) fail();
}

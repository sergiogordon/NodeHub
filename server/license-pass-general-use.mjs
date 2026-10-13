import { ProviderError } from "./provider-http.mjs";
import { CAP1_PILOT_ORIGIN } from "./license-pass-cap1-pilot.mjs";

// This gate stays closed until a separate reviewed source change approves the
// bounded, multi-prospect profile. Runtime vars alone can never enable it.
export const LICENSE_PASS_GENERAL_USE_APPROVED = false;

export const GENERAL_USE_LIMITS = Object.freeze({
  maxProfiles: 5,
  maxLicensesPerProfile: 25,
  maxTotalLicenses: 100,
});

export const GENERAL_USE_TERMS = Object.freeze({
  sharePercentage: 45,
  durationMonths: 12,
  minUptimePercentage: 50,
  marketplaceOn: false,
});

const fail = (code = "LICENSE_PASS_GENERAL_USE_NOT_ALLOWED") => {
  throw new ProviderError(code, 403);
};
const TENANT = /^acct_[a-f0-9]{32}$/;
const WIDGET = /^lpw_[a-f0-9]{32}$/;
const LICENSE = /^0x[a-f0-9]{64}$/;
const MAX_PROFILE_JSON_BYTES = 16 * 1024;

function exactKeys(value, expected) {
  return value && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).length === expected.length
    && expected.every((key) => Object.hasOwn(value, key));
}

function canonicalExpiry(value, now, allowExpired) {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) fail("LICENSE_PASS_GENERAL_PROFILE_INVALID");
  const expiresAt = Date.parse(value);
  if (!allowExpired && expiresAt <= now) fail("LICENSE_PASS_GENERAL_PROFILE_EXPIRED");
  return value;
}

// Every rollout selects its own finite admission budget and stop date. There
// is no implicit 50-admission or 30-day service lifetime. Extending a rollout
// requires an explicit operator update; durable lifetime counts never reset.
export function parseGeneralUseRollout(env = {}, now = Date.now(), options = {}) {
  const raw = env.NODEHUB_LICENSE_PASS_GENERAL_ROLLOUT;
  if (typeof raw !== "string" || !raw || raw.length > 512) fail("LICENSE_PASS_GENERAL_ROLLOUT_INVALID");
  let value;
  try { value = JSON.parse(raw); } catch { fail("LICENSE_PASS_GENERAL_ROLLOUT_INVALID"); }
  if (!exactKeys(value, ["admissionLimit", "expiresAt"]) || !Number.isSafeInteger(value.admissionLimit)
    || value.admissionLimit < 1 || value.admissionLimit > GENERAL_USE_LIMITS.maxTotalLicenses) fail("LICENSE_PASS_GENERAL_ROLLOUT_INVALID");
  return Object.freeze({ admissionLimit: value.admissionLimit, expiresAt: canonicalExpiry(value.expiresAt, now, options.allowExpired ?? false) });
}

/**
 * Parse the exact finite inventory that an operator is willing to expose.
 * Every profile is one owner, one widget, one origin and a finite list of
 * license IDs. The aggregate admission count has an independent ceiling.
 */
export function parseGeneralUseProfiles(env = {}, now = Date.now(), { allowExpired = false } = {}) {
  const rollout = parseGeneralUseRollout(env, now, { allowExpired });
  const raw = env.NODEHUB_LICENSE_PASS_GENERAL_PROFILES;
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_PROFILE_JSON_BYTES) fail("LICENSE_PASS_GENERAL_PROFILE_INVALID");
  let input;
  try { input = JSON.parse(raw); } catch { fail("LICENSE_PASS_GENERAL_PROFILE_INVALID"); }
  if (!Array.isArray(input) || input.length < 1 || input.length > GENERAL_USE_LIMITS.maxProfiles) fail("LICENSE_PASS_GENERAL_PROFILE_INVALID");

  const seenWidgets = new Set();
  const seenLicenses = new Set();
  let totalLicenses = 0;
  let totalAdmissions = 0;
  const profiles = input.map((value) => {
    if (!exactKeys(value, ["tenantId", "widgetId", "licenseIds", "hardLimit", "expiresAt", "origin"])) fail("LICENSE_PASS_GENERAL_PROFILE_INVALID");
    const { tenantId, widgetId, licenseIds, hardLimit, origin } = value;
    if (typeof tenantId !== "string" || !TENANT.test(tenantId)
      || typeof widgetId !== "string" || !WIDGET.test(widgetId)
      || seenWidgets.has(widgetId) || widgetId === env.NODEHUB_LICENSE_PASS_PILOT_WIDGET || origin !== CAP1_PILOT_ORIGIN
      || !Array.isArray(licenseIds) || licenseIds.length < 1 || licenseIds.length > GENERAL_USE_LIMITS.maxLicensesPerProfile
      || !Number.isSafeInteger(hardLimit) || hardLimit < 1 || hardLimit > licenseIds.length) fail("LICENSE_PASS_GENERAL_PROFILE_INVALID");
    const expiry = canonicalExpiry(value.expiresAt, now, allowExpired);
    if (Date.parse(expiry) > Date.parse(rollout.expiresAt)) fail("LICENSE_PASS_GENERAL_PROFILE_INVALID");
    const local = new Set();
    for (const licenseId of licenseIds) {
      if (typeof licenseId !== "string" || !LICENSE.test(licenseId) || local.has(licenseId) || seenLicenses.has(licenseId)
        || licenseId === env.NODEHUB_LICENSE_PASS_PILOT_LICENSE) fail("LICENSE_PASS_GENERAL_PROFILE_INVALID");
      local.add(licenseId);
      seenLicenses.add(licenseId);
    }
    seenWidgets.add(widgetId);
    totalLicenses += licenseIds.length;
    totalAdmissions += hardLimit;
    if (totalLicenses > GENERAL_USE_LIMITS.maxTotalLicenses || totalAdmissions > rollout.admissionLimit) fail("LICENSE_PASS_GENERAL_PROFILE_LIMIT_EXCEEDED");
    return Object.freeze({
      tenantId,
      widgetId,
      licenseIds: Object.freeze([...licenseIds]),
      hardLimit,
      expiresAt: expiry,
      origin,
      ...GENERAL_USE_TERMS,
    });
  });
  return Object.freeze(profiles);
}

export function generalUseIssuingEnabledFromEnv(env = {}, now = Date.now(), { approved = LICENSE_PASS_GENERAL_USE_APPROVED } = {}) {
  if (!approved || env.NODEHUB_LICENSE_PASS_GENERAL_USE !== "1"
    || env.NODEHUB_LICENSE_PASS_CAP1_PILOT === "1"
    || env.NODEHUB_LICENSE_PASS_ISSUING !== "1"
    || env.UNETWORK_LIVE_MUTATIONS !== "1") return false;
  try { return parseGeneralUseProfiles(env, now).length > 0; } catch { return false; }
}

export function assertGeneralUsePolicy(env, config, now = Date.now(), { allowExpired = false, approved = LICENSE_PASS_GENERAL_USE_APPROVED } = {}) {
  if (env?.NODEHUB_LICENSE_PASS_GENERAL_USE !== "1") return null;
  if (!approved || env.NODEHUB_LICENSE_PASS_CAP1_PILOT === "1") fail();
  const profile = parseGeneralUseProfiles(env, now, { allowExpired }).find((entry) => entry.tenantId === config?.tenantId && entry.widgetId === config?.widgetId);
  if (!profile || config.policyVersion !== 2 || config.hardLimit !== profile.hardLimit
    || config.allowedOrigins?.length !== 1 || config.allowedOrigins[0] !== profile.origin
    || config.passExpiresAt !== profile.expiresAt
    || config.sharePercentage !== profile.sharePercentage || config.durationMonths !== profile.durationMonths
    || config.minUptimePercentage !== profile.minUptimePercentage || config.marketplaceOn !== profile.marketplaceOn) fail();
  return profile;
}

export function assertGeneralUseLicenses(profile, licenseIds) {
  if (!profile || !Array.isArray(licenseIds) || licenseIds.length < 1
    || licenseIds.some((licenseId) => !profile.licenseIds.includes(licenseId))) fail();
}

export function assertGeneralUsePool(profile, entries) {
  if (!profile || !Array.isArray(entries) || entries.length > profile.licenseIds.length) fail();
  const seen = new Set();
  for (const entry of entries) {
    if (!profile.licenseIds.includes(entry?.licenseId) || seen.has(entry.licenseId)) fail();
    seen.add(entry.licenseId);
  }
}

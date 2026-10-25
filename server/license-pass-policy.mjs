import { ProviderError } from "./provider-http.mjs";
import { LICENSE_PASS_MARKETPLACE_MIN_SHARE_PERCENTAGE, resolveLicensePassTerms } from "./license-pass-provider.mjs";
import { assertCap1PilotPolicy } from "./license-pass-cap1-pilot.mjs";

const fail = (code, status = 400) => { throw new ProviderError(code, status); };

/**
 * UNO share stored on a new License Pass. The portal's own generate-lease
 * literal stays 50; this is the NodeHub pass default Serg set to match his
 * existing leases (45 UNO / 55 ULO). Marketplace visibility cannot be on
 * below the portal's 50 clamp.
 */
export const LICENSE_PASS_NEW_PASS_SHARE_PERCENTAGE = 45;

export function licensePassTermsForNewPass(walletDefaults) {
  return validatedPassTerms({
    ...walletDefaults,
    sharePercentage: LICENSE_PASS_NEW_PASS_SHARE_PERCENTAGE,
    marketplaceOn: false,
  });
}

/**
 * Issuance reads the pass's stored UNO share. A wallet settings refresh must
 * not put the provider's share back over that value. Share below the
 * marketplace clamp forces marketplace visibility off, which is the only
 * combination the portal form will submit.
 */
export function licensePassWalletSettingsForIssuance(walletSettings, config) {
  if (!walletSettings || typeof walletSettings !== "object") return walletSettings;
  const sharePercentage = Number.isSafeInteger(config?.sharePercentage) ? config.sharePercentage : LICENSE_PASS_NEW_PASS_SHARE_PERCENTAGE;
  return {
    ...walletSettings,
    licenseLeaseDefaultSharePercentage: sharePercentage,
    licenseMarketplaceOn: sharePercentage < LICENSE_PASS_MARKETPLACE_MIN_SHARE_PERCENTAGE ? false : walletSettings.licenseMarketplaceOn === true,
  };
}

const WALLET_ADDRESS = /^0x[0-9a-f]{40}$/i;
const REQUEST_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeLicensePassRequestEmail(value) {
  if (typeof value !== "string") fail("LICENSE_PASS_EMAIL_INVALID");
  const normalized = value.trim().toLowerCase();
  if (!normalized || normalized.length > 320 || !REQUEST_EMAIL.test(normalized)) fail("LICENSE_PASS_EMAIL_INVALID");
  return normalized;
}
const GROUP_ID = /^[A-Za-z0-9_-]{1,128}$/;
const SUBJECT_ID = /^[^\u0000-\u001F\u007F]{1,320}$/;

export function normalizedWalletAddress(value) {
  return typeof value === "string" && WALLET_ADDRESS.test(value) ? value.toLowerCase() : null;
}

export function normalizeWalletGroupOverrides(input, previous = []) {
  const source = input === undefined ? previous : input;
  if (!Array.isArray(source) || source.length > 100) fail("LICENSE_PASS_GROUP_OVERRIDES_INVALID");
  const seen = new Set();
  return source.map(row => {
    if (!row || typeof row !== "object" || Array.isArray(row) || typeof row.groupId !== "string" || !GROUP_ID.test(row.groupId) || seen.has(row.groupId)) fail("LICENSE_PASS_GROUP_OVERRIDES_INVALID");
    seen.add(row.groupId);
    const terms = row.leaseTerms;
    if (!terms || typeof terms !== "object" || Array.isArray(terms) || Object.keys(terms).some(key => !["sharePercentage", "durationMonths", "minUptimePercentage", "marketplaceOn"].includes(key))) fail("LICENSE_PASS_GROUP_OVERRIDES_INVALID");
    // Validate each supplied term now. Missing fields deliberately inherit the
    // wallet defaults at inventory refresh time.
    validatedPassTerms({ sharePercentage: 50, durationMonths: 2, minUptimePercentage: 30, marketplaceOn: false, ...terms });
    return { groupId: row.groupId, leaseTerms: { ...terms } };
  });
}

export function normalizeWalletInventoryPolicy(input = {}, previous = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) fail("LICENSE_PASS_POLICY_INVALID");
  const scalableMode = input.scalableMode === undefined ? previous.scalableMode === true : input.scalableMode;
  const explicitOptIn = input.explicitOptIn === undefined ? previous.explicitOptIn === true : input.explicitOptIn;
  const inventoryLimit = input.inventoryLimit === undefined ? previous.inventoryLimit ?? 1000 : input.inventoryLimit;
  if (typeof scalableMode !== "boolean" || typeof explicitOptIn !== "boolean") fail("LICENSE_PASS_POLICY_INVALID");
  if (!Number.isSafeInteger(inventoryLimit) || inventoryLimit < 1 || inventoryLimit > 1000) fail("LICENSE_PASS_INVENTORY_LIMIT_INVALID");
  const readyLeaseLimit = input.readyLeaseLimit === undefined ? previous.readyLeaseLimit ?? 1000 : input.readyLeaseLimit;
  if (!Number.isSafeInteger(readyLeaseLimit) || readyLeaseLimit < 0 || readyLeaseLimit > 1000) fail("LICENSE_PASS_READY_LEASE_LIMIT_INVALID");
  if (explicitOptIn && !scalableMode) fail("LICENSE_PASS_OPT_IN_REQUIRES_WALLET_MODE", 409);
  const subjectSource = input.ownerSubjectId === undefined ? previous.ownerSubjectId ?? null : input.ownerSubjectId;
  const walletSource = input.ownerWalletAddress === undefined ? previous.ownerWalletAddress ?? null : input.ownerWalletAddress;
  const ownerSubjectId = subjectSource === null ? null : typeof subjectSource === "string" && SUBJECT_ID.test(subjectSource) ? subjectSource : fail("LICENSE_PASS_OWNER_BINDING_INVALID");
  const ownerWalletAddress = walletSource === null ? null : normalizedWalletAddress(walletSource);
  if ((ownerSubjectId === null) !== (ownerWalletAddress === null) || (walletSource !== null && ownerWalletAddress === null)) fail("LICENSE_PASS_OWNER_BINDING_INVALID");
  const groupOverrides = normalizeWalletGroupOverrides(input.groupOverrides, previous.groupOverrides ?? []);
  return { scalableMode, explicitOptIn, inventoryLimit, readyLeaseLimit, ownerSubjectId, ownerWalletAddress, groupOverrides };
}

export function licensePassOriginAllowed(config, origin) {
  if (!Array.isArray(config?.allowedOrigins) || config.allowedOrigins.length === 0) return true;
  return typeof origin === "string" && config.allowedOrigins.includes(origin);
}

export function assertWalletInventoryPolicy(config, { origin, now }) {
  if (config?.policyVersion !== 2 || config.scalableMode !== true || config.explicitOptIn !== true
    || config.hardLimit !== 0 || !config.ownerSubjectId || !normalizedWalletAddress(config.ownerWalletAddress)
    || !Number.isSafeInteger(config.inventoryLimit) || config.inventoryLimit < 1 || config.inventoryLimit > 1000
    || !Number.isSafeInteger(config.readyLeaseLimit ?? 1000) || (config.readyLeaseLimit ?? 1000) < 0 || (config.readyLeaseLimit ?? 1000) > 1000
    || !Array.isArray(config.allowedOrigins)) fail("LICENSE_PASS_POLICY_REQUIRED", 403);
  if (config.state !== "open") fail("LICENSE_PASS_WIDGET_CLOSED", 403);
  if (config.passExpiresAt && Date.parse(config.passExpiresAt) <= now) fail("LICENSE_PASS_EXPIRED", 403);
  if (!licensePassOriginAllowed(config, origin)) fail("LICENSE_PASS_DOMAIN_NOT_ALLOWED", 403);
  return config;
}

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

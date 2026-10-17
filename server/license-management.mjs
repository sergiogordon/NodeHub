import { ProviderError } from "./provider-http.mjs";
import { normalizeLicenseSettings } from "./schemas.mjs";

export const LICENSE_MANAGEMENT_ROUTE = "/api/licenses/management";

function exactQuery(params, keys) {
  for (const key of params.keys()) {
    if (!keys.includes(key) || params.getAll(key).length !== 1) throw new ProviderError("READ_QUERY_NOT_ALLOWED", 400);
  }
  for (const key of keys) {
    if (params.get(key) === null) throw new ProviderError("LICENSE_MANAGEMENT_QUERY_INVALID", 400);
  }
}

export function parseLicenseManagementQuery(params = new URLSearchParams()) {
  exactQuery(params, ["licenseId", "page"]);
  const licenseId = params.get("licenseId");
  if (!licenseId || !/^[A-Za-z0-9_-]{1,128}$/.test(licenseId)) throw new ProviderError("LICENSE_SELECTOR_INVALID", 400);
  const rawPage = params.get("page");
  if (!/^[1-9]\d{0,3}$/.test(rawPage)) throw new ProviderError("READ_PAGE_INVALID", 400);
  const page = Number(rawPage);
  if (page > 5001) throw new ProviderError("READ_PAGE_INVALID", 400);
  return Object.freeze({ licenseId, page });
}

function booleanOrNull(value) {
  return value === true || value === false ? value : null;
}

function percentage(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;
}

function durationMonths(value) {
  return Number.isSafeInteger(value) && value >= 0 && value <= 120 ? value : null;
}

function timestamp(value) {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : null;
}

function settingsRecord(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const leaseDefaultSharePercentage = percentage(raw.leaseDefaultSharePercentage ?? raw.licenseLeaseDefaultSharePercentage);
  const leaseDefaultDurationMonths = durationMonths(raw.leaseDefaultDurationMonths ?? raw.licenseLeaseDefaultDurationMonths);
  const leaseDefaultMinUptimePercentage = percentage(raw.leaseDefaultMinUptimePercentage ?? raw.licenseLeaseDefaultMinUptimePercentage);
  const marketplaceOn = booleanOrNull(raw.marketplaceOn ?? raw.licenseMarketplaceOn);
  if (leaseDefaultSharePercentage == null || leaseDefaultDurationMonths == null || leaseDefaultMinUptimePercentage == null || marketplaceOn == null) return null;
  return { leaseDefaultSharePercentage, leaseDefaultDurationMonths, leaseDefaultMinUptimePercentage, marketplaceOn };
}

function settingsFromRpc(licenseId, settings) {
  if (settings == null) return null;
  const rows = Array.isArray(settings) ? settings : [settings];
  if (rows.length > 1) throw new ProviderError("LICENSE_SETTINGS_TARGET_MISMATCH", 502);
  const row = rows[0];
  if (!row) return null;
  if (row.licenseId != null && row.licenseId !== licenseId) throw new ProviderError("LICENSE_SETTINGS_TARGET_MISMATCH", 502);
  if (Array.isArray(settings)) {
    try { return normalizeLicenseSettings(settings); }
    catch { return settingsRecord(row); }
  }
  return settingsRecord(row);
}

function settingsFromWallet(walletSettings) {
  const row = Array.isArray(walletSettings) ? walletSettings[0] : walletSettings;
  return settingsRecord(row);
}

/**
 * Per-license settings are often absent: the portal treats an empty
 * `licenses_get_license_settings` array as "no override" and displays the
 * defaults already attached to the license row (`settings.source` of `license`
 * or `wallet`). The editor then falls back to `wallet_settings_get`, whose
 * fields use the `licenseLeaseDefault*` names. Either of those is the future
 * default; an empty override list is not an empty configuration.
 */
export function needsWalletLeaseDefaults(licenseId, settings, row) {
  try {
    if (settingsFromRpc(licenseId, settings)) return false;
  } catch {
    return false;
  }
  return settingsRecord(row?.settings) == null;
}

/**
 * The inventory header and the provider's own extend control both use the
 * license row's `leaseTo`. `get_lease_id_by_license.endAt` is a different
 * field and, on a live leased license, was a year later while the share
 * matched. Adding months to that later timestamp would preview the wrong end.
 * Share and minimum uptime still come from the lease record when it has them.
 */
function currentLease(row, providerLease) {
  const provider = providerLease && typeof providerLease === "object" ? providerLease : null;
  const startAt = timestamp(row?.leaseFrom) ?? provider?.startAt ?? null;
  const endAt = timestamp(row?.leaseTo) ?? provider?.endAt ?? null;
  const sharePercentage = percentage(provider?.sharePercentage) ?? percentage(row?.leaseSharePercentage);
  const minUptimePercentage = percentage(provider?.minUptimePercentage) ?? percentage(row?.leaseMinUptimePercentage);
  if (!startAt && !endAt && sharePercentage == null && minUptimePercentage == null) return null;
  return { startAt, endAt, sharePercentage, minUptimePercentage };
}

/**
 * `licenses_get_all_ids` is where the provider reports `isLeased`. Captured
 * `licenses_get_licenses` rows omit that flag; the portal derives "leased"
 * from `leaseState`, then from `leaseUserId` plus a future `leaseTo`.
 */
function reportedLeased(identity, row, nowMs) {
  const identityFlag = booleanOrNull(identity?.isLeased);
  if (identityFlag != null) return identityFlag;
  if (row.leaseState === "leased") return true;
  if (row.leaseState === "not_leased") return false;
  const rowFlag = booleanOrNull(row.isLeased);
  if (rowFlag != null) return rowFlag;
  const end = Date.parse(row.leaseTo ?? "");
  if (typeof row.leaseUserId === "string" && row.leaseUserId && Number.isFinite(end) && end > nowMs) return true;
  return null;
}

export function normalizeLicenseManagement({ licenseId, row, identity, settings, lease, walletSettings, observedAt, nowMs = Date.now() }) {
  if (!row || row.id !== licenseId) throw new ProviderError("LICENSE_MANAGEMENT_INVALID", 502);
  return {
    source: "upstream",
    licenseId,
    alias: row.alias ?? null,
    isBound: booleanOrNull(identity?.isBound) ?? booleanOrNull(row.isBound),
    isLeased: reportedLeased(identity, row, nowMs),
    lease: currentLease(row, lease),
    settings: settingsFromRpc(licenseId, settings) ?? settingsRecord(row.settings) ?? settingsFromWallet(walletSettings),
    observedAt,
  };
}

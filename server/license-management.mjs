import { ProviderError } from "./provider-http.mjs";
import { normalizeLeaseDetails, normalizeLicenseSettings } from "./schemas.mjs";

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

export function normalizeLicenseManagement({ licenseId, row, settings, lease, observedAt }) {
  if (!row || row.id !== licenseId) throw new ProviderError("LICENSE_MANAGEMENT_INVALID", 502);
  if (settings !== undefined && settings !== null) {
    if (!Array.isArray(settings) || settings.length > 1 || (settings[0] && settings[0].licenseId !== licenseId)) {
      throw new ProviderError("LICENSE_SETTINGS_TARGET_MISMATCH", 502);
    }
  }
  return {
    source: "upstream",
    licenseId,
    alias: row.alias ?? null,
    isBound: row.isBound ?? null,
    isLeased: row.isLeased ?? null,
    lease: lease === undefined ? null : normalizeLeaseDetails(lease),
    settings: settings === undefined ? null : normalizeLicenseSettings(settings),
    observedAt,
  };
}

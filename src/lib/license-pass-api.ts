import { sessionReadFetch } from "./session-read-cache.ts";
import type { LicensePassProviderTerms } from "./license-pass";

export type LicensePassLeaseTerms = {
  sharePercentage: number;
  durationMonths: number;
  minUptimePercentage: number;
  marketplaceOn: boolean;
};

export type LicensePassWalletGroupOverride = {
  groupId: string;
  leaseTerms: Partial<LicensePassLeaseTerms>;
};

export type LicensePassWalletGroupOption = {
  groupId: string;
  name: string;
  licenseCount: number;
};

export type LicensePassPoolEntry = {
  entryId: string;
  licenseId: string;
  alias: string | null;
  state: "available" | "reserved" | "assigned" | "disabled";
  leaseState: string;
  allocatable: boolean;
  reservedUntil: string | null;
  updatedAt: string;
};

export type LicensePassConfigData = {
  adminToolsEnabled?: boolean;
  existingCodesOnly?: boolean;
  stockResult?: { imported: number; verified: number; rejected: Array<{ licenseId: string; reason: string }> };
  maintenance?: { passWritesFrozen: boolean; issuingPaused?: boolean };
  widget: {
    widgetId: string;
    name: string;
    terms: string;
    state: "open" | "closed";
    tokenIssuedAt: string | null;
    hasToken: boolean;
    hasSecondaryToken?: boolean;
    scriptUrl: string | null;
    claimUrl: string | null;
    hostedRequestPathPrefix?: string;
    policyVersion?: number;
    revision?: number;
    hardLimit?: number;
    allowedOrigins?: string[];
    passExpiresAt?: string | null;
    scalableMode?: boolean;
    explicitOptIn?: boolean;
    inventoryLimit?: number | null;
    readyLeaseLimit?: number | null;
    inventoryRevision?: number | null;
    groupOverrides?: LicensePassWalletGroupOverride[];
    legacy?: boolean;
  } | null;
  pool: { available: number; reserved: number; assigned: number; disabled: number; total: number };
  inventory?: { ready: boolean; refreshedAt: string | null; limit: number; availableCount: number } | null;
  walletModeEnabled?: boolean;
  walletOptions?: { available: boolean; groups: LicensePassWalletGroupOption[]; defaults: LicensePassLeaseTerms | null };
  poolEntries: LicensePassPoolEntry[];
  defaults: LicensePassProviderTerms;
  terms: LicensePassLeaseTerms & { unoSharePercentage: number; uloSharePercentage: number };
  termBounds: { sharePercentage: { min: number; max: number }; durationMonths: { min: number; max: number }; minUptimePercentage: { min: number; max: number } };
  writeGate: { enabled: boolean; reason: string };
  reservationTtlMs: number;
  actions: string[];
  token?: string | null;
  poolResult?: unknown;
  admissions?: number | null;
  passes?: Array<NonNullable<LicensePassConfigData["widget"]> & { uloSharePercentage: number; unoSharePercentage: number }>;
  rejected?: Array<{ licenseId: string; reason: string }>;
};

export type LicensePassAllocation = {
  canReconcile?: boolean;
  reservationId: string;
  state: "reserved" | "issued" | "failed_safe" | "ambiguous" | "released";
  reason: string | null;
  leaseStartsAt: string | null;
  leaseEndsAt: string | null;
  uloSharePercentage: number | null;
  unoSharePercentage: number | null;
  minimumUptimePercentage: number | null;
  createdAt: string;
  updatedAt: string;
  reconciledAt: string | null;
};

export type LicensePassActivityData = {
  allocations: LicensePassAllocation[];
  reservations: Array<{ passId: string; license: { id: string; alias: string | null }; state: string; allocation: LicensePassAllocation | null; createdAt: string; expiresAt: string; updatedAt: string }>;
  jobs: Array<{ jobId: string; passId: string; kind: string; state: string; reason: string | null; createdAt: string; updatedAt: string }>;
};

export class LicensePassApiError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, status: number) {
    super(code);
    this.name = "LicensePassApiError";
    this.code = code;
    this.status = status;
  }
}

function assertResponse(path: string, response: Response, body: any) {
  if (!body || body.version !== 1 || body.route !== path || body.state !== "ok") {
    throw new LicensePassApiError(body?.error?.code ?? "LICENSE_PASS_RESPONSE_INVALID", response.status || 502);
  }
  return body;
}

async function command<T>(path: string, body: object, fetcher: typeof fetch = fetch): Promise<T> {
  const response = await sessionReadFetch(path, {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
  }, fetcher);
  let payload: any = null;
  try { payload = await response.json(); } catch { throw new LicensePassApiError("LICENSE_PASS_RESPONSE_INVALID", response.status || 502); }
  if (!response.ok) throw new LicensePassApiError(payload?.error?.code ?? "LICENSE_PASS_REQUEST_FAILED", response.status);
  return assertResponse(path, response, payload).data as T;
}

export async function getLicensePassConfig(fetcher: typeof fetch = fetch): Promise<LicensePassConfigData> {
  const path = "/api/license-pass/config";
  const response = await sessionReadFetch(path, { credentials: "same-origin", cache: "no-store", headers: { accept: "application/json" } }, fetcher);
  let payload: any = null;
  try { payload = await response.json(); } catch { throw new LicensePassApiError("LICENSE_PASS_RESPONSE_INVALID", response.status || 502); }
  if (!response.ok) throw new LicensePassApiError(payload?.error?.code ?? "LICENSE_PASS_REQUEST_FAILED", response.status);
  return assertResponse(path, response, payload).data as LicensePassConfigData;
}

export function updateLicensePass(body: object, fetcher: typeof fetch = fetch) {
  return command<LicensePassConfigData>("/api/license-pass/config", body, fetcher);
}

export async function getLicensePasses(widgetId?: string, fetcher: typeof fetch = fetch): Promise<LicensePassConfigData> {
  const path = "/api/license-pass/passes";
  const url = widgetId ? `${path}?widgetId=${encodeURIComponent(widgetId)}` : path;
  const response = await sessionReadFetch(url, { credentials: "same-origin", cache: "no-store", headers: { accept: "application/json" } }, fetcher);
  const payload = await response.json();
  if (!response.ok) throw new LicensePassApiError(payload?.error?.code ?? "LICENSE_PASS_REQUEST_FAILED", response.status);
  return assertResponse(path, response, payload).data as LicensePassConfigData;
}

export function updateScopedLicensePass(body: object, fetcher: typeof fetch = fetch) {
  return command<LicensePassConfigData>("/api/license-pass/passes", body, fetcher);
}

export async function getLicensePassActivity(widgetIdOrFetcher?: string | typeof fetch, fetcher: typeof fetch = fetch): Promise<LicensePassActivityData> {
  const path = "/api/license-pass/activity";
  const widgetId = typeof widgetIdOrFetcher === "string" ? widgetIdOrFetcher : undefined;
  if (typeof widgetIdOrFetcher === "function") fetcher = widgetIdOrFetcher;
  const response = await sessionReadFetch(widgetId ? `${path}?widgetId=${encodeURIComponent(widgetId)}` : path, { credentials: "same-origin", cache: "no-store", headers: { accept: "application/json" } }, fetcher);
  const payload = await response.json();
  if (!response.ok) throw new LicensePassApiError(payload?.error?.code ?? "LICENSE_PASS_REQUEST_FAILED", response.status);
  return assertResponse(path, response, payload).data as LicensePassActivityData;
}

export function reconcileLicensePass(reservationId: string, fetcher: typeof fetch = fetch) {
  return command<{ reservationId: string; state: string; reconciledAt: string }>("/api/license-pass/reconcile", { reservationId }, fetcher);
}

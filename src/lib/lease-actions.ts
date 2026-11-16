export const END_LEASE_ACKNOWLEDGEMENT = "REVOKE LEASE";

export type LeaseActionRequest =
  | { action: "end"; licenseId: string; page: number }
  | { action: "extend"; licenseId: string; page: number; durationMonths: number }
  | { action: "request"; licenseId: string; page: number; durationMonths: number }
  | { action: "settings"; licenseId: string; page: number; leaseDefaultDurationMonths: number; leaseDefaultMinUptimePercentage: number; leaseDefaultSharePercentage: number; marketplaceOn: boolean };

export type LeaseActionPreview = {
  state: "preview";
  scope?: "future defaults only";
  confirmationId: string;
  action: LeaseActionRequest["action"];
  licenseId: string;
  before: {
    isLeased: boolean | null;
    leaseStartAt: string | null;
    leaseEndAt: string | null;
    sharePercentage: number | null;
    minUptimePercentage: number | null;
    settings: { leaseDefaultDurationMonths: number; leaseDefaultMinUptimePercentage: number; leaseDefaultSharePercentage: number; marketplaceOn: boolean } | null;
  };
  proposed: {
    operation: string;
    additionalDurationMonths?: number;
    requestedDurationMonths?: number;
    tentativeLeaseEndAt?: string | null;
    leaseDefaultDurationMonths?: number;
    leaseDefaultMinUptimePercentage?: number;
    leaseDefaultSharePercentage?: number;
    marketplaceOn?: boolean;
  };
  expiresAt: string;
  confirmationRequired: true;
  readbackRequired: true;
  liveAccepted: boolean;
  providerFinancials?: { price: "not-reported"; sideEffects: "unverified" };
};

export type LeaseActionResult = {
  state: "verified" | "unconfirmed";
  action: LeaseActionRequest["action"];
  licenseId: string;
  before: LeaseActionPreview["before"];
  after: LeaseActionPreview["before"] | null;
  checkedAt: string;
};

export class LeaseActionError extends Error {
  code: string;
  status: number;
  constructor(code: string, status: number) { super(code); this.name = "LeaseActionError"; this.code = code; this.status = status; }
}

export function leaseActionErrorMessage(code: string) {
  const messages: Record<string, string> = {
    LEASE_ACTION_DATA_UNAVAILABLE: "NodeHub could not recheck the current license facts. No action was prepared.",
    LEASE_NOT_ACTIVE_OR_UNREPORTED: "This license is not currently reported as actively leased, so an extension or end-lease preview is unavailable.",
    LEASE_SETTINGS_UNAVAILABLE: "Current lease settings were not returned, so NodeHub cannot prepare a settings preview.",
    LIVE_MUTATION_NOT_ACCEPTED: "This provider action is disabled on the current deployment. No change was sent.",
    LEASE_REVOKE_ACK_REQUIRED: "Type REVOKE LEASE to confirm this irreversible revoke. No request was sent.",
    LEASE_OWNER_REQUIRED: "Only this account’s owner wallet can revoke a lease. No request was sent.",
    LEASE_ACTION_CHANGED_SINCE_PREVIEW: "The license changed after the review was prepared. No action was sent; create a fresh review.",
    LEASE_ACTION_CONFIRMATION_INVALID: "This review expired or was already used. Create a fresh review.",
    LEASE_ACTION_IN_PROGRESS: "Another change is already being checked for this license.",
    LEASE_ACTION_IDEMPOTENCY_UNAVAILABLE: "NodeHub’s durable extension protection is unavailable. No provider request was sent.",
    LEASE_EXTENSION_ALREADY_PENDING: "An extension request for this lease may already have reached Unetwork. Do not retry. Check the lease in Unetwork; if its end is unchanged or unclear, contact Unetwork support before trying again.",
    LEASE_EXPIRED: "This lease is expired. NodeHub will not submit an extension for an expired lease.",
    LEASE_ACTION_RESULT_UNAVAILABLE: "An extension request may have reached Unetwork, but NodeHub could not save its result. Do not retry; refresh the provider lease state first.",
    SIGN_IN_REQUIRED: "Your session ended. Sign in again to continue.",
  };
  return messages[code] ?? "NodeHub could not prepare this license action. Check the current license state and try again.";
}

function validId(value: unknown): value is string { return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value); }
function validTime(value: unknown) { return typeof value === "string" && Number.isFinite(Date.parse(value)); }

export async function previewLeaseAction(body: LeaseActionRequest, signal?: AbortSignal, fetcher: typeof fetch = fetch): Promise<LeaseActionPreview> {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (signal?.aborted) cancel(); else signal?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(cancel, 45000);
  try {
    controller.signal.throwIfAborted();
    const response = await fetcher("/api/licenses/management/preview", { method: "POST", credentials: "same-origin", cache: "no-store", signal: controller.signal, headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(body) });
    let result: any;
    try { result = await response.json(); } catch { throw new LeaseActionError("LEASE_ACTION_RESULT_INVALID", response.status || 502); }
    if (!response.ok || result?.version !== 1 || result?.ok !== true) throw new LeaseActionError(result?.error?.code ?? "LEASE_ACTION_PREVIEW_FAILED", response.status || 502);
    if (result.state !== "preview" || result.action !== body.action || !validId(result.licenseId) || result.licenseId !== body.licenseId || typeof result.confirmationId !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(result.confirmationId) || !validTime(result.expiresAt) || result.confirmationRequired !== true || result.readbackRequired !== true || typeof result.liveAccepted !== "boolean" || !result.before || !result.proposed || body.action === "extend" && (result.providerFinancials?.price !== "not-reported" || result.providerFinancials?.sideEffects !== "unverified")) throw new LeaseActionError("LEASE_ACTION_RESULT_INVALID", 502);
    return result as LeaseActionPreview;
  } catch (error) {
    if (signal?.aborted) throw error;
    if (error instanceof LeaseActionError) throw error;
    throw new LeaseActionError("LEASE_ACTION_PREVIEW_FAILED", 503);
  } finally { clearTimeout(timer); signal?.removeEventListener("abort", cancel); }
}

export async function confirmLeaseAction(confirmationId: string, action: LeaseActionRequest["action"], licenseId: string, signal?: AbortSignal, fetcher: typeof fetch = fetch, acknowledgement?: string): Promise<LeaseActionResult> {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (signal?.aborted) cancel(); else signal?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(cancel, 45000);
  try {
    controller.signal.throwIfAborted();
    const response = await fetcher("/api/licenses/management/confirm", { method: "POST", credentials: "same-origin", cache: "no-store", signal: controller.signal, headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(action === "end" ? { confirmationId, acknowledgement } : { confirmationId }) });
    let result: any;
    try { result = await response.json(); } catch { throw new LeaseActionError("LEASE_ACTION_RESULT_INVALID", response.status || 502); }
    if (!response.ok || result?.version !== 1 || result?.ok !== true) throw new LeaseActionError(result?.error?.code ?? "LEASE_ACTION_CONFIRM_FAILED", response.status || 502);
    if ((result.state !== "verified" && result.state !== "unconfirmed") || result.action !== action || !validId(result.licenseId) || result.licenseId !== licenseId || !result.before || (result.after !== null && !result.after) || !validTime(result.checkedAt)) throw new LeaseActionError("LEASE_ACTION_RESULT_INVALID", 502);
    return result as LeaseActionResult;
  } catch (error) {
    if (signal?.aborted) throw error;
    if (error instanceof LeaseActionError) throw error;
    throw new LeaseActionError("LEASE_ACTION_CONFIRM_FAILED", 503);
  } finally { clearTimeout(timer); signal?.removeEventListener("abort", cancel); }
}

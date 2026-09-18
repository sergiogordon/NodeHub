/**
 * Client half of the bounded license-group adapter (`server/license-groups.mjs`).
 *
 * The group list is a read the group picker needs. Membership is a provider
 * write that is not approved in this build: the console can prepare and post the
 * request, and the server answers `GROUP_WRITE_NOT_APPROVED` before it reaches
 * Unetwork, so a refused add is reported as refused rather than as a change.
 */

export const LICENSE_GROUPS_LIST_PATH = "/api/licenses/groups/list";
export const LICENSE_GROUP_MEMBERSHIP_PATH = "/api/licenses/groups/membership";
export const MAX_GROUP_MEMBERSHIP_LICENSES = 100;

export type LicenseGroupRef = { id: string; name: string; licenseCount: number };

export type LicenseGroupList = { groups: LicenseGroupRef[]; observedAt: string };

export type GroupMembershipResult = { state: "unconfirmed" | "blocked"; groupId: string; licenseIds: string[] };

export class LicenseGroupError extends Error {
  code: string;
  status: number;
  constructor(code: string, status: number) {
    super(code);
    this.name = "LicenseGroupError";
    this.code = code;
    this.status = status;
  }
}

export function groupErrorMessage(code: string) {
  const messages: Record<string, string> = {
    GROUP_WRITE_NOT_APPROVED: "Adding licenses to a group is not enabled until the provider write contract is verified. Nothing changed.",
    LICENSE_GROUP_MEMBERSHIP_INVALID: "Choose between one and one hundred licenses for a single group change.",
    LICENSE_GROUP_TARGET_INVALID: "Choose a group from the list this account returned.",
    LICENSE_OWNER_UNVERIFIED: "NodeHub could not verify that your wallet owns every selected license.",
    LICENSE_GROUP_RESPONSE_INVALID: "The provider group list could not be read in a supported shape.",
    APP_ROUTE_NOT_FOUND: "License groups are not wired into this build yet. No request was sent.",
    SIGN_IN_REQUIRED: "Your session ended. Sign in again to continue.",
  };
  return messages[code] ?? "NodeHub could not complete this group request. No provider state changed.";
}

const LICENSE_ID = /^[A-Za-z0-9_-]{1,128}$/;

function validGroup(value: unknown): value is LicenseGroupRef {
  if (!value || typeof value !== "object") return false;
  const group = value as Partial<LicenseGroupRef>;
  return typeof group.id === "string" && LICENSE_ID.test(group.id) && typeof group.name === "string" && group.name.length > 0 && Number.isSafeInteger(group.licenseCount) && (group.licenseCount as number) >= 0;
}

async function command<T>(path: string, body: unknown, validate: (result: any) => void, signal?: AbortSignal, fetcher: typeof fetch = fetch): Promise<T> {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (signal?.aborted) cancel(); else signal?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(cancel, 30000);
  try {
    controller.signal.throwIfAborted();
    const response = await fetcher(path, { method: "POST", credentials: "same-origin", cache: "no-store", signal: controller.signal, headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(body) });
    let result: any;
    try { result = await response.json(); } catch { throw new LicenseGroupError("LICENSE_GROUP_RESULT_INVALID", response.status || 502); }
    if (!response.ok || result?.version !== 1 || result?.ok !== true) throw new LicenseGroupError(result?.error?.code ?? "LICENSE_GROUP_REQUEST_FAILED", response.status || 502);
    validate(result);
    return result as T;
  } catch (error) {
    if (signal?.aborted) throw error;
    if (error instanceof LicenseGroupError) throw error;
    throw new LicenseGroupError("LICENSE_GROUP_REQUEST_FAILED", 503);
  } finally { clearTimeout(timer); signal?.removeEventListener("abort", cancel); }
}

export function listLicenseGroups(signal?: AbortSignal, fetcher?: typeof fetch) {
  return command<LicenseGroupList>(LICENSE_GROUPS_LIST_PATH, {}, result => {
    if (!Array.isArray(result.groups) || !result.groups.every(validGroup) || typeof result.observedAt !== "string" || !Number.isFinite(Date.parse(result.observedAt))) throw new LicenseGroupError("LICENSE_GROUP_RESULT_INVALID", 502);
  }, signal, fetcher);
}

export function addLicensesToGroup(groupId: string, licenseIds: readonly string[], signal?: AbortSignal, fetcher?: typeof fetch) {
  const ids = Array.from(new Set(licenseIds));
  if (typeof groupId !== "string" || !LICENSE_ID.test(groupId)) throw new LicenseGroupError("LICENSE_GROUP_TARGET_INVALID", 400);
  if (ids.length === 0 || ids.length > MAX_GROUP_MEMBERSHIP_LICENSES || ids.some(id => !LICENSE_ID.test(id))) throw new LicenseGroupError("LICENSE_GROUP_MEMBERSHIP_INVALID", 400);
  return command<GroupMembershipResult>(LICENSE_GROUP_MEMBERSHIP_PATH, { groupId, licenseIds: ids }, result => {
    if (result.state !== "unconfirmed" && result.state !== "blocked") throw new LicenseGroupError("LICENSE_GROUP_RESULT_INVALID", 502);
    if (result.groupId !== groupId || !Array.isArray(result.licenseIds) || !result.licenseIds.every((id: unknown) => typeof id === "string" && LICENSE_ID.test(id))) throw new LicenseGroupError("LICENSE_GROUP_RESULT_INVALID", 502);
  }, signal, fetcher);
}

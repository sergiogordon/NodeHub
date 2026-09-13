export type AliasPreview = { confirmationId: string; licenseId: string; before: string; after: string; expiresAt: string; liveAccepted: boolean };
export type AliasResult = { state: "verified" | "unconfirmed" | "current"; licenseId: string; alias?: string; checkedAt?: string };
export class AliasError extends Error {
  code: string;
  status: number;
  constructor(code: string, status: number) { super(code); this.code = code; this.status = status; }
}
export function aliasErrorMessage(code: string) {
  const messages: Record<string, string> = {
    ALIAS_VALUE_INVALID: "Use up to 24 characters without control characters.",
    ALIAS_UNCHANGED: "That alias already matches Unetwork. No change is needed.",
    LICENSE_NOT_AVAILABLE: "This license is no longer available in your account.",
    LICENSE_PAGE_CHANGED: "The inventory page changed. Refresh it before editing this license.",
    LICENSE_OWNER_UNVERIFIED: "NodeHub could not verify that your wallet owns this license.",
    ALIAS_CHANGED_SINCE_PREVIEW: "The alias changed after your preview. Review the current value before trying again.",
    ALIAS_CONFIRMATION_INVALID: "This confirmation expired or was already used. Create a fresh preview.",
    ALIAS_CHANGE_IN_PROGRESS: "Another alias change is in progress for this license.",
    ALIAS_RATE_LIMITED: "Too many alias requests. Wait a minute before trying again.",
    LIVE_MUTATION_NOT_ACCEPTED: "Live alias changes are not enabled until the provider write contract is verified. The current alias was not changed.",
    SIGN_IN_REQUIRED: "Your session ended. Sign in again to continue.",
  };
  return messages[code] ?? "NodeHub could not complete this request. Check the current alias before trying another change.";
}
async function command<T>(action: "preview" | "confirm" | "status", body: object, signal?: AbortSignal, fetcher: typeof fetch = fetch): Promise<T> {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (signal?.aborted) cancel();
  else signal?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(cancel, 45000);
  try {
    controller.signal.throwIfAborted();
    const response = await fetcher(`/api/licenses/alias/${action}`, { method: "POST", credentials: "same-origin", cache: "no-store", signal: controller.signal, headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(body) });
    const result = await response.json();
    if (!response.ok || result?.version !== 1 || result?.ok !== true) throw new AliasError(result?.error?.code ?? "ALIAS_REQUEST_FAILED", response.status);
    const validId = typeof result.licenseId === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(result.licenseId);
    const validTime = (value: unknown) => typeof value === "string" && Number.isFinite(Date.parse(value));
    const selected = body as { licenseId?: string; alias?: string };
    if (!validId || (selected.licenseId && result.licenseId !== selected.licenseId)) throw new AliasError("ALIAS_RESULT_UNKNOWN", 502);
    if (action === "preview") {
      if (typeof result.confirmationId !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(result.confirmationId) || typeof result.before !== "string" || result.after !== selected.alias?.trim() || !validTime(result.expiresAt) || typeof result.liveAccepted !== "boolean") throw new AliasError("ALIAS_RESULT_UNKNOWN", 502);
    } else if (result.state !== "unconfirmed" && ((action === "status" ? result.state !== "current" : result.state !== "verified") || typeof result.alias !== "string" || !validTime(result.checkedAt))) throw new AliasError("ALIAS_RESULT_UNKNOWN", 502);
    return result as T;
  } catch (error) {
    if (error instanceof AliasError) throw error;
    throw new AliasError("ALIAS_RESULT_UNKNOWN", 503);
  } finally { clearTimeout(timer); signal?.removeEventListener("abort", cancel); }
}
export const previewAlias = (licenseId: string, page: number, alias: string, signal?: AbortSignal, fetcher?: typeof fetch) => command<AliasPreview>("preview", { licenseId, page, alias }, signal, fetcher);
export const confirmAlias = (confirmationId: string, signal?: AbortSignal, fetcher?: typeof fetch) => command<AliasResult>("confirm", { confirmationId }, signal, fetcher);
export const checkAlias = (licenseId: string, page: number, signal?: AbortSignal, fetcher?: typeof fetch) => command<AliasResult>("status", { licenseId, page }, signal, fetcher);

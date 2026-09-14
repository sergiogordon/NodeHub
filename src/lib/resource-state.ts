import { BffClientError, type ReadEnvelope } from "./bff-client";

export type Resource<T> = {
  identity: string;
  data: T | null;
  loading: boolean;
  error: string | null;
  partial: boolean;
  missing: string[];
};

// Each read belongs to one account/page lifetime. A late result must not
// restore old data or sign out a newly selected account.
export function startResourceRead<T>(
  identity: string,
  loader: (signal?: AbortSignal) => Promise<ReadEnvelope<T>>,
  publish: (value: Resource<T>) => void,
  onUnauthorized?: () => void,
) {
  let active = true;
  const controller = new AbortController();
  const empty: Resource<T> = { identity, data: null, loading: false, error: null, partial: false, missing: [] };
  publish({ ...empty, loading: true });
  void Promise.resolve().then(() => loader(controller.signal)).then(envelope => {
    if (!active) return;
    publish({
      ...empty,
      data: envelope.data,
      error: envelope.state === "unavailable" || envelope.state === "error" ? "These records could not be loaded. Refresh to try again." : null,
      partial: envelope.state === "partial",
      missing: envelope.sources.filter(s => s.state !== "ok").map(s => s.id),
    });
  }, error => {
    if (!active) return;
    const unauthorized = error instanceof BffClientError && error.status === 401;
    const timedOut = error instanceof BffClientError && error.code === "BFF_READ_TIMEOUT";
    const licenseUnavailable = error instanceof BffClientError && error.code === "LICENSE_NOT_AVAILABLE";
    const accountErrors: Record<string, string> = {
      SUBSCRIPTION_INACTIVE: "Subscription access is unavailable. Check Account & plan in Settings; refreshing or signing in again will not resolve a billing issue.",
      PLAN_USAGE_LIMIT_REACHED: "Your monthly draft allowance has been reached. Review existing drafts or check your usage in Settings.",
      MESSAGE_ASSIST_IN_PROGRESS: "Draft preparation is already running for this account. Wait for it to finish before trying again.",
      PLAN_NOT_CONFIGURED: "Your account plan is unavailable. Contact the NodeHub administrator.",
      TENANT_DIRECTORY_STORAGE_UNAVAILABLE: "Account storage is temporarily unavailable. Try again after service is restored.",
    };
    const accountError = error instanceof BffClientError ? accountErrors[error.code] : undefined;
    publish({ ...empty, error: accountError ?? (unauthorized ? "Your account session has ended. Sign in again to continue." : licenseUnavailable ? "This license is not available in your current account. Refresh the license list." : timedOut ? "This request took too long. Refresh to try again." : "We couldn’t load this section. Refresh to try again.") });
    if (unauthorized) onUnauthorized?.();
  });
  return () => { active = false; controller.abort(); };
}

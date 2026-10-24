import { BffClientError, type ReadEnvelope } from "./bff-client";

export type Resource<T> = {
  identity: string;
  data: T | null;
  loading: boolean;
  /** True while a read is replacing data that is already on screen. */
  refreshing?: boolean;
  error: string | null;
  /** A failed revalidation that did not invalidate the last good snapshot. */
  refreshError?: string | null;
  /** Compatibility timestamp; prefer observedAt or receivedAt when labeling it. */
  updatedAt?: string;
  /** A provider-supplied observation time, when the payload exposes one. */
  observedAt?: string;
  /** When NodeHub received the successful envelope. */
  receivedAt?: string;
  errorCode?: string;
  requestId?: string;
  partial: boolean;
  missing: string[];
};

export type ResourceReadOptions<T> = {
  previous?: Resource<T> | null;
  /** Reuse a recent complete result without a redundant navigation fetch. */
  freshMs?: number;
  /** Explicit resource namespace. Required for cache/deduplication. */
  cacheKey?: string;
  /** Account/session scope used when clearing cached reads. */
  scopeKey?: string;
};

function dataObservedAt<T>(data: T | null) {
  if (data && typeof data === "object" && "observedAt" in data) {
    const observedAt = (data as { observedAt?: unknown }).observedAt;
    if (typeof observedAt === "string" && Number.isFinite(Date.parse(observedAt))) return new Date(observedAt).toISOString();
  }
  return undefined;
}

type CachedResource = { scopeKey: string; resource: Resource<unknown> };
type InFlightRead = {
  scopeKey: string;
  controller: AbortController;
  promise: Promise<ReadEnvelope<unknown>>;
  subscribers: number;
  settled: boolean;
};

const resourceCache = new Map<string, CachedResource>();
const resourceInflight = new Map<string, InFlightRead>();
const resourceScopeGenerations = new Map<string, number>();
let resourceCacheEpoch = 0;

function scopeGeneration(scopeKey: string) {
  return resourceCacheEpoch + (resourceScopeGenerations.get(scopeKey) ?? 0);
}

function cacheEntry<T>(cacheKey: string | undefined, scopeKey: string, identity: string) {
  if (!cacheKey) return null;
  const entry = resourceCache.get(cacheKey);
  return entry && entry.scopeKey === scopeKey && entry.resource.identity === identity
    ? entry.resource as Resource<T>
    : null;
}

/** Read a session-scoped snapshot for a namespaced resource. */
export function readResourceCache<T>(cacheKey: string, scopeKey: string, identity: string) {
  return cacheEntry<T>(cacheKey, scopeKey, identity);
}

/** Clear account/session snapshots and invalidate any late shared responses. */
export function clearResourceCache(scopeKey?: string) {
  if (scopeKey === undefined) {
    resourceCache.clear();
    resourceScopeGenerations.clear();
    resourceCacheEpoch += 1;
    for (const [key, entry] of resourceInflight) {
      resourceInflight.delete(key);
      entry.controller.abort();
    }
    return;
  }
  for (const [key, entry] of resourceCache) if (entry.scopeKey === scopeKey) resourceCache.delete(key);
  resourceScopeGenerations.set(scopeKey, (resourceScopeGenerations.get(scopeKey) ?? 0) + 1);
  for (const [key, entry] of resourceInflight) if (entry.scopeKey === scopeKey) {
    resourceInflight.delete(key);
    entry.controller.abort();
  }
}

// Each read belongs to one account/page lifetime. A late result must not
// restore old data or sign out a newly selected account.
export function startResourceRead<T>(
  identity: string,
  loader: (signal?: AbortSignal) => Promise<ReadEnvelope<T>>,
  publish: (value: Resource<T>) => void,
  onUnauthorized?: () => void,
  options: ResourceReadOptions<T> = {},
) {
  let active = true;
  const empty: Resource<T> = { identity, data: null, loading: false, refreshing: false, error: null, refreshError: null, partial: false, missing: [] };
  const scopeKey = options.scopeKey ?? identity;
  const generation = scopeGeneration(scopeKey);
  const cached = cacheEntry<T>(options.cacheKey, scopeKey, identity);
  const previous = options.previous?.identity === identity && options.previous.data !== null
    ? options.previous
    : cached?.data !== null ? cached : null;
  if (cached && !cached.partial && !cached.error && !cached.refreshError && cached.receivedAt && options.freshMs && Date.now() - Date.parse(cached.receivedAt) < options.freshMs) {
    publish({ ...cached, loading: false, refreshing: false });
    return () => { active = false; };
  }
  publish(previous
    ? { ...previous, loading: true, refreshing: true, error: null, refreshError: null }
    : { ...empty, loading: true });

  let read: InFlightRead;
  if (options.cacheKey) {
    const existing = resourceInflight.get(options.cacheKey);
    if (existing && existing.scopeKey === scopeKey) read = existing;
    else {
      const controller = new AbortController();
      const promise = Promise.resolve().then(() => loader(controller.signal)) as Promise<ReadEnvelope<unknown>>;
      read = { scopeKey, controller, promise, subscribers: 0, settled: false };
      resourceInflight.set(options.cacheKey, read);
      void promise.then(() => {
        read.settled = true;
        if (resourceInflight.get(options.cacheKey!) === read) resourceInflight.delete(options.cacheKey!);
      }, () => {
        read.settled = true;
        if (resourceInflight.get(options.cacheKey!) === read) resourceInflight.delete(options.cacheKey!);
      });
    }
  } else {
    const controller = new AbortController();
    const promise = Promise.resolve().then(() => loader(controller.signal)) as Promise<ReadEnvelope<unknown>>;
    read = { scopeKey, controller, promise, subscribers: 0, settled: false };
  }
  read.subscribers += 1;
  let released = false;
  const release = () => { if (!released) { released = true; read.subscribers = Math.max(0, read.subscribers - 1); } };
  const controller = read.controller;
  void read.promise.then(envelope => {
    if (!active || scopeGeneration(scopeKey) !== generation) return;
    const typedEnvelope = envelope as ReadEnvelope<T>;
    const receivedAt = new Date().toISOString();
    const observedAt = dataObservedAt(typedEnvelope.data);
    const next: Resource<T> = {
      ...empty,
      data: typedEnvelope.data,
      updatedAt: typedEnvelope.data === null ? undefined : observedAt ?? receivedAt,
      observedAt,
      receivedAt: typedEnvelope.data === null ? undefined : receivedAt,
      error: typedEnvelope.state === "unavailable" || typedEnvelope.state === "error" ? "These records could not be loaded. Refresh to try again." : null,
      partial: typedEnvelope.state === "partial",
      missing: typedEnvelope.sources.filter(s => s.state !== "ok").map(s => s.id),
    };
    // A structured unavailable/error envelope is a failed revalidation just
    // like a transport failure. Keep the last good snapshot visible.
    if (previous && (typedEnvelope.state === "unavailable" || typedEnvelope.state === "error")) {
      const retained = { ...previous,
        loading: false,
        refreshing: false,
        error: null,
        refreshError: "The latest data could not be refreshed. Showing the last successful snapshot.",
      };
      publish(retained);
      if (options.cacheKey && scopeGeneration(scopeKey) === generation) resourceCache.set(options.cacheKey, { scopeKey, resource: retained });
      return;
    }
    publish(next);
    if (options.cacheKey && next.data !== null && scopeGeneration(scopeKey) === generation) resourceCache.set(options.cacheKey, { scopeKey, resource: next });
  }, error => {
    if (!active || scopeGeneration(scopeKey) !== generation) return;
    const unauthorized = error instanceof BffClientError && error.status === 401;
    const timedOut = error instanceof BffClientError && error.code === "BFF_READ_TIMEOUT";
    const licenseUnavailable = error instanceof BffClientError && error.code === "LICENSE_NOT_AVAILABLE";
    const accountErrors: Record<string, string> = {
      MESSAGING_NO_ACTIVE_LEASE: "This license no longer has an active lease. Choose another operator or refresh the license list.",
      LICENSE_PAGE_CHANGED: "The license list changed. Search for the license again to open its current record.",
      MESSAGING_ELIGIBILITY_UNAVAILABLE: "Unetwork did not return messaging eligibility for this lease. Try again; no message has been sent.",
      MESSAGING_LEASE_MISMATCH: "The lease information could not be verified. Refresh this conversation before continuing.",
      MESSAGING_TARGET_CHANGED: "The lease or conversation changed. Refresh before reviewing a message.",
      LICENSE_OWNER_UNVERIFIED: "License ownership could not be verified for this account. Refresh the license list.",
      PROVIDER_SCHEMA_INVALID: "Unetwork returned an unexpected response. Try again or share the diagnostic code with your NodeHub administrator.",
      SUBSCRIPTION_INACTIVE: "Subscription access is unavailable. Check Account & plan in Settings; refreshing or signing in again will not resolve a billing issue.",
      PLAN_USAGE_LIMIT_REACHED: "Your monthly draft allowance has been reached. Review existing drafts or check your usage in Settings.",
      MESSAGE_ASSIST_IN_PROGRESS: "Draft preparation is already running for this account. Wait for it to finish before trying again.",
      PLAN_NOT_CONFIGURED: "Your account plan is unavailable. Contact the NodeHub administrator.",
      TENANT_DIRECTORY_STORAGE_UNAVAILABLE: "Account storage is temporarily unavailable. Try again after service is restored.",
    };
    const accountError = error instanceof BffClientError ? accountErrors[error.code] : undefined;
    const message = accountError ?? (unauthorized ? "Your account session has ended. Sign in again to continue." : licenseUnavailable ? "This license is not available in your current account. Refresh the license list." : timedOut ? "This request took too long. Refresh to try again." : "We couldn’t load this section. Refresh to try again.");
    if (previous && !unauthorized) {
      publish({ ...previous,
        loading: false,
        refreshing: false,
        error: null,
        refreshError: "The latest data could not be refreshed. Showing the last successful snapshot.",
        errorCode: error instanceof BffClientError && /^[A-Z0-9_]{1,96}$/.test(error.code) ? error.code : undefined,
        requestId: error instanceof BffClientError && error.requestId && /^[A-Za-z0-9-]{1,96}$/.test(error.requestId) ? error.requestId : undefined,
      });
    } else publish({ ...empty,
      errorCode: error instanceof BffClientError && /^[A-Z0-9_]{1,96}$/.test(error.code) ? error.code : undefined,
      requestId: error instanceof BffClientError && error.requestId && /^[A-Za-z0-9-]{1,96}$/.test(error.requestId) ? error.requestId : undefined,
      error: message });
    if (unauthorized) onUnauthorized?.();
  }).finally(() => {
    release();
  });
  return () => {
    active = false;
    release();
    if (read.subscribers === 0 && !read.settled) {
      if (options.cacheKey && resourceInflight.get(options.cacheKey) === read) resourceInflight.delete(options.cacheKey);
      controller.abort();
    }
  };
}

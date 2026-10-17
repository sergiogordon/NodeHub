import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getLicenseDirectoryGroups, getLicenseDirectorySearch, getLicenseInventorySnapshot, getLicenseIndexProgress, type LicenseDirectoryFilters, type LicenseDirectoryGroups, type LicenseDirectorySearch, type LicenseInventorySnapshot } from "./bff-client";
import { LICENSE_DIRECTORY_BUILD_MAX_ATTEMPTS, licenseDirectoryStatus, mergeLicenseDirectoryRead } from "./license-directory-status";
import { readLicenseCatalogCache, writeLicenseCatalogCache } from "./license-local-cache";
import { startResourceRead, type Resource } from "./resource-state";

type SearchOptions = {
  query: string;
  page?: number;
  pageSize?: number;
  leasedOnly?: boolean;
  identity?: string;
  revision?: number;
  enabled?: boolean;
  filters?: LicenseDirectoryFilters;
  onUnauthorized?: () => void;
};

// An account-wide index can span several provider reads. Poll at a bounded rate
// until the build completes or the per-query attempt budget is spent.
const INDEX_BUILD_POLL_MS = 1200;
// Floor for /api/licenses/index. The server hint is two seconds; never schedule
// the next progress read sooner than that, including while a snapshot is indexing.
const INDEX_PROGRESS_POLL_FLOOR_MS = 2_000;

// The account catalog changes on the order of a month, while uptime, stage and
// pending rewards move constantly. The browser keeps the catalog for a week in
// memory and in IndexedDB, so a reload paints the last snapshot and then asks
// whether that indexedAt is still current.
export const LICENSE_INVENTORY_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

// One account-wide snapshot build can span several provider reads. Poll at a
// bounded rate until it completes, or until this attempt budget is spent.
const INVENTORY_BUILD_POLL_MS = 1500;
export const LICENSE_INVENTORY_BUILD_MAX_ATTEMPTS = 600;

export type LicenseInventoryPhase = "idle" | "building" | "ready" | "unavailable";

export type LicenseInventoryStatus = {
  phase: LicenseInventoryPhase;
  /** How far a build has got, while it runs or while it refreshes a snapshot. */
  progress: { indexedCount: number; providerTotal: number | null } | null;
  /** A complete snapshot is on screen and a newer build is running behind it. */
  refreshing: boolean;
};

const IDLE_INVENTORY_STATUS: LicenseInventoryStatus = Object.freeze({ phase: "idle", progress: null, refreshing: false });

type LicenseInventoryCacheEntry = {
  data: LicenseInventorySnapshot;
  storedAt: number;
  // A complete row set can still have an optional companion read (groups,
  // summary, or credits) marked partial. Keep that status beside the cached
  // data so reusing the week-old catalog never presents the companion fields as
  // freshly confirmed.
  partial: boolean;
  missing: string[];
};

// Keyed by authenticated identity, exactly like every other account-scoped read:
// a different wallet never sees the previous account's rows.
const inventoryCache = new Map<string, LicenseInventoryCacheEntry>();
// Every invalidation advances a per-identity generation. A request that started
// before an alias write, logout, or explicit refresh must not repopulate the
// cache with the snapshot it was supposed to replace after that write settles.
const inventoryCacheGeneration = new Map<string, number>();
let inventoryCacheEpoch = 0;
const inventoryCacheKey = (identity: string) => `${identity}:license-inventory`;
const currentInventoryCacheGeneration = (key: string) => inventoryCacheEpoch + (inventoryCacheGeneration.get(key) ?? 0);

/** The cached catalog for one account, or null once it is past its seven days. */
export function readLicenseInventoryCache(identity: string, now = Date.now()): LicenseInventoryCacheEntry | null {
  const key = inventoryCacheKey(identity);
  const entry = inventoryCache.get(key);
  if (!entry) return null;
  if (now - entry.storedAt > LICENSE_INVENTORY_CACHE_TTL_MS) {
    inventoryCache.delete(key);
    return null;
  }
  return entry;
}

/**
 * Drop the cached catalog. A confirmed alias write changes the one part of the
 * table that is otherwise static, so its snapshot is no longer the account's
 * catalog; an explicit rebuild replaces the entry instead of dropping it, so the
 * snapshot on screen stays visible while the new one is built.
 */
export function invalidateLicenseInventory(identity?: string) {
  if (identity === undefined) {
    inventoryCache.clear();
    inventoryCacheGeneration.clear();
    // A global clear is used only as an account/session boundary, but any
    // request already in flight still needs to observe that boundary. The epoch
    // handles keys that were not in the map when the request began.
    inventoryCacheEpoch += 1;
    return;
  }
  const key = inventoryCacheKey(identity);
  inventoryCache.delete(key);
  inventoryCacheGeneration.set(key, (inventoryCacheGeneration.get(key) ?? 0) + 1);
}

/** The four states the inventory can be in, read the same way by every surface. */
export function licenseInventoryStatus(enabled: boolean, resource: Pick<Resource<LicenseInventorySnapshot>, "data" | "error"> | null): LicenseInventoryStatus {
  if (!enabled) return IDLE_INVENTORY_STATUS;
  const coverage = resource?.data?.coverage;
  if (coverage?.state === "complete") {
    const progress = coverage.indexing ?? null;
    return { phase: "ready", progress, refreshing: progress !== null };
  }
  if (coverage?.state === "building") {
    return { phase: "building", progress: { indexedCount: coverage.indexedCount, providerTotal: coverage.providerTotal }, refreshing: false };
  }
  return resource?.error ? { phase: "unavailable", progress: null, refreshing: false } : IDLE_INVENTORY_STATUS;
}

/** The honest progress line for a build, naming the rows already on screen. */
export function licenseInventoryProgressLabel(progress: { indexedCount: number; providerTotal: number | null }, { snapshotOnScreen, detailsComplete = true }: { snapshotOnScreen: boolean; detailsComplete?: boolean }): string {
  const total = progress.providerTotal === null ? "" : ` of ${progress.providerTotal.toLocaleString()}`;
  const visible = snapshotOnScreen
    ? detailsComplete ? "The complete snapshot remains visible while it finishes." : "License IDs remain visible while detailed health data finishes."
    : "The loaded records remain visible while it finishes.";
  return `Indexing ${progress.indexedCount.toLocaleString()}${total} licenses… ${visible}`;
}

/**
 * Fold one inventory read into what is already on screen for the same key.
 *
 * A read still in flight keeps the table that is already there, and a newer build
 * behind a complete snapshot keeps the snapshot's rows while reporting the build
 * as progress. A failed poll attempt inside a running build keeps the build's own
 * progress instead of replacing it with an empty read, but only while another
 * attempt is still coming: on the last attempt no poll remains that could find a
 * healthy answer, so the failure stands as the failure it is.
 *
 * One partial read never erases another. The durable route serves rows only once
 * its index is whole, so a `building` answer from it carries no rows at all,
 * while a walked prefix carries the account's own contiguous head. A building
 * answer therefore leaves rows that are already on screen alone - those rows and
 * their own indexed count are the honest progress the operator is watching - and
 * a durable failure only withdraws them once no poll could find a healthy answer
 * and there are no walked rows to keep.
 */
export function mergeLicenseInventoryRead(
  previous: Resource<LicenseInventorySnapshot> | null,
  value: Resource<LicenseInventorySnapshot>,
  key: string,
  { attemptsExhausted = false }: { attemptsExhausted?: boolean } = {},
): Resource<LicenseInventorySnapshot> {
  const carried = previous && previous.identity === key ? previous : null;
  const retainedReadMetadata = () => ({
    partial: value.partial || carried?.partial === true,
    missing: [...new Set([...(carried?.missing ?? []), ...value.missing])],
  });
  if (value.loading) return carried ? { ...carried, loading: true } : value;
  const before = carried?.data ?? null;
  const next = value.data;
  if (next?.delivery === "unchanged" && before && before.licenses.length > 0) {
    return { ...value, ...retainedReadMetadata(), data: { ...before, fetchedAt: next.fetchedAt, delivery: "full" } };
  }
  // Prefix rows are not a build's progress marker: they are the account's own
  // first pages, already read. A building answer - the durable build reporting
  // how far its index has got - must not take them back, or a walk that is ahead
  // of the durable build would flicker between its rows and an empty table every
  // poll. The complete answer below still replaces the prefix outright.
  if (next?.coverage.state === "building" && before?.coverage.state === "building" && before.licenses.length > 0) {
    return { ...value, ...retainedReadMetadata(), data: before };
  }
  const rebuildingCoverage = next?.coverage.state === "building"
    ? { indexedCount: next.coverage.indexedCount, providerTotal: next.coverage.providerTotal }
    : next?.coverage.state === "complete" && next.coverage.indexing
      ? next.coverage.indexing
      : null;
  if (next && rebuildingCoverage && before?.coverage.state === "complete") {
    return {
      ...value,
      ...retainedReadMetadata(),
      data: {
        ...next,
        licenses: before.licenses,
        summary: before.summary,
        groups: before.groups,
        activationCredits: before.activationCredits,
        groupsError: before.groupsError,
        providerTotal: before.providerTotal,
        indexedAt: before.indexedAt,
        counts: before.counts,
        coverage: { ...before.coverage, indexing: rebuildingCoverage },
      },
    };
  }
  if (!next && value.error && before?.coverage.state === "building") return attemptsExhausted && before.licenses.length === 0 ? value : { ...value, ...retainedReadMetadata(), data: before };
  // A forced rebuild can fail after a complete catalog was already on screen.
  // Keep that known-good snapshot with the error attached so operators can
  // continue filtering and inspecting it instead of mistaking a transient
  // refresh failure for an empty account.
  if (!next && value.error && before?.coverage.state === "complete") {
    // A transient poll failure must not make a live server-side rebuild look
    // finished. Keep the backend's progress marker so the next bounded poll can
    // rejoin the durable build; only the exhausted attempt is terminal.
    if (before.coverage.indexing && !attemptsExhausted) return { ...value, ...retainedReadMetadata(), data: before };
    // A terminal refresh failure must leave the known-good catalog ready for a
    // retry, not carry the in-flight `coverage.indexing` marker forever.
    const { indexing: _indexing, ...stableCoverage } = before.coverage;
    return { ...value, ...retainedReadMetadata(), data: { ...before, coverage: stableCoverage } };
  }
  return value;
}

export function useLicenseDirectorySearch({ query, page = 1, pageSize = 100, leasedOnly = false, identity = "signed-out", revision = 0, enabled = true, filters = {}, onUnauthorized }: SearchOptions) {
  const normalizedQuery = query.trim();
  const { status = "all", attestedOnly = false, onlineOnly = false, inTransitOnly = false } = filters;
  const requestFilters = useMemo(() => ({ status, attestedOnly, onlineOnly, inTransitOnly }), [status, attestedOnly, onlineOnly, inTransitOnly]);
  const filterKey = `${status}:${attestedOnly ? "attested" : "all"}:${onlineOnly ? "online" : "all"}:${inTransitOnly ? "transit" : "all"}`;
  const active = enabled;
  const key = `${identity}:license-directory:${normalizedQuery}:${page}:${pageSize}:${leasedOnly ? "leased" : "all"}:${filterKey}:${revision}`;
  const [result, setResult] = useState<Resource<LicenseDirectorySearch> | null>(null);
  useEffect(() => {
    if (!active) {
      setResult(null);
      return;
    }
    let stop: (() => void) | undefined;
    let timer: number | undefined;
    let attempts = 0;
    let cancelled = false;
    // What is on screen for this key, kept beside the state so the poll below can
    // ask the same mapping the inventory asks whether a build is still running.
    let onScreen: Resource<LicenseDirectorySearch> | null = null;
    const publish = (value: Resource<LicenseDirectorySearch>) => {
      // This hook owns the attempt count; the mapping owns what a failed last
      // attempt means, so a build in flight cannot outlive the poll supporting it.
      onScreen = mergeLicenseDirectoryRead(onScreen, value, key, { attemptsExhausted: attempts >= LICENSE_DIRECTORY_BUILD_MAX_ATTEMPTS });
      setResult(onScreen);
    };
    const read = () => {
      attempts += 1;
      let pollAfterMs = Math.max(INDEX_BUILD_POLL_MS, INDEX_PROGRESS_POLL_FLOOR_MS);
      const current = onScreen?.data;
      stop = startResourceRead(key, async signal => {
        if (current && (current.coverage.state === "building" || current.coverage.indexing)) {
          const progress = await getLicenseIndexProgress(undefined, signal);
          if (progress.data?.phase === "indexing") {
            pollAfterMs = Math.max(progress.data.pollAfterMs ?? INDEX_BUILD_POLL_MS, INDEX_PROGRESS_POLL_FLOOR_MS);
            const counts = { indexedCount: progress.data.indexedCount, providerTotal: progress.data.providerTotal };
            return { ...progress, partial: Boolean(progress.state === "partial" || onScreen?.partial), missing: [...new Set([...(onScreen?.missing ?? [])])], data: { ...current, coverage: current.coverage.state === "building"
              ? { ...current.coverage, ...counts }
              : { ...current.coverage, indexing: counts } } };
          }
        }
        return getLicenseDirectorySearch(normalizedQuery, page, pageSize, leasedOnly, requestFilters, undefined, signal);
      }, value => {
        publish(value);
        // Poll while an index is still being built, including across an attempt
        // that failed mid-build: the build continues in another isolate, so the
        // next attempt is what finishes it rather than a retry of a broken read.
        if (cancelled || value.loading || attempts >= LICENSE_DIRECTORY_BUILD_MAX_ATTEMPTS) return;
        const currentStatus = licenseDirectoryStatus(true, onScreen);
        if (currentStatus.phase !== "building" && !currentStatus.refreshing) return;
        timer = window.setTimeout(read, value.error ? INDEX_BUILD_POLL_MS : pollAfterMs);
      }, onUnauthorized);
    };
    timer = window.setTimeout(read, normalizedQuery ? 180 : 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      stop?.();
    };
  }, [active, key, leasedOnly, normalizedQuery, onUnauthorized, page, pageSize, requestFilters]);
  return active && result?.identity === key ? result : null;
}

export function useLicenseDirectoryGroups({ query = "", identity = "signed-out", revision = 0, enabled = true, onUnauthorized }: { query?: string; identity?: string; revision?: number; enabled?: boolean; onUnauthorized?: () => void }) {
  const normalizedQuery = query.trim();
  const key = `${identity}:license-directory-groups:${normalizedQuery}:${revision}`;
  const [result, setResult] = useState<Resource<LicenseDirectoryGroups> | null>(null);
  useEffect(() => {
    if (!enabled) {
      setResult(null);
      return;
    }
    let stop: (() => void) | undefined;
    const timer = window.setTimeout(() => {
      stop = startResourceRead(key, signal => getLicenseDirectoryGroups(normalizedQuery, undefined, signal), setResult, onUnauthorized);
    }, normalizedQuery ? 150 : 0);
    return () => {
      window.clearTimeout(timer);
      stop?.();
    };
  }, [enabled, key, normalizedQuery, onUnauthorized]);
  return enabled && result?.identity === key ? result : null;
}

export type LicenseInventoryHandle = {
  resource: Resource<LicenseInventorySnapshot> | null;
  /** Rebuild the catalog: invalidate the cached rows and re-read with refresh=1. */
  refresh: () => void;
};

/**
 * The account's complete license catalog, cached in memory for seven days.
 *
 * Two things are deliberate here. First, the cache is keyed by authenticated
 * identity and never by the dashboard revision, so the main Refresh keeps its
 * meaning: it re-reads the live uptime, stage and reward data and leaves the
 * catalog alone. Second, a cached catalog answers the read outright, so
 * revisiting Licenses does not pay for the index again; only `refresh()` asks the
 * server to reindex, and even then the snapshot on screen stays visible while the
 * replacement is built.
 */
export function useLicenseInventorySnapshot({ identity, enabled = true, onUnauthorized }: { identity: string; enabled?: boolean; onUnauthorized?: () => void }): LicenseInventoryHandle {
  const key = inventoryCacheKey(identity);
  const [token, setToken] = useState(0);
  const [result, setResult] = useState<Resource<LicenseInventorySnapshot> | null>(null);
  const resultRef = useRef<Resource<LicenseInventorySnapshot> | null>(null);
  // Keep the one-shot rebuild marker tied to the account key. A refresh and an
  // account switch can be batched into one render; a bare boolean could then
  // spend the old account's rebuild on the newly signed-in account.
  const forceNext = useRef<string | null>(null);
  const refresh = useCallback(() => {
    forceNext.current = inventoryCacheKey(identity);
    // Remove the cached catalog immediately so a subsequent mount cannot treat
    // it as the current seven-day answer. `resultRef` below carries the previous
    // complete rows through the in-flight rebuild for continuity.
    invalidateLicenseInventory(identity);
    setToken(current => current + 1);
  }, [identity]);
  useEffect(() => {
    if (!enabled) {
      // A refresh queued immediately before leaving the Licenses tab must not
      // leak into the next account/tab lifecycle as an unrequested rebuild.
      if (forceNext.current === key) forceNext.current = null;
      setResult(null);
      return;
    }
    if (forceNext.current !== null && forceNext.current !== key) forceNext.current = null;
    const forced = forceNext.current === key;
    const cached = readLicenseInventoryCache(identity);
    const requestGeneration = currentInventoryCacheGeneration(key);
    let stop: (() => void) | undefined;
    let timer: number | undefined;
    let attempts = 0;
    let cancelled = false;
    // What is on screen for this key, kept beside the state so the poll below can
    // ask the same status mapping the inventory asks whether a build is running.
    // A forced refresh invalidates the module cache before this effect runs, so
    // keep the last complete resource in a ref as the visual hand-off. It is
    // still replaced only by a complete, freshly indexed response.
    const carried = resultRef.current?.identity === key && resultRef.current.data ? resultRef.current : null;
    // A carried result is only trusted as the visual hand-off for an explicit
    // refresh. If an alias write or the seven-day TTL invalidated the module
    // cache, a normal remount must read the new catalog rather than resurrecting
    // the stale ref; the forced path is the one place where keeping those rows
    // visible while the replacement builds is intentional.
    let onScreen: Resource<LicenseInventorySnapshot> | null = forced
      ? carried
      : cached
        ? { identity: key, data: cached.data, loading: false, error: null, partial: cached.partial, missing: cached.missing }
        : null;
    if (onScreen) {
      resultRef.current = onScreen;
      setResult(onScreen);
    }
    const exhausted = () => attempts >= LICENSE_INVENTORY_BUILD_MAX_ATTEMPTS;
    const publish = (value: Resource<LicenseInventorySnapshot>, { settle = true }: { settle?: boolean } = {}) => {
      // Consume the marker once the resource read settles. The loading
      // publication is synchronous, so retaining it through that first callback
      // lets a StrictMode/remount restart an explicitly requested refresh if the
      // request is aborted before it reaches the server. A walk prefix is not a
      // read settling - it is progress toward the rebuild the operator asked for
      // - so only the durable read's own answer may consume the marker.
      if (settle && forced && !value.loading && forceNext.current === key) forceNext.current = null;
      onScreen = mergeLicenseInventoryRead(onScreen, value, key, { attemptsExhausted: exhausted() });
      resultRef.current = onScreen;
      setResult(onScreen);
    };
    const read = () => {
      attempts += 1;
      // Only the first attempt of a rebuild asks the server to reindex; the polls
      // that follow a resumable build read the progress the build already made.
      const rebuild = forced && attempts === 1;
      let pollAfterMs = Math.max(INVENTORY_BUILD_POLL_MS, INDEX_PROGRESS_POLL_FLOOR_MS);
      const current = onScreen?.data;
      stop = startResourceRead(key, async signal => {
        // Once IDs are on screen, advance the index through a compact status
        // read. Download the catalog again only when the replacement is ready.
        if (!rebuild && current?.coverage.state === "complete" && current.coverage.indexing) {
          const progress = await getLicenseIndexProgress(undefined, signal);
          if (progress.data?.phase === "indexing") {
            pollAfterMs = Math.max(progress.data.pollAfterMs ?? INVENTORY_BUILD_POLL_MS, INDEX_PROGRESS_POLL_FLOOR_MS);
            return { ...progress, data: { ...current, coverage: { ...current.coverage, indexing: { indexedCount: progress.data.indexedCount, providerTotal: progress.data.providerTotal } } } };
          }
        }
        const held = onScreen?.data;
        const heldAt = held?.coverage.state === "complete" ? held.coverage.indexedAt : null;
        const heldRows = held?.licenses.length ?? 0;
        const readOptions = rebuild || !heldAt || heldRows === 0 || held?.delivery === "prefix" || held?.delivery === "unchanged"
          ? (rebuild || held?.delivery === "prefix" ? undefined : { view: "head" as const })
          : { since: heldAt };
        const snapshot = await getLicenseInventorySnapshot(rebuild, undefined, signal, readOptions);
        if (snapshot.data?.coverage.state === "complete" && snapshot.data.coverage.indexing) {
          pollAfterMs = Math.max(pollAfterMs, INDEX_PROGRESS_POLL_FLOOR_MS);
        }
        return snapshot;
      }, value => {
        // Cache a complete, non-indexing row set for seven days even when an
        // optional companion read was partial. The partial/missing markers ride
        // with the cache entry, so a remounted tab can reuse the expensive
        // catalog without pretending that a failed summary/group/credit read
        // was fresh. An indexing response is deliberately never cached: it
        // must keep polling until the replacement is complete.
        const cacheable = value.data?.coverage.state === "complete" && !value.data.coverage.indexing && value.data.delivery !== "prefix" && value.data.delivery !== "unchanged" && value.data.licenses.length > 0;
        if (cacheable && !value.error && currentInventoryCacheGeneration(key) === requestGeneration) {
          inventoryCache.set(key, { data: value.data!, storedAt: Date.now(), partial: value.partial, missing: value.missing.slice() });
          writeLicenseCatalogCache(identity, value.data!, { partial: value.partial, missing: value.missing });
        }
        publish(value);
        if (!cancelled && value.data?.delivery === "prefix" && !exhausted()) {
          timer = window.setTimeout(read, 0);
          return;
        }
        if (cancelled || value.loading || exhausted()) return;
        const currentStatus = licenseInventoryStatus(true, onScreen);
        if (currentStatus.phase !== "building" && !currentStatus.refreshing) return;
        timer = window.setTimeout(read, value.error ? INVENTORY_BUILD_POLL_MS : pollAfterMs);
      }, onUnauthorized);
    };
    // The server-owned durable index is the only catalog builder. The browser
    // reads its snapshot and polls the backend's progress; it never fans out
    // provider pagination requests or races a second index into existence.
    if (!forced && !onScreen) {
      void readLicenseCatalogCache(identity).then(stored => {
        if (cancelled || !stored || stored.data.coverage.state !== "complete" || stored.data.licenses.length === 0) {
          if (!cancelled) read();
          return;
        }
        if (currentInventoryCacheGeneration(key) !== requestGeneration) return;
        onScreen = { identity: key, data: { ...stored.data, delivery: "full" }, loading: false, error: null, partial: stored.partial, missing: stored.missing };
        resultRef.current = onScreen;
        setResult(onScreen);
        if (!cancelled) read();
      });
    } else if (forced || !onScreen) read();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      stop?.();
      // Keep an unsettled marker through a normal effect cleanup so a remount can
      // retry the explicit refresh. The next effect clears it when the account
      // key differs, and the disabled branch clears it when the page is left.
    };
  }, [enabled, identity, key, onUnauthorized, token]);
  return { resource: enabled && result?.identity === key ? result : null, refresh };
}

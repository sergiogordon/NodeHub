import { useEffect, useMemo, useState } from "react";
import { getLicenseDirectoryGroups, getLicenseDirectorySearch, type LicenseDirectoryFilters, type LicenseDirectoryGroups, type LicenseDirectorySearch } from "./bff-client";
import { LICENSE_DIRECTORY_BUILD_MAX_ATTEMPTS, licenseDirectoryStatus, mergeLicenseDirectoryRead } from "./license-directory-status";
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
      stop = startResourceRead(key, signal => getLicenseDirectorySearch(normalizedQuery, page, pageSize, leasedOnly, requestFilters, undefined, signal), value => {
        publish(value);
        // Poll while an index is still being built, including across an attempt
        // that failed mid-build: the build continues in another isolate, so the
        // next attempt is what finishes it rather than a retry of a broken read.
        if (cancelled || value.loading || attempts >= LICENSE_DIRECTORY_BUILD_MAX_ATTEMPTS) return;
        if (licenseDirectoryStatus(true, onScreen).phase !== "building") return;
        timer = window.setTimeout(read, INDEX_BUILD_POLL_MS);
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

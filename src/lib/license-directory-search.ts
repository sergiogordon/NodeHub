import { useEffect, useMemo, useState } from "react";
import { getLicenseDirectoryGroups, getLicenseDirectorySearch, type LicenseDirectoryFilters, type LicenseDirectoryGroups, type LicenseDirectorySearch } from "./bff-client";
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
    const timer = window.setTimeout(() => {
      stop = startResourceRead(key, signal => getLicenseDirectorySearch(normalizedQuery, page, pageSize, leasedOnly, requestFilters, undefined, signal), setResult, onUnauthorized);
    }, normalizedQuery ? 180 : 0);
    return () => {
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

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getFleetPerformanceScan, type FleetPerformanceScan } from "./bff-client";
import { readFleetScanCache, writeFleetScanCache } from "./license-local-cache";
import { startResourceRead, type Resource } from "./resource-state";

/**
 * The fleet scan warms once for each signed-in account and revision. Keeping this
 * resource above the route lets Insights and Trends share the last successful
 * ownership-checked result without starting another scan when the operator
 * navigates between the two workspaces.
 */
export type FleetScanResource = {
  resource: Resource<FleetPerformanceScan> | null;
  /** Last complete scan, retained while a refresh is loading or fails. */
  data: FleetPerformanceScan | null;
  requested: boolean;
  refresh: () => void;
  cancel: () => void;
};

export function isCompleteFleetScan(value: FleetPerformanceScan | null | undefined): value is FleetPerformanceScan {
  if (!value || value.coverage !== "complete" || (value.source !== "upstream" && value.source !== "synthetic-fixture")) return false;
  if (!Number.isSafeInteger(value.totalLicenses) || value.totalLicenses < 0 || !Array.isArray(value.rows) || value.rows.length !== value.totalLicenses) return false;
  const ids = new Set<string>();
  return value.rows.every(row => {
    if (typeof row.licenseId !== "string" || !row.licenseId || ids.has(row.licenseId)) return false;
    ids.add(row.licenseId);
    return true;
  });
}

export function useFleetPerformanceScan(identity: string | null | undefined, revision: number, onUnauthorized?: () => void): FleetScanResource {
  const scoped = Boolean(identity) && identity !== "signed-out";
  const scopeKey = `${identity ?? "anonymous"}:${revision}:fleet-performance`;
  const [request, setRequest] = useState(0);
  const [requestedScope, setRequestedScope] = useState<string | null>(null);
  const [resource, setResource] = useState<Resource<FleetPerformanceScan> | null>(null);
  const previousRef = useRef<Resource<FleetPerformanceScan> | null>(null);
  const lastCompleteRef = useRef<FleetPerformanceScan | null>(null);
  const lastCompleteKeyRef = useRef<string | null>(null);
  const cancelRef = useRef<(() => void) | null>(null);
  previousRef.current = resource;

  useEffect(() => {
    // Account changes must never expose the prior account's scan. The request
    // counter starts the new account independently after its scope is installed.
    setRequest(scoped ? 1 : 0);
    setRequestedScope(scoped ? scopeKey : null);
    setResource(null);
    previousRef.current = null;
    lastCompleteRef.current = null;
    lastCompleteKeyRef.current = null;
  }, [identity, revision, scopeKey, scoped]);

  useEffect(() => {
    // The reset effect and the read effect run in the same commit. Guarding the
    // scope here prevents a previous request counter from starting a scan for
    // a newly selected account before its own startup state has rendered.
    if (!scoped || request === 0 || requestedScope !== scopeKey) return;
    const cancelRead = startResourceRead(
      scopeKey,
      signal => getFleetPerformanceScan(undefined, signal),
      next => {
        setResource(next);
        if (next.data && !next.loading && next.error === null && !next.partial && isCompleteFleetScan(next.data)) {
          lastCompleteRef.current = next.data;
          lastCompleteKeyRef.current = scopeKey;
          if (identity) writeFleetScanCache(identity, next.data);
        }
      },
      onUnauthorized,
      { previous: previousRef.current },
    );
    cancelRef.current = cancelRead;
    return () => {
      cancelRead();
      if (cancelRef.current === cancelRead) cancelRef.current = null;
    };
  }, [identity, onUnauthorized, request, requestedScope, scopeKey, scoped]);

  useEffect(() => {
    if (!scoped || !identity) return;
    let cancelled = false;
    void readFleetScanCache(identity).then(stored => {
      if (cancelled || !isCompleteFleetScan(stored)) return;
      if (lastCompleteKeyRef.current === scopeKey && lastCompleteRef.current) return;
      lastCompleteRef.current = stored;
      lastCompleteKeyRef.current = scopeKey;
      setResource(current => current?.identity === scopeKey && current.data ? current : {
        identity: scopeKey,
        data: stored,
        loading: false,
        error: null,
        partial: false,
        missing: [],
      });
    });
    return () => { cancelled = true; };
  }, [identity, scopeKey, scoped]);

  const current = resource?.identity === scopeKey ? resource : null;
  const retained = lastCompleteKeyRef.current === scopeKey ? lastCompleteRef.current : null;
  const data = retained ?? (current && !current.loading && current.error === null && !current.partial && isCompleteFleetScan(current.data) ? current.data : null);
  const refresh = useCallback(() => {
    if (!scoped || current?.loading) return;
    setRequestedScope(scopeKey);
    setRequest(value => value + 1);
  }, [current?.loading, scopeKey, scoped]);
  const cancel = useCallback(() => {
    if (!current?.loading) return;
    cancelRef.current?.();
    cancelRef.current = null;
    setResource(value => value && value.identity === scopeKey ? { ...value, loading: false, refreshing: false, refreshError: "The full-fleet analysis was cancelled. The last complete result remains available." } : value);
  }, [current?.loading, scopeKey]);

  return useMemo(() => ({ resource: current, data, requested: scoped && request > 0 && requestedScope === scopeKey, refresh, cancel }), [cancel, current, data, refresh, request, requestedScope, scopeKey, scoped]);
}

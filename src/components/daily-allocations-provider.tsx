import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { getDailyAllocations, type ReadEnvelope } from "../lib/bff-client";
import { cachedLicenseAllocations, licenseCountStopBefore, mergeLicenseCountDays, type DailyAllocations } from "../lib/daily-allocations";
import { readLicenseDayCache, writeLicenseDayCache } from "../lib/license-local-cache";
import { startResourceRead, type Resource } from "../lib/resource-state";

export type DailyAllocationsContextValue = {
  /** Null until an account-scoped provider has loaded for this session. */
  resource: Resource<DailyAllocations> | null;
  refresh: () => void;
};

/**
 * Surfaces that draw account allocation days, including the Overview earnings
 * chart. The read is account-wide, so the provider loads it once and shares it;
 * unrelated pages render without starting a scan.
 */
export const DAILY_ALLOCATIONS_SURFACES = new Set(["Overview", "Nodes", "Trends", "Insights"]);

/** Exported so tests and future surfaces can share the same account-scoped read. */
export const DailyAllocationsContext = createContext<DailyAllocationsContextValue>({ resource: null, refresh: () => {} });

/**
 * A result is only ever shown for the account and revision that asked for it, so
 * a late read for a previous account can never surface under a new one.
 */
export function visibleDailyAllocations(result: Resource<DailyAllocations> | null, key: string, scoped: boolean) {
  return scoped && result?.identity === key ? result : null;
}

/**
 * A finished read is worth keeping: walking to Settings and back redraws the
 * same days instead of scanning the account twice. A failed or partial read is
 * deliberately not kept, so returning to a chart surface tries again.
 */
export function settledDailyAllocations(result: Resource<DailyAllocations> | null, key: string) {
  return Boolean(result && result.identity === key && !result.loading && result.error === null && !result.partial && result.data !== null);
}

/**
 * The account-wide allocation read, loaded once per account lifetime and
 * revision instead of once per chart. It is independent of the dashboard
 * summary: a slow or failed allocation scan never blocks the summary, and the
 * summary's own failure never hides allocation days.
 */
export function useDailyAllocations() {
  return useContext(DailyAllocationsContext);
}

export function DailyAllocationsProvider({
  identity,
  revision,
  onUnauthorized,
  enabled = true,
  children,
}: {
  identity: string | null | undefined;
  revision: number;
  onUnauthorized?: () => void;
  enabled?: boolean;
  children: ReactNode;
}) {
  const [request, setRequest] = useState(0);
  const [result, setResult] = useState<Resource<DailyAllocations> | null>(null);
  const scoped = Boolean(identity) && identity !== "signed-out";
  const key = [identity ?? "anonymous", revision, request].join(":");
  const settled = settledDailyAllocations(result, key);
  useEffect(() => {
    // Leaving a chart surface cancels an in-flight scan; the finished result, if
    // there is one, stays for when the operator comes back.
    if (!scoped || !enabled || settled) return;
    let active = true;
    let cancel = () => {};
    void (async () => {
      const stored = identity ? await readLicenseDayCache(identity) : null;
      if (!active) return;
      const today = new Date().toISOString().slice(0, 10);
      const cached = stored?.length ? cachedLicenseAllocations(stored, `${today}T00:00:00.000Z`) : null;
      const previous: Resource<DailyAllocations> | null = cached
        ? { identity: key, data: cached, loading: true, error: null, partial: false, missing: [] }
        : null;
      const remember = (data: DailyAllocations) => {
        const closed = data.daily.filter(day => day.date < data.coverage.fetchedAt.slice(0, 10));
        if (identity && closed.length) void writeLicenseDayCache(identity, closed.map(day => ({ date: day.date, licenseCount: day.licenseCount })));
      };
      cancel = startResourceRead(key, async signal => {
        const envelope = await getDailyAllocations(undefined, signal, {
          stopBefore: licenseCountStopBefore(today, stored?.map(day => day.date) ?? []),
          onProven: partial => {
            if (!active) return;
            const merged = mergeLicenseCountDays(cached, partial);
            remember(merged);
            setResult({ identity: key, data: merged, loading: true, refreshing: Boolean(cached), error: null, partial: false, missing: [] });
          },
        });
        if (!envelope.data) return envelope;
        const merged = mergeLicenseCountDays(cached, envelope.data);
        remember(merged);
        return { ...envelope, data: merged } satisfies ReadEnvelope<DailyAllocations>;
      }, setResult, onUnauthorized, { previous: previous ?? undefined });
    })();
    return () => {
      active = false;
      cancel();
    };
  }, [enabled, identity, key, onUnauthorized, scoped, settled]);
  const current = visibleDailyAllocations(result, key, scoped);
  const value = useMemo<DailyAllocationsContextValue>(() => ({
    resource: current,
    refresh: () => setRequest(value => value + 1),
  }), [current]);
  return <DailyAllocationsContext.Provider value={value}>{children}</DailyAllocationsContext.Provider>;
}

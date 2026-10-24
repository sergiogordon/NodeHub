import { useMemo, useRef } from "react";
import { useDailyAllocations } from "./daily-allocations-provider";
import { Card } from "./ui/card";
import { EARNING_PER_LICENSE_CAPTION, averageEarningPerLicense, earningDaysForAverage, settledAllocationsForAverage, type EarningWindowAverage, type EarningWindowKey } from "../lib/earning-per-license";
import type { DailyAllocations } from "../lib/daily-allocations";
import { formatRewardsUsd } from "../lib/reward-format";

type DailyRow = { date: string; amountMicros: string | null };

function windowLabel(window: EarningWindowAverage) {
  return window.status === "partial" ? `${window.key} · partial` : window.key;
}

function windowValue(window: EarningWindowAverage, pending: boolean, failed: boolean) {
  if (pending && window.status === "empty") return "—";
  if (window.status === "ready" || window.status === "partial") return formatRewardsUsd(window.averageMicros);
  if (window.status === "unavailable" || failed) return "Unavailable";
  return "—";
}

function windowNote(window: EarningWindowAverage, pending: boolean, failed: boolean) {
  if (pending && window.status === "empty") return "Loading complete days";
  if (failed && window.status === "empty") return "Earning-license counts are unavailable";
  if (window.status === "empty") return "No complete days yet";
  if (window.status === "unavailable") return "No earning licenses in this window";
  if (window.status === "partial") return `${window.dayCount} complete ${window.dayCount === 1 ? "day" : "days"}`;
  return "";
}

function selectedWindow(key: string | undefined): EarningWindowKey {
  return key === "3D" || key === "7D" ? key : "1D";
}

export function EarningPerLicenseMetric({ daily, window = "1D" }: { daily?: readonly DailyRow[] | null; window?: string }) {
  const { resource } = useDailyAllocations();
  const settledRef = useRef<{ identity: string; data: DailyAllocations } | null>(null);
  if (resource && settledRef.current && settledRef.current.identity !== resource.identity) settledRef.current = null;
  const settled = settledAllocationsForAverage(resource);
  if (settled && resource) settledRef.current = { identity: resource.identity, data: settled };
  const snapshot = settledRef.current && resource && settledRef.current.identity === resource.identity ? settledRef.current.data : null;
  // Keep the last finished read on screen while a refresh is in flight. Do not
  // swap in the scan's partial prefix: its coverage gap is not a true zero.
  const allocations = settled ?? (resource?.loading ? snapshot : null);
  const pending = !allocations && (resource === null || Boolean(resource.loading));
  const failed = !allocations && Boolean(resource && !resource.loading);
  const days = useMemo(
    () => earningDaysForAverage({ daily, allocations }),
    [daily, allocations],
  );
  const selected = useMemo(
    () => averageEarningPerLicense(days).windows.find(item => item.key === selectedWindow(window))!,
    [days, window],
  );
  const note = windowNote(selected, pending, failed);
  return <Card className="dashboard-metric" data-metric="earning-per-license" data-window={selectedWindow(window)}>
    <div className="dashboard-metric-body">
      <div className="dashboard-average-header"><h2 className="stat-rail-label">Average per earning license</h2><span className="dashboard-provenance">{windowLabel(selected)}</span></div>
      <p className="stat-rail-value">{windowValue(selected, pending, failed)}</p>
      <p className="panel-note">{EARNING_PER_LICENSE_CAPTION}{note ? ` · ${note}` : ""}</p>
    </div>
  </Card>;
}

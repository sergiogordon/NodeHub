import { useMemo } from "react";
import { useDailyAllocations } from "./daily-allocations-provider";
import { MetricStrip } from "./metric-strip";
import { EARNING_PER_LICENSE_CAPTION, averageEarningPerLicense, earningDaysForAverage, type EarningWindowAverage } from "../lib/earning-per-license";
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

function windowDetails(window: EarningWindowAverage, pending: boolean, failed: boolean) {
  if (pending && window.status === "empty") return [EARNING_PER_LICENSE_CAPTION, "Loading complete days"];
  if (failed && window.status === "empty") return [EARNING_PER_LICENSE_CAPTION, "Earning-license counts are unavailable"];
  if (window.status === "empty") return [EARNING_PER_LICENSE_CAPTION, "No complete days yet"];
  if (window.status === "unavailable") return [EARNING_PER_LICENSE_CAPTION, "No earning licenses in this window"];
  if (window.status === "partial") return [EARNING_PER_LICENSE_CAPTION, `${window.dayCount} complete ${window.dayCount === 1 ? "day" : "days"}`];
  return [EARNING_PER_LICENSE_CAPTION];
}

export function EarningPerLicenseMetric({ daily }: { daily?: readonly DailyRow[] | null }) {
  const { resource } = useDailyAllocations();
  const pending = resource === null || Boolean(resource.loading && !resource.data);
  const failed = Boolean(resource && !resource.loading && !resource.data);
  const days = useMemo(
    () => earningDaysForAverage({ daily, allocations: resource?.data ?? null }),
    [daily, resource],
  );
  const averages = useMemo(() => averageEarningPerLicense(days), [days]);
  return <div data-metric="earning-per-license">
    <MetricStrip
      label="Average per earning license"
      items={averages.windows.map(window => ({
        label: windowLabel(window),
        value: windowValue(window, pending, failed),
        details: windowDetails(window, pending, failed),
      }))}
    />
  </div>;
}

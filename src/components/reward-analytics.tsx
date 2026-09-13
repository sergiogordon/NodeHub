import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { formatDate, formatRewardsUsd as formatRewards } from "../lib/reward-format";
import { buildRewardAnalytics, type RewardAnalyticsInput } from "../lib/reward-analytics";

function Metric({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return <div className="metric-inset rounded-xl border border-[var(--border)] p-4"><p className="metric-label">{label}</p><p className="metric-value mt-2 text-xl tabular-nums">{value}</p>{detail && <p className="panel-note mt-1">{detail}</p>}</div>;
}

export function RewardAnalytics({ daily }: { daily: RewardAnalyticsInput[] }) {
  const analytics = buildRewardAnalytics(daily);
  return <Card className="analytics-panel mt-5"><CardHeader><CardTitle>Reward performance profile</CardTitle><p className="panel-note mt-1">Derived from returned UTC-day records. Missing days are not filled with zero activity.</p></CardHeader><CardContent>
    {!analytics.observedDays ? <p role="status" className="py-8 text-center text-sm text-[var(--text-muted)]">No daily reward records returned for this account.</p> : <>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        <Metric label="Average / observed day" value={formatRewards(analytics.averagePerObservedDayMicros)} detail={`${analytics.knownRewardDays.toLocaleString()} known days`} />
        <Metric label="Average / earning day" value={formatRewards(analytics.averagePerEarningDayMicros)} detail={`${analytics.earningDays.toLocaleString()} earning days`} />
        <Metric label="Best day" value={formatRewards(analytics.bestDay?.amountMicros)} detail={analytics.bestDay ? formatDate(analytics.bestDay.date) : "Not reported"} />
        <Metric label="Lowest day" value={formatRewards(analytics.worstDay?.amountMicros)} detail={analytics.worstDay ? formatDate(analytics.worstDay.date) : "Not reported"} />
        <Metric label="Earning streak" value={analytics.currentEarningStreak == null ? "—" : `${analytics.currentEarningStreak.toLocaleString()} days`} detail={`Longest ${analytics.longestEarningStreak.toLocaleString()} days`} />
        <Metric label="Allocations loaded" value={analytics.totalAllocations == null ? "—" : analytics.totalAllocations.toLocaleString()} detail={analytics.allocationCoverage == null ? "Allocation counts unavailable" : `${(analytics.allocationCoverage * 100).toFixed(2)}% of observed days`} />
      </div>
      <dl className="mt-4 grid gap-3 border-t border-[var(--border-soft)] pt-4 text-sm sm:grid-cols-3"><div><dt className="metric-label">Observed range</dt><dd className="mt-1 font-medium text-[var(--text-strong)]">{formatDate(analytics.firstDate)} – {formatDate(analytics.lastDate)}</dd></div><div><dt className="metric-label">Earning days</dt><dd className="mt-1 font-medium text-[var(--text-strong)]">{analytics.earningDays.toLocaleString()} of {analytics.observedDays.toLocaleString()}</dd></div><div><dt className="metric-label">Missing reward days</dt><dd className="mt-1 font-medium text-[var(--text-strong)]">{analytics.missingRewardDays.toLocaleString()} · not treated as zero</dd></div></dl>
    </>}
  </CardContent></Card>;
}

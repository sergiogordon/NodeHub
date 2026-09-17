import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { DataTable } from "./data-table";
import { formatDate, formatRewardsUsd as formatRewards, utcDay } from "../lib/reward-format";
import { buildRewardAnalytics, type RewardAnalyticsInput } from "../lib/reward-analytics";

function Metric({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return <div className="metric-inset rounded-xl border border-[var(--border)] p-4"><p className="metric-label">{label}</p><p className="metric-value mt-2 text-xl tabular-nums">{value}</p>{detail && <p className="panel-note mt-1">{detail}</p>}</div>;
}

function ActivityCoverage({ days }: { days: ReturnType<typeof buildRewardAnalytics>["days"] }) {
  const last = days.at(-1);
  const first = last ? days.find(day => day.day >= last.day - 89 * 86400000) : undefined;
  if (!last || !first) return null;
  const start = utcDay(first.date);
  const end = utcDay(last.date);
  if (start === null || end === null || end < start) return null;
  const startWeekday = new Date(start).getUTCDay();
  const span = Math.floor((end - start) / 86400000) + 1;
  const dayMap = new Map(days.map(day => [day.day, day]));
  const maxAllocationCount = Math.max(1, ...days.filter(day => day.day >= start && day.day <= end).map(day => day.allocationCount ?? 0));
  const cells = Array.from({ length: startWeekday + span }, (_, index) => {
    if (index < startWeekday) return <span key={`empty-${index}`} aria-hidden="true" />;
    const day = start + (index - startWeekday) * 86400000;
    const row = dayMap.get(day);
    const date = new Date(day).toISOString().slice(0, 10);
    const intensity = row?.allocationCount == null ? 0 : Math.max(0.12, Math.min(1, row.allocationCount / maxAllocationCount));
    const label = row == null ? `${date} · no record returned` : `${date} · ${row.amountMicros === null ? "rewards unavailable" : formatRewards(row.amountMicros)} · ${row.allocationCount == null ? "allocations unavailable" : `${row.allocationCount.toLocaleString()} allocations`}`;
    return <span key={date} role="img" aria-label={label} title={label} className={`activity-cell${row == null ? " activity-cell-unreported" : ""}`} style={row?.allocationCount == null ? undefined : { "--activity-strength": intensity } as React.CSSProperties} />;
  });
  return <div className="mt-5 border-t border-[var(--border-soft)] pt-5">
    <div className="flex flex-wrap items-end justify-between gap-2"><div><h3 className="text-sm font-semibold text-[var(--text-strong)]">Daily activity coverage</h3><p className="panel-note mt-1">Returned UTC-day records only. Cell color reflects reported allocation count; blank cells are unreported, not zero.</p></div><p className="metric-label">{formatDate(first.date)} – {formatDate(last.date)}</p></div>
    <div className="mt-4 grid grid-cols-7 gap-1.5" aria-label="Daily activity coverage map">{cells}</div>
    <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-[var(--text-muted)]"><span className="inline-flex items-center gap-1.5"><span className="activity-legend-cell" />Reported activity</span><span className="inline-flex items-center gap-1.5"><span className="activity-legend-cell activity-cell-unreported" />Unreported day</span></div>
  </div>;
}

function WeekdayProfile({ weekdays }: { weekdays: ReturnType<typeof buildRewardAnalytics>["weekdays"] }) {
  const labels = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  return <div className="mt-5 border-t border-[var(--border-soft)] pt-5">
    <div><h3 className="text-sm font-semibold text-[var(--text-strong)]">By day of week</h3><p className="panel-note mt-1">Derived from returned UTC-day records. Missing days are omitted; averages use known reward days only.</p></div>
    <DataTable label="Rewards by day of week" headers={["UTC weekday", "Observed days", "Rewards (USD)", "Average / known day", "Allocations"]} rows={weekdays.map(row => [labels[row.weekday], row.observedDays.toLocaleString(), row.totalRewardsMicros === null ? "—" : formatRewards(row.totalRewardsMicros), row.averagePerKnownDayMicros === null ? "—" : formatRewards(row.averagePerKnownDayMicros), row.totalAllocations === null ? "—" : row.totalAllocations.toLocaleString()])} empty="No weekday observations returned." />
  </div>;
}

export function RewardAnalytics({ daily, compact = false }: { daily: RewardAnalyticsInput[]; compact?: boolean }) {
  const analytics = buildRewardAnalytics(daily);
  if (compact) return <Card className="analytics-panel reward-patterns-panel mt-5"><CardHeader><CardTitle>Reward patterns</CardTitle><p className="panel-note mt-1">A compact read of the returned UTC-day history. Missing days stay unreported.</p></CardHeader><CardContent>
    {!analytics.observedDays ? <p role="status" className="py-8 text-center text-sm text-[var(--text-muted)]">No daily reward records returned for this account.</p> : <>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Metric label="Average / observed day" value={formatRewards(analytics.averagePerObservedDayMicros)} detail={`${analytics.knownRewardDays.toLocaleString()} known days`} />
        <Metric label="Average / earning day" value={formatRewards(analytics.averagePerEarningDayMicros)} detail={`${analytics.earningDays.toLocaleString()} earning days`} />
        <Metric label="Best day" value={formatRewards(analytics.bestDay?.amountMicros)} detail={analytics.bestDay ? formatDate(analytics.bestDay.date) : "Not reported"} />
        <Metric label="Earning streak" value={analytics.currentEarningStreak == null ? "—" : `${analytics.currentEarningStreak.toLocaleString()} days`} detail={`Longest ${analytics.longestEarningStreak.toLocaleString()} days`} />
      </div>
      <dl className="mt-4 grid gap-3 border-t border-[var(--border-soft)] pt-4 text-sm sm:grid-cols-2"><div><dt className="metric-label">Observed range</dt><dd className="mt-1 font-medium text-[var(--text-strong)]">{formatDate(analytics.firstDate)} – {formatDate(analytics.lastDate)}</dd></div><div><dt className="metric-label">Missing reward days</dt><dd className="mt-1 font-medium text-[var(--text-strong)]">{analytics.missingRewardDays.toLocaleString()} · not treated as zero</dd></div></dl>
      <details className="mt-5 border-t border-[var(--border-soft)] pt-3"><summary className="min-h-11 cursor-pointer py-2 text-sm font-medium text-[var(--text-strong)]">View reward pattern detail</summary><ActivityCoverage days={analytics.days} /><WeekdayProfile weekdays={analytics.weekdays} /></details>
    </>}
  </CardContent></Card>;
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
      <ActivityCoverage days={analytics.days} />
      <WeekdayProfile weekdays={analytics.weekdays} />
    </>}
  </CardContent></Card>;
}

import "./insights-workspace.css";
import { DataTable } from "./data-table";
import { formatDate, formatRewardsUsd as formatRewards, utcDay } from "../lib/reward-format";
import { buildRewardAnalytics, type RewardAnalyticsInput } from "../lib/reward-analytics";

function Metric({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return <div className="reward-stat"><p className="reward-stat-label">{label}</p><p className="reward-stat-value">{value}</p>{detail && <p className="reward-stat-detail">{detail}</p>}</div>;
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
  return <div className="reward-subsection">
    <div className="reward-subsection-head"><div><h3>Daily activity coverage</h3><p className="panel-note">Darker cells had more allocations. Blank cells have no record; they are not zero.</p></div><p className="reward-stat-detail">{formatDate(first.date)} – {formatDate(last.date)}</p></div>
    <div className="reward-activity-grid" aria-label="Daily activity coverage map">{cells}</div>
    <div className="reward-activity-legend"><span className="inline-flex items-center gap-1.5"><span className="activity-legend-cell" />Reported activity</span><span className="inline-flex items-center gap-1.5"><span className="activity-legend-cell activity-cell-unreported" />Unreported day</span></div>
  </div>;
}

function WeekdayProfile({ weekdays }: { weekdays: ReturnType<typeof buildRewardAnalytics>["weekdays"] }) {
  const labels = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  return <div className="reward-subsection">
    <div className="reward-subsection-head"><div><h3>By day of week</h3><p className="panel-note">Days without a record are left out of the averages.</p></div></div>
    <DataTable label="Rewards by day of week" headers={["UTC weekday", "Observed days", "Rewards (USD)", "Average / known day", "Allocations"]} rows={weekdays.map(row => [labels[row.weekday], row.observedDays.toLocaleString(), row.totalRewardsMicros === null ? "—" : formatRewards(row.totalRewardsMicros), row.averagePerKnownDayMicros === null ? "—" : formatRewards(row.averagePerKnownDayMicros), row.totalAllocations === null ? "—" : row.totalAllocations.toLocaleString()])} empty="No weekday observations returned." />
  </div>;
}

export function RewardAnalytics({ daily, compact = false, titleHidden = false }: { daily: RewardAnalyticsInput[]; compact?: boolean; /** The caller already shows the title (for example as a disclosure summary). */ titleHidden?: boolean }) {
  const analytics = buildRewardAnalytics(daily);
  if (compact) return <section className="reward-analytics reward-patterns-panel" aria-labelledby="reward-patterns-title"><h2 id="reward-patterns-title" className={titleHidden ? "sr-only" : "reward-analytics-title"}>Reward patterns</h2>
    {!analytics.observedDays ? <p role="status" className="reward-analytics-empty">No daily reward records for this account.</p> : <>
      <div className="reward-stats">
        <Metric label="Average / observed day" value={formatRewards(analytics.averagePerObservedDayMicros)} detail={`${analytics.knownRewardDays.toLocaleString()} known days`} />
        <Metric label="Average / earning day" value={formatRewards(analytics.averagePerEarningDayMicros)} detail={`${analytics.earningDays.toLocaleString()} earning days`} />
        <Metric label="Best day" value={formatRewards(analytics.bestDay?.amountMicros)} detail={analytics.bestDay ? formatDate(analytics.bestDay.date) : "Not reported"} />
        <Metric label="Earning streak" value={analytics.currentEarningStreak == null ? "—" : `${analytics.currentEarningStreak.toLocaleString()} days`} detail={`Longest ${analytics.longestEarningStreak.toLocaleString()} days`} />
      </div>
      <dl className="reward-facts"><div><dt>Date range</dt><dd>{formatDate(analytics.firstDate)} – {formatDate(analytics.lastDate)}</dd></div><div><dt>Missing reward days</dt><dd>{analytics.missingRewardDays.toLocaleString()} · not counted as zero</dd></div></dl>
      <details className="reward-more"><summary>View reward pattern detail</summary><ActivityCoverage days={analytics.days} /><WeekdayProfile weekdays={analytics.weekdays} /></details>
    </>}
  </section>;
  return <section className="reward-analytics" aria-labelledby="reward-profile-title"><h2 id="reward-profile-title" className="reward-analytics-title">Reward performance profile</h2>
    {!analytics.observedDays ? <p role="status" className="reward-analytics-empty">No daily reward records for this account.</p> : <>
      <div className="reward-stats">
        <Metric label="Average / observed day" value={formatRewards(analytics.averagePerObservedDayMicros)} detail={`${analytics.knownRewardDays.toLocaleString()} known days`} />
        <Metric label="Average / earning day" value={formatRewards(analytics.averagePerEarningDayMicros)} detail={`${analytics.earningDays.toLocaleString()} earning days`} />
        <Metric label="Best day" value={formatRewards(analytics.bestDay?.amountMicros)} detail={analytics.bestDay ? formatDate(analytics.bestDay.date) : "Not reported"} />
        <Metric label="Lowest day" value={formatRewards(analytics.worstDay?.amountMicros)} detail={analytics.worstDay ? formatDate(analytics.worstDay.date) : "Not reported"} />
        <Metric label="Earning streak" value={analytics.currentEarningStreak == null ? "—" : `${analytics.currentEarningStreak.toLocaleString()} days`} detail={`Longest ${analytics.longestEarningStreak.toLocaleString()} days`} />
        <Metric label="Allocations loaded" value={analytics.totalAllocations == null ? "—" : analytics.totalAllocations.toLocaleString()} detail={analytics.allocationCoverage == null ? "Allocation counts unavailable" : `${(analytics.allocationCoverage * 100).toFixed(2)}% of observed days`} />
      </div>
      <dl className="reward-facts"><div><dt>Date range</dt><dd>{formatDate(analytics.firstDate)} – {formatDate(analytics.lastDate)}</dd></div><div><dt>Earning days</dt><dd>{analytics.earningDays.toLocaleString()} of {analytics.observedDays.toLocaleString()}</dd></div><div><dt>Missing reward days</dt><dd>{analytics.missingRewardDays.toLocaleString()} · not counted as zero</dd></div></dl>
      <ActivityCoverage days={analytics.days} />
      <WeekdayProfile weekdays={analytics.weekdays} />
    </>}
  </section>;
}
